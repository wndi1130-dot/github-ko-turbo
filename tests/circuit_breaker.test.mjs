import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CB_STATE,
  CircuitBreaker,
  BoundedTTLCache,
  ResilientTranslatorClient,
} from '../src/shared/circuit_breaker.js';
import { MSG_TYPES, STORAGE_KEY_SETTINGS } from '../src/shared/constants.js';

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

test('CircuitBreaker epoch guard rejects late results from a previous breaker epoch', () => {
  let clock = 1000;
  const cb = new CircuitBreaker({ failureThreshold: 1, cooldownMs: 30_000, now: () => clock });

  const stalePermit = cb.tryAcquire(); // CLOSED, epoch 0
  assert.equal(stalePermit.allowed, true);
  cb.recordFailure(stalePermit.epoch);
  assert.equal(cb.getState(), CB_STATE.OPEN);

  // Breaker transitions OPEN -> HALF_OPEN -> OPEN while the old request is still in flight.
  clock += 30_000;
  const probe = cb.tryAcquire();
  assert.equal(probe.allowed, true);
  cb.recordFailure(probe.epoch);
  assert.equal(cb.getState(), CB_STATE.OPEN);
  const openEpoch = cb.epoch;

  // Late success carrying the ORIGINAL epoch must NOT close the now-open breaker.
  cb.recordSuccess(stalePermit.epoch);
  assert.equal(cb.getState(), CB_STATE.OPEN);
  assert.equal(cb.epoch, openEpoch);

  // Late failure from an old epoch must not mutate the fresh OPEN state either.
  cb.recordFailure(stalePermit.epoch);
  assert.equal(cb.getState(), CB_STATE.OPEN);
  assert.equal(cb.consecutiveFailures, cb.failureThreshold);

  // Only a result matching the CURRENT epoch may close it.
  cb.recordSuccess(cb.epoch);
  assert.equal(cb.getState(), CB_STATE.CLOSED);
});

test('ResilientTranslatorClient aborts the AbortSignal when a request times out', async () => {
  let capturedSignal = null;
  const client = new ResilientTranslatorClient({
    timeoutMs: 25,
    breakerOptions: { failureThreshold: 5 },
    fetchTranslate: (text, signal) => {
      capturedSignal = signal;
      return new Promise((resolve) => {
        setTimeout(() => resolve('late'), 100);
      });
    },
  });

  const res = await client.translate('timeout-with-signal');
  assert.equal(res.ok, false);
  assert.equal(res.error, 'TIMEOUT');
  assert.ok(capturedSignal, 'fetchTranslate should receive an AbortSignal');
  assert.equal(capturedSignal.aborted, true);
});

test('R-03: CircuitBreaker.reset() bumps epoch and invalidates a prior permit even when CLOSED', () => {
  let clock = 1000;
  const cb = new CircuitBreaker({ failureThreshold: 1, cooldownMs: 30_000, now: () => clock });

  assert.equal(cb.getState(), CB_STATE.CLOSED);
  const permit = cb.tryAcquire();
  assert.equal(permit.allowed, true);
  const epochBefore = cb.epoch;

  // Already CLOSED: a plain state transition would NOT bump the epoch, so reset() must.
  cb.reset();
  assert.equal(cb.getState(), CB_STATE.CLOSED);
  assert.equal(cb.epoch, epochBefore + 1);

  // Results from the pre-reset permit must be ignored.
  cb.recordFailure(permit.epoch);
  assert.equal(cb.getState(), CB_STATE.CLOSED);
  assert.equal(cb.consecutiveFailures, 0);
  cb.recordSuccess(permit.epoch);
  assert.equal(cb.getState(), CB_STATE.CLOSED);
  assert.equal(cb.epoch, epochBefore + 1);

  // A result carrying the CURRENT epoch still works.
  cb.recordFailure(cb.epoch);
  assert.equal(cb.getState(), CB_STATE.OPEN);
});

test('P1-05: ResilientTranslatorClient never exceeds maxConcurrency on simultaneous wakeup', async () => {
  let active = 0;
  let peak = 0;
  const client = new ResilientTranslatorClient({
    maxConcurrency: 3,
    fetchTranslate: async (text) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 15));
      active -= 1;
      return `KO:${text}`;
    },
  });

  // 20 distinct texts queue up at once; all waiters wake as permits free up.
  const tasks = [];
  for (let i = 0; i < 20; i += 1) tasks.push(client.translate(`text-${i}`));
  const results = await Promise.all(tasks);

  assert.equal(peak, 3, 'peak concurrent fetches must equal maxConcurrency');
  assert.ok(peak <= 3, 'concurrency must never exceed maxConcurrency');
  assert.equal(results.length, 20);
  for (const r of results) {
    assert.equal(r.ok, true);
    assert.ok(r.text.startsWith('KO:text-'));
  }
  assert.equal(client.stats.networkCalls, 20);
  assert.equal(client.activeCount, 0);
  assert.equal(client.waitQueue.length, 0);
});

