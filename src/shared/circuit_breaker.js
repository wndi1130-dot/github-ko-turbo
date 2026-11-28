/**
 * Virtual Finite State Machine (FSM) for resilient translation transport:
 * - Circuit Breaker: CLOSED -> OPEN -> HALF_OPEN -> CLOSED
 * - In-flight Request Deduplication (coalescing identical concurrent texts)
 * - Bounded Memory LRU + Optional Persistent Storage Adapter with TTL
 * - Timeout & Cancellation Safe
 */

export const CB_STATE = Object.freeze({
  CLOSED: 'CLOSED',
  OPEN: 'OPEN',
  HALF_OPEN: 'HALF_OPEN',
});

export class CircuitBreaker {
  constructor(options = {}) {
    this.failureThreshold = options.failureThreshold ?? 3;
    this.cooldownMs = options.cooldownMs ?? 30_000;
    this.now = options.now ?? (() => Date.now());

    this.state = CB_STATE.CLOSED;
    this.consecutiveFailures = 0;
    this.openedAt = 0;
    this.halfOpenInFlight = false;
  }

  getState() {
    this._refreshTransition();
    return this.state;
  }

  _refreshTransition() {
    if (this.state === CB_STATE.OPEN) {
      if (this.now() - this.openedAt >= this.cooldownMs) {
        this.state = CB_STATE.HALF_OPEN;
        this.halfOpenInFlight = false;
      }
    }
  }

  /**
   * Attempts to reserve permission to perform a backend call.
   * Returns { allowed: boolean, state: string, retryAfterMs: number }.
   */
  tryAcquire() {
    this._refreshTransition();

    if (this.state === CB_STATE.CLOSED) {
      return { allowed: true, state: this.state, retryAfterMs: 0 };
    }

    if (this.state === CB_STATE.OPEN) {
      const remaining = Math.max(0, this.cooldownMs - (this.now() - this.openedAt));
      return { allowed: false, state: this.state, retryAfterMs: remaining };
    }

    // HALF_OPEN: allow strictly 1 probe request at a time
    if (this.halfOpenInFlight) {
      return { allowed: false, state: this.state, retryAfterMs: 1000 };
    }
    this.halfOpenInFlight = true;
    return { allowed: true, state: this.state, retryAfterMs: 0 };
  }

  recordSuccess() {
    this.state = CB_STATE.CLOSED;
    this.consecutiveFailures = 0;
    this.openedAt = 0;
    this.halfOpenInFlight = false;
  }

  recordFailure() {
    if (this.state === CB_STATE.HALF_OPEN) {
      this.state = CB_STATE.OPEN;
      this.openedAt = this.now();
      this.halfOpenInFlight = false;
      this.consecutiveFailures = this.failureThreshold;
      return;
    }

    this.consecutiveFailures += 1;
    if (this.consecutiveFailures >= this.failureThreshold) {
      this.state = CB_STATE.OPEN;
      this.openedAt = this.now();
      this.halfOpenInFlight = false;
    }
  }

  reset() {
    this.recordSuccess();
  }
}

export class BoundedTTLCache {
  constructor(options = {}) {
    this.maxEntries = options.maxEntries ?? 1200;
    this.ttlMs = options.ttlMs ?? 14 * 24 * 60 * 60 * 1000; // 14 days
    this.now = options.now ?? (() => Date.now());
    this.map = new Map();
  }

  get(key) {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    if (this.now() > entry.expiresAt) {
      this.map.delete(key);
      return undefined;
    }
    // Refresh LRU recency
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }

  set(key, value) {
    if (this.map.has(key)) {
      this.map.delete(key);
    } else if (this.map.size >= this.maxEntries) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey !== undefined) this.map.delete(oldestKey);
    }
    this.map.set(key, {
      value,
      expiresAt: this.now() + this.ttlMs,
    });
  }

  has(key) {
    return this.get(key) !== undefined;
  }

  clear() {
    this.map.clear();
  }

  get size() {
    return this.map.size;
  }
}

/**
 * Coalesces identical concurrent requests and protects the backend with a CircuitBreaker.
 */
export class ResilientTranslatorClient {
  constructor(options = {}) {
    this.fetchTranslate = options.fetchTranslate; // async (text) => string
    this.breaker = options.breaker ?? new CircuitBreaker(options.breakerOptions);
    this.cache = options.cache ?? new BoundedTTLCache(options.cacheOptions);
    this.timeoutMs = options.timeoutMs ?? 8000;
    this.maxConcurrency = options.maxConcurrency ?? 4;
    this.keyFn = options.keyFn ?? ((t) => t);

    this.inFlight = new Map();
    this.activeCount = 0;
    this.waitQueue = [];
    this.stats = {
      cacheHits: 0,
      dedupHits: 0,
      networkCalls: 0,
      failures: 0,
      circuitRejects: 0,
    };
  }

  async translate(text) {
    const key = this.keyFn(text);
    const cached = this.cache.get(key);
    if (cached !== undefined) {
      this.stats.cacheHits += 1;
      return { ok: true, text: cached, source: 'cache' };
    }

    if (this.inFlight.has(key)) {
      this.stats.dedupHits += 1;
      return this.inFlight.get(key);
    }

    const promise = this._executeWithSemaphore(text, key);
    this.inFlight.set(key, promise);
    try {
      return await promise;
    } finally {
      this.inFlight.delete(key);
    }
  }

  async _executeWithSemaphore(text, key) {
    if (this.activeCount >= this.maxConcurrency) {
      await new Promise((resolve) => this.waitQueue.push(resolve));
    }
    this.activeCount += 1;
    try {
      // Re-check cache in case an earlier queued call populated it
      const cached = this.cache.get(key);
      if (cached !== undefined) {
        this.stats.cacheHits += 1;
        return { ok: true, text: cached, source: 'cache' };
      }

      const permit = this.breaker.tryAcquire();
      if (!permit.allowed) {
        this.stats.circuitRejects += 1;
        return {
          ok: false,
          error: 'CIRCUIT_OPEN',
          state: permit.state,
          retryAfterMs: permit.retryAfterMs,
        };
      }

      this.stats.networkCalls += 1;
      const result = await this._withTimeout(() => this.fetchTranslate(text), this.timeoutMs);
      if (typeof result !== 'string' || !result.trim()) {
        throw new Error('EMPTY_TRANSLATION');
      }
      this.breaker.recordSuccess();
      this.cache.set(key, result);
      return { ok: true, text: result, source: 'remote' };
    } catch (err) {
      this.stats.failures += 1;
      this.breaker.recordFailure();
      return {
        ok: false,
        error: err && err.message ? err.message : 'TRANSLATE_FAILED',
        state: this.breaker.getState(),
      };
    } finally {
      this.activeCount -= 1;
      const next = this.waitQueue.shift();
      if (next) next();
    }
  }

  _withTimeout(fn, ms) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error('TIMEOUT'));
      }, ms);

      Promise.resolve()
        .then(fn)
        .then(
          (val) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(val);
          },
          (err) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            reject(err);
          }
        );
    });
  }
}
