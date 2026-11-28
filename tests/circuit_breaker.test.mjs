import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CB_STATE,
  CircuitBreaker,
  BoundedTTLCache,
  ResilientTranslatorClient,
} from '../src/shared/circuit_breaker.js';

test('CircuitBreaker FSM transitions CLOSED -> OPEN -> HALF_OPEN -> CLOSED / OPEN', () => {
  let clock = 1000;
  const cb = new CircuitBreaker({
    failureThreshold: 3,
    cooldownMs: 30_000,
    now: () => clock,
  });

  assert.equal(cb.getState(), CB_STATE.CLOSED);
  assert.equal(cb.tryAcquire().allowed, true);
  cb.recordFailure();
  cb.recordFailure();
  assert.equal(cb.getState(), CB_STATE.CLOSED);

  // 3rd failure opens the circuit
  cb.recordFailure();
  assert.equal(cb.getState(), CB_STATE.OPEN);
  const blocked = cb.tryAcquire();
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.retryAfterMs, 30_000);

  // Advance clock past cooldown -> HALF_OPEN allows strictly 1 probe
  clock += 30_000;
  assert.equal(cb.getState(), CB_STATE.HALF_OPEN);
  assert.equal(cb.tryAcquire().allowed, true);
  assert.equal(cb.tryAcquire().allowed, false); // concurrent second probe blocked!

  // Probe fails -> immediately re-opens circuit
  cb.recordFailure();
  assert.equal(cb.getState(), CB_STATE.OPEN);

  // Cooldown again -> probe succeeds -> back to CLOSED
  clock += 30_000;
  assert.equal(cb.tryAcquire().allowed, true);
  cb.recordSuccess();
  assert.equal(cb.getState(), CB_STATE.CLOSED);
});

test('BoundedTTLCache evicts LRU entries and expires stale TTL entries', () => {
  let clock = 0;
  const cache = new BoundedTTLCache({ maxEntries: 2, ttlMs: 1000, now: () => clock });
  cache.set('a', '1');
  cache.set('b', '2');
  // Touch 'a' so 'b' becomes LRU
  assert.equal(cache.get('a'), '1');
  cache.set('c', '3');
  assert.equal(cache.get('b'), undefined);
  assert.equal(cache.get('a'), '1');
  assert.equal(cache.get('c'), '3');

  // Expire TTL
  clock += 1001;
  assert.equal(cache.get('a'), undefined);
});

test('ResilientTranslatorClient deduplicates concurrent requests and caches results', async () => {
  let calls = 0;
  const client = new ResilientTranslatorClient({
    fetchTranslate: async (text) => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 20));
      return `KO:${text}`;
    },
  });

  // Fire 5 identical concurrent requests -> must invoke backend strictly once
  const results = await Promise.all([
    client.translate('Hello world'),
    client.translate('Hello world'),
    client.translate('Hello world'),
    client.translate('Hello world'),
    client.translate('Hello world'),
  ]);

  assert.equal(calls, 1);
  assert.equal(client.stats.dedupHits, 4);
  for (const r of results) {
    assert.equal(r.ok, true);
    assert.equal(r.text, 'KO:Hello world');
  }

  // Next call hits memory cache
  const cached = await client.translate('Hello world');
  assert.equal(cached.source, 'cache');
  assert.equal(calls, 1);
});

test('ResilientTranslatorClient handles timeouts and opens circuit on repeated failures', async () => {
  let calls = 0;
  const client = new ResilientTranslatorClient({
    timeoutMs: 30,
    breakerOptions: { failureThreshold: 2, cooldownMs: 10_000 },
    fetchTranslate: async () => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 120));
      return 'late';
    },
  });

  const r1 = await client.translate('slow-1');
  assert.equal(r1.ok, false);
  assert.equal(r1.error, 'TIMEOUT');

  const r2 = await client.translate('slow-2');
  assert.equal(r2.ok, false);
  assert.equal(r2.state, CB_STATE.OPEN);

  // 3rd call must be rejected immediately without invoking backend
  const r3 = await client.translate('slow-3');
  assert.equal(r3.ok, false);
  assert.equal(r3.error, 'CIRCUIT_OPEN');
  assert.equal(calls, 2);
});
