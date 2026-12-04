// lifecycle.js — Seeker Platform Framework
//
// LIMIT ANSWERED: background death. A WebView scene does not run in the
// background — the page is hidden, timers throttle, the render loop
// stalls, and on return a naive scene is either frozen mid-frame or
// seconds behind the world. The fix is structural:
//
//   - Pause on hide: the render loop and scene timers stop the moment the
//     page is hidden (createLifecycle + createPausableClock), so nothing
//     burns battery or drifts while nobody is looking.
//   - Rebuild on return, don't catch up: scene state is a fold over the
//     title's event stream, keyed by (stream, seq). createRebuilder()
//     replays the missed events with animation suppressed, so on
//     foreground the scene is instantly CORRECT — it never re-animates
//     history to get there.
//   - Reduced motion is a starting profile, not an afterthought:
//     prefers-reduced-motion starts the scene in its calm profile.
//
// Product-agnostic: events are any objects carrying a numeric `seq`;
// state and the apply function belong to the adopter. No imports.
// Thresholds are ESTIMATES until the adopting title's on-device
// measurement pass runs (see PLATFORM.md honesty clause).

export function prefersReducedMotion(env = {}) {
  const mm = env.matchMedia ??
    (typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia.bind(window)
      : null);
  if (!mm) return false;
  try {
    return !!mm('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

// Wires visibilitychange → onPause / onResume. The adopter's render loop
// checks `paused` (or stops itself inside onPause).
export function createLifecycle(options = {}) {
  let paused = false;
  let listening = false;

  function onVisibilityChange() {
    if (typeof document === 'undefined') return;
    if (document.hidden && !paused) {
      paused = true;
      if (typeof options.onPause === 'function') options.onPause();
    } else if (!document.hidden && paused) {
      paused = false;
      if (typeof options.onResume === 'function') options.onResume();
    }
  }

  return {
    start() {
      if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
        document.addEventListener('visibilitychange', onVisibilityChange);
        listening = true;
        paused = !!document.hidden;
      }
      return this;
    },
    stop() {
      if (listening && typeof document.removeEventListener === 'function') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      listening = false;
    },
    get paused() {
      return paused;
    },
    // Start calm when the user has asked the OS for reduced motion.
    get calm() {
      return prefersReducedMotion(options.env ?? {});
    },
  };
}

// A clock that only advances while the scene is visible: animation and
// timer state driven by it freeze cleanly on hide instead of jumping.
export function createPausableClock() {
  let accumulated = 0;
  let lastStamp = null;
  let running = true;
  return {
    tick(nowMs) {
      if (lastStamp == null) {
        lastStamp = nowMs;
        return accumulated;
      }
      if (running) accumulated += nowMs - lastStamp;
      lastStamp = nowMs;
      return accumulated;
    },
    pause() {
      running = false;
    },
    resume() {
      running = true;
    },
    reset() {
      accumulated = 0;
      lastStamp = null;
    },
    get now() {
      return accumulated;
    },
    get running() {
      return running;
    },
  };
}

// Event-sourced state: state = fold(apply, events), deduplicated and
// ordered by each event's numeric `seq`.
//
//   ingest(event)            — the live path; applies with animation.
//   resumeFrom(events, seq)  — the foreground path: applies every event
//                              after `seq` with animation SUPPRESSED, so
//                              the rebuilt state is instantly correct.
// apply(state, event, { animate }) may mutate state in place or return
// its replacement; returning undefined keeps the (mutated) state.
export function createRebuilder({ initialState, apply } = {}) {
  if (typeof apply !== 'function') {
    throw new Error('platform/lifecycle: createRebuilder requires an apply(state, event, opts) function');
  }
  let state = initialState;
  let lastSeq = -1;

  function applyOne(event, animate) {
    const next = apply(state, event, { animate });
    if (next !== undefined) state = next;
    if (typeof event.seq === 'number' && event.seq > lastSeq) lastSeq = event.seq;
  }

  return {
    ingest(event) {
      if (!event || typeof event.seq !== 'number') return 'ignored';
      if (event.seq <= lastSeq) return 'duplicate';
      applyOne(event, true);
      return 'applied';
    },
    resumeFrom(events, fromSeq) {
      const floor = typeof fromSeq === 'number' ? fromSeq : lastSeq;
      let applied = 0;
      for (const event of events ?? []) {
        if (!event || typeof event.seq !== 'number') continue;
        if (event.seq <= floor || event.seq <= lastSeq) continue;
        applyOne(event, false);
        applied += 1;
      }
      return { state, lastSeq, applied };
    },
    reset(nextState, nextSeq = -1) {
      state = nextState;
      lastSeq = nextSeq;
    },
    get state() {
      return state;
    },
    get lastSeq() {
      return lastSeq;
    },
  };
}
