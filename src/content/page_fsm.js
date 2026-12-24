/**
 * PageController Virtual Finite State Machine (FSM)
 *
 * States:
 *   IDLE      -> Initial state before boot
 *   ACTIVE    -> Translating UI/content and observing DOM/route transitions
 *   PAUSED    -> User toggled original English view (restored cleanly, observer idle)
 *   DESTROYED -> Permanently torn down (idempotent cleanup)
 *
 * Key invariants:
 *   1. Every route transition, toggle, or settings reload monotonically bumps `generation`.
 *      Any async Tier 2 translation resolving for an older generation is dropped.
 *   2. Self-induced DOM writes happen inside `runGuardedMutation()` which sets `isMutating`
 *      depth counter so MutationObserver never re-enters an infinite loop.
 *   3. Repeated start/pause/route events are idempotent and never leak timers/observers.
 */

export const PAGE_STATE = Object.freeze({
  IDLE: 'IDLE',
  ACTIVE: 'ACTIVE',
  PAUSED: 'PAUSED',
  DESTROYED: 'DESTROYED',
});

export class PageControllerFSM {
  constructor(hooks = {}) {
    this.state = PAGE_STATE.IDLE;
    this.generation = 0;
    this.currentUrl = '';
    this.mutationDepth = 0;
    this.hooks = hooks;
    this.transitionLog = [];
  }

  get isMutating() {
    return this.mutationDepth > 0;
  }

  isGenerationCurrent(gen) {
    return this.state === PAGE_STATE.ACTIVE && gen === this.generation;
  }

  runGuardedMutation(fn) {
    this.mutationDepth += 1;
    try {
      return fn();
    } finally {
      this.mutationDepth -= 1;
    }
  }

  _record(from, to, reason) {
    this.transitionLog.push({ from, to, reason, gen: this.generation });
    if (this.transitionLog.length > 50) this.transitionLog.shift();
  }

  start(url, enabled = true) {
    if (this.state === PAGE_STATE.DESTROYED) return this.generation;
    // Idempotent guard: if already started on the same URL with same enabled state, do not bump generation
    if (this.state !== PAGE_STATE.IDLE) {
      if (url && url !== this.currentUrl) {
        this.onRouteChange(url);
      }
      if (enabled && this.state === PAGE_STATE.PAUSED) this.resume();
      else if (!enabled && this.state === PAGE_STATE.ACTIVE) this.pause();
      return this.generation;
    }
    this.currentUrl = url || '';
    const prev = this.state;

    if (!enabled) {
      this.generation += 1;
      this.state = PAGE_STATE.PAUSED;
      this._record(prev, this.state, 'start_paused');
      this.hooks.onPause?.(this.generation);
      return this.generation;
    }

    this.generation += 1;
    this.state = PAGE_STATE.ACTIVE;
    this._record(prev, this.state, 'start_active');
    this.hooks.onActivate?.(this.generation, this.currentUrl, 'initial');
    return this.generation;
  }

  onRouteChange(newUrl) {
    if (this.state === PAGE_STATE.DESTROYED) return false;
    const normalized = newUrl || '';
    if (normalized === this.currentUrl && this.state !== PAGE_STATE.IDLE) {
      return false;
    }
    this.currentUrl = normalized;
    this.generation += 1;
    this._record(this.state, this.state, 'route_change');
    if (this.state === PAGE_STATE.ACTIVE) {
      this.hooks.onRouteActivated?.(this.generation, normalized);
    } else {
      this.hooks.onRouteWhilePaused?.(this.generation, normalized);
    }
    return true;
  }

  /**
   * Turbo can replace `document.body` for a render on the SAME url. Existing observers
   * and translated nodes are detached, but `onRouteChange` treats a same-URL change as a
   * no-op. This forces a fresh generation + re-activation even when the url is unchanged.
   */
  forceResetForBodySwap(newUrl) {
    if (this.state === PAGE_STATE.DESTROYED) return this.generation;
    const normalized = newUrl || this.currentUrl;
    this.currentUrl = normalized;
    this.generation += 1;
    const prev = this.state;
    if (this.state === PAGE_STATE.ACTIVE) {
      this._record(prev, this.state, 'body_swap');
      this.hooks.onRouteActivated?.(this.generation, normalized);
    } else {
      this._record(prev, this.state, 'body_swap');
      this.hooks.onRouteWhilePaused?.(this.generation, normalized);
    }
    return this.generation;
  }

  pause() {
    if (this.state === PAGE_STATE.DESTROYED || this.state === PAGE_STATE.PAUSED) {
      return this.generation;
    }
    const prev = this.state;
    this.generation += 1;
    this.state = PAGE_STATE.PAUSED;
    this._record(prev, this.state, 'pause');
    this.hooks.onPause?.(this.generation);
    return this.generation;
  }

  resume() {
    if (this.state === PAGE_STATE.DESTROYED || this.state === PAGE_STATE.ACTIVE) {
      return this.generation;
    }
    const prev = this.state;
    this.generation += 1;
    this.state = PAGE_STATE.ACTIVE;
    this._record(prev, this.state, 'resume');
    this.hooks.onActivate?.(this.generation, this.currentUrl, 'resume');
    return this.generation;
  }

  toggle() {
    if (this.state === PAGE_STATE.ACTIVE) {
      this.pause();
      return false;
    }
    if (this.state === PAGE_STATE.PAUSED || this.state === PAGE_STATE.IDLE) {
      this.resume();
      return true;
    }
    return false;
  }

  retranslate(reason = 'settings_changed') {
    if (this.state !== PAGE_STATE.ACTIVE) return this.generation;
    this.generation += 1;
    this._record(this.state, this.state, reason);
    this.hooks.onRetranslate?.(this.generation, reason);
    return this.generation;
  }

  destroy() {
    if (this.state === PAGE_STATE.DESTROYED) return;
    const prev = this.state;
    this.generation += 1;
    this.state = PAGE_STATE.DESTROYED;
    this._record(prev, this.state, 'destroy');
    this.hooks.onDestroy?.(this.generation);
  }
}
