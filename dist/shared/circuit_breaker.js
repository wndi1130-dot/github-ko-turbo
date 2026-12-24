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
    // Monotonic epoch, bumped on every state transition. Async callers capture the
    // epoch at acquisition time so late results cannot pollute a fresh cooldown.
    this.epoch = 0;
  }

  getState() {
    this._refreshTransition();
    return this.state;
  }

  _setState(nextState) {
    if (this.state !== nextState) {
      this.state = nextState;
      this.epoch += 1;
    }
  }

  _refreshTransition() {
    if (this.state === CB_STATE.OPEN) {
      if (this.now() - this.openedAt >= this.cooldownMs) {
        this._setState(CB_STATE.HALF_OPEN);
        this.halfOpenInFlight = false;
      }
    }
  }

  /**
   * Attempts to reserve permission to perform a backend call.
   * Returns { allowed, state, retryAfterMs, epoch }.
   */
  tryAcquire() {
    this._refreshTransition();

    if (this.state === CB_STATE.CLOSED) {
      return { allowed: true, state: this.state, retryAfterMs: 0, epoch: this.epoch };
    }

    if (this.state === CB_STATE.OPEN) {
      const remaining = Math.max(0, this.cooldownMs - (this.now() - this.openedAt));
      return { allowed: false, state: this.state, retryAfterMs: remaining, epoch: this.epoch };
    }

    // HALF_OPEN: allow strictly 1 probe request at a time
    if (this.halfOpenInFlight) {
      return { allowed: false, state: this.state, retryAfterMs: 1000, epoch: this.epoch };
    }
    this.halfOpenInFlight = true;
    return { allowed: true, state: this.state, retryAfterMs: 0, epoch: this.epoch };
  }

  _isStale(expectedEpoch) {
    return expectedEpoch !== undefined && expectedEpoch !== null && expectedEpoch !== this.epoch;
  }

  recordSuccess(expectedEpoch) {
    if (this._isStale(expectedEpoch)) return;
    this._setState(CB_STATE.CLOSED);
    this.consecutiveFailures = 0;
    this.openedAt = 0;
    this.halfOpenInFlight = false;
  }

  recordFailure(expectedEpoch) {
    if (this._isStale(expectedEpoch)) return;
    if (this.state === CB_STATE.HALF_OPEN) {
      this._setState(CB_STATE.OPEN);
      this.openedAt = this.now();
      this.halfOpenInFlight = false;
      this.consecutiveFailures = this.failureThreshold;
      return;
    }

    this.consecutiveFailures += 1;
    if (this.consecutiveFailures >= this.failureThreshold) {
      this._setState(CB_STATE.OPEN);
      this.openedAt = this.now();
      this.halfOpenInFlight = false;
    }
  }

  reset() {
    // Explicit reset always wins AND must invalidate stale in-flight permits, even
    // when the breaker is already CLOSED (where a state transition would not bump epoch).
    this.epoch += 1;
    this.state = CB_STATE.CLOSED;
    this.consecutiveFailures = 0;
    this.openedAt = 0;
    this.halfOpenInFlight = false;
  }

  /** Serializable snapshot for MV3 worker sleep/wake persistence. */
  serialize() {
    return {
      state: this.state,
      openedAt: this.openedAt,
      consecutiveFailures: this.consecutiveFailures,
      epoch: this.epoch,
    };
  }

  /** Restores a previously serialized snapshot (best-effort, validates fields). */
  restore(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') return false;
    const validStates = new Set([CB_STATE.CLOSED, CB_STATE.OPEN, CB_STATE.HALF_OPEN]);
    if (!validStates.has(snapshot.state)) return false;
    this.state = snapshot.state;
    this.openedAt = Number.isFinite(snapshot.openedAt) ? snapshot.openedAt : 0;
    this.consecutiveFailures = Number.isFinite(snapshot.consecutiveFailures)
      ? snapshot.consecutiveFailures
      : 0;
    this.epoch = Number.isFinite(snapshot.epoch) ? snapshot.epoch : this.epoch;
    this.halfOpenInFlight = false;
    return true;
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
    // Bumped by clearCaches(); in-flight calls captured under an older generation
    // must not insert results into a freshly cleared cache.
    this.cacheGeneration = 0;
    this.stats = {
      cacheHits: 0,
      dedupHits: 0,
      networkCalls: 0,
      failures: 0,
      circuitRejects: 0,
    };
  }

  async translate(text) {
    // Capture the cache generation at ENTRY (before the dedup check and before any semaphore
    // await). A clearCaches() that happens while this call waits on the semaphore must
    // invalidate this call's eventual cache write AND its in-flight coalescing entry.
    const reqGen = this.cacheGeneration;
    const key = this.keyFn(text);
    const flightKey = `${reqGen}:${key}`;

    const cached = this.cache.get(key);
    if (cached !== undefined) {
      this.stats.cacheHits += 1;
      return { ok: true, text: cached, source: 'cache' };
    }

    if (this.inFlight.has(flightKey)) {
      this.stats.dedupHits += 1;
      return this.inFlight.get(flightKey);
    }

    const promise = this._executeWithSemaphore(text, key, reqGen);
    this.inFlight.set(flightKey, promise);
    try {
      return await promise;
    } finally {
      // Only remove OUR entry: a later generation may have replaced it under another key.
      if (this.inFlight.get(flightKey) === promise) this.inFlight.delete(flightKey);
    }
  }

  async _executeWithSemaphore(text, key, reqGen) {
    // Strictly bounded permit acquisition: a woken waiter re-checks the count under
    // the single-threaded event loop, so `activeCount` can never exceed maxConcurrency
    // even when several wakeups queue up concurrently.
    while (this.activeCount >= this.maxConcurrency) {
      await new Promise((resolve) => this.waitQueue.push(resolve));
    }
    this.activeCount += 1;
    // Falls back to the post-await generation only for legacy callers that omitted it.
    const startGeneration = reqGen === undefined ? this.cacheGeneration : reqGen;
    let permitEpoch;
    try {
      // Re-check cache in case an earlier queued call populated it
      const cached = this.cache.get(key);
      if (cached !== undefined) {
        this.stats.cacheHits += 1;
        return { ok: true, text: cached, source: 'cache' };
      }

      const permit = this.breaker.tryAcquire();
      permitEpoch = permit.epoch;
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
      const controller =
        typeof AbortController === 'function' ? new AbortController() : null;
      const result = await this._withTimeout(
        () => this.fetchTranslate(text, controller ? controller.signal : undefined),
        this.timeoutMs,
        controller
      );
      if (typeof result !== 'string' || !result.trim()) {
        throw new Error('EMPTY_TRANSLATION');
      }
      this.breaker.recordSuccess(permit.epoch);
      // Drop the result if the cache was cleared after this call ENTERED (possibly while
      // it was still queued on the semaphore), so a stale result can never re-insert.
      if (startGeneration === this.cacheGeneration) {
        this.cache.set(key, result);
      }
      return { ok: true, text: result, source: 'remote' };
    } catch (err) {
      this.stats.failures += 1;
      this.breaker.recordFailure(permitEpoch);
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

  /**
   * Clears the memory cache and invalidates in-flight permits, so a translation that
   * resolves after a user "clear cache" can never re-insert the deleted entry.
   * Returns the new cache generation so callers can pass it along if needed.
   */
  clearCaches() {
    this.cacheGeneration += 1;
    this.cache.clear();
    return this.cacheGeneration;
  }

  _withTimeout(fn, ms, controller) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          controller?.abort(new Error('TIMEOUT'));
        } catch {
          // ignore abort errors
        }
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