test('P2-05: clearCaches() during an in-flight remote translate prevents stale cache insert', async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  let calls = 0;
  const client = new ResilientTranslatorClient({
    fetchTranslate: async (text) => {
      calls += 1;
      await gate;
      return `KO:${text}`;
    },
  });

  const pending = client.translate('stale text');
  // Let the fetch start so it is genuinely in flight.
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(calls, 1);
  assert.equal(client.activeCount, 1);

  const newGeneration = client.clearCaches();
  assert.equal(newGeneration, 1);
  release();

  const res = await pending;
  assert.equal(res.ok, true);
  assert.equal(res.text, 'KO:stale text');
  // The resolving call must NOT re-insert into the freshly cleared cache.
  assert.equal(client.cache.get('stale text'), undefined);
  assert.equal(client.cache.size, 0);

  // The next call must refetch rather than read a stale cache entry.
  const again = await client.translate('stale text');
  assert.equal(again.ok, true);
  assert.equal(calls, 2);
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

test('P2-05: request queued behind semaphore before clearCaches() cannot pollute post-clear cache', async () => {
  let releaseFirst;
  let calls = 0;
  const client = new ResilientTranslatorClient({
    maxConcurrency: 1,
    timeoutMs: 5_000,
    fetchTranslate: async (text) => {
      calls += 1;
      if (text === 'first') {
        await new Promise((r) => { releaseFirst = r; });
      }
      return `KO:${text}`;
    },
  });

  const p1 = client.translate('first');
  const p2 = client.translate('queued-after-clear'); // waits behind semaphore with reqGen captured before clear
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(calls, 1, 'second call must wait behind maxConcurrency=1 semaphore before clearCaches');

  client.clearCaches();
  releaseFirst();

  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  assert.equal(client.cache.get('queued-after-clear'), undefined);
  assert.equal(calls, 2);
});

test('P2-05: same-key concurrent call after clearCaches() isolates inFlight and never reuses stale cache', async () => {
  const gates = [];
  let calls = 0;
  const client = new ResilientTranslatorClient({
    maxConcurrency: 4,
    timeoutMs: 5_000,
    fetchTranslate: async (text) => {
      const idx = ++calls;
      await new Promise((r) => gates.push(r));
      return `KO#${idx}:${text}`;
    },
  });

  const pOld = client.translate('same-key');
  await new Promise((r) => setTimeout(r, 10));
  client.clearCaches();
  const pNew = client.translate('same-key');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(calls, 2, 'post-clear same-key call must not coalesce onto pre-clear inFlight promise');
  gates[0]();
  gates[1]();
  const [resOld, resNew] = await Promise.all([pOld, pNew]);
  assert.equal(resOld.text, 'KO#1:same-key');
  assert.equal(resNew.text, 'KO#2:same-key');
  assert.equal(client.cache.get('same-key'), 'KO#2:same-key');
});

test('P2-09: service_worker rejects batches exceeding 24 items with BATCH_TOO_LARGE', async () => {
  const listeners = [];
  const origChrome = globalThis.chrome;
  globalThis.chrome = {
    runtime: {
      id: 'test-ext-id',
      onInstalled: { addListener: () => {} },
      onMessage: { addListener: (fn) => listeners.push(fn) },
    },
    storage: {
      sync: { get: async () => ({}), set: async () => {} },
      local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
      onChanged: { addListener: () => {} },
    },
    action: {
      setBadgeText: async () => {},
      setBadgeBackgroundColor: async () => {},
    },
  };
  try {
    await import('../src/background/service_worker.js');
    assert.ok(listeners.length >= 1, 'onMessage listener registered');
    const onMsg = listeners.at(-1);
    const resp = await new Promise((resolve) => {
      const keepOpen = onMsg(
        { type: MSG_TYPES.TRANSLATE_BATCH, texts: Array.from({ length: 25 }, (_, i) => `item-${i}`) },
        { id: 'test-ext-id' },
        resolve
      );
      assert.equal(keepOpen, true);
    });
    assert.equal(resp.ok, false);
    assert.equal(resp.error, 'BATCH_TOO_LARGE');
    assert.equal(resp.maxBatchItems, 24);
    assert.equal(resp.requested, 25);
  } finally {
    if (origChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = origChrome;
  }
});

test('service_worker translates the signed-in dashboard only after the private opt-in', async () => {
  const listeners = [];
  let settings = {};
  const origChrome = globalThis.chrome;
  globalThis.chrome = {
    runtime: {
      id: 'test-ext-id',
      onInstalled: { addListener: () => {} },
      onMessage: { addListener: (fn) => listeners.push(fn) },
    },
    storage: {
      sync: { get: async () => settings, set: async () => {} },
      local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
      onChanged: { addListener: () => {} },
    },
    action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
  };
  // 25 items never reach the network: a request that passes the guard stops at BATCH_TOO_LARGE.
  const message = { type: MSG_TYPES.TRANSLATE_BATCH, texts: Array.from({ length: 25 }, (_, i) => `item-${i}`) };
  try {
    await import('../src/background/service_worker.js?dashboard');
    const onMsg = listeners.at(-1);
    const ask = (url) => new Promise((resolve) => onMsg(message, { id: 'test-ext-id', tab: { url } }, resolve));

    assert.equal((await ask('https://github.com/')).error, 'PRIVATE_OR_ROOT_BLOCKED');
    assert.equal((await ask('https://github.com/?tab=feed')).error, 'PRIVATE_OR_ROOT_BLOCKED');
    assert.equal((await ask('https://github.com/explore')).error, 'BATCH_TOO_LARGE');
    settings = { [STORAGE_KEY_SETTINGS]: { allowPrivateRepoRemoteTranslation: true } };
    assert.equal((await ask('https://github.com/')).error, 'BATCH_TOO_LARGE');
    assert.equal(onMsg(message, { id: 'test-ext-id', tab: { url: 'https://example.com/' } }, () => {}), false);
  } finally {
    if (origChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = origChrome;
  }
});
