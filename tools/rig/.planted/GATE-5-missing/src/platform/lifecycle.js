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
//
// HOLE ANSWERED: L-7 — visibility flapping. A notification-shade pull,
// a permission prompt, a wallet sheet: each fires hidden→visible, and a
// naive handler pauses, tears down, and bursts a resume on every flap —
// hitching at the exact moment a dApp most needs to look solid. So the
// pause is DEBOUNCED: a hidden period shorter than debounceMs (default
// 1500) never reaches onPause at all — the render loop's own rAF simply
// doesn't fire while hidden, which costs nothing. Only a real
// backgrounding pauses. Resume is immediate and allocation-free.
export function createLifecycle(options = {}) {
  const debounceMs = options.debounceMs ?? 1500;
  const setTimer = options.setTimeout ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = options.clearTimeout ?? ((id) => clearTimeout(id));
  const doc = options.document ?? (typeof document !== 'undefined' ? document : null);
  let paused = false;
  let listening = false;
  let pendingPause = null;

  function cancelPendingPause() {
    if (pendingPause != null) { clearTimer(pendingPause); pendingPause = null; }
  }

  function onVisibilityChange() {
    if (!doc) return;
    if (doc.hidden && !paused) {
      if (debounceMs <= 0) {
        paused = true;
        if (typeof options.onPause === 'function') options.onPause();
      } else if (pendingPause == null) {
        pendingPause = setTimer(() => {
          pendingPause = null;
          if (doc.hidden && !paused) {
            paused = true;
            if (typeof options.onPause === 'function') options.onPause();
          }
        }, debounceMs);
      }
    } else if (!doc.hidden) {
      cancelPendingPause(); // a flap: nothing ever paused, nothing resumes
      if (paused) {
        paused = false;
        if (typeof options.onResume === 'function') options.onResume();
      }
    }
  }

  return {
    start() {
      if (doc && typeof doc.addEventListener === 'function') {
        doc.addEventListener('visibilitychange', onVisibilityChange);
        listening = true;
        paused = !!doc.hidden;
      }
      return this;
    },
    stop() {
      cancelPendingPause();
      if (listening && typeof doc.removeEventListener === 'function') {
        doc.removeEventListener('visibilitychange', onVisibilityChange);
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

// HOLE ANSWERED: L-9 — WebView process death is not a visibility event.
// Android kills WebView renderer processes under memory pressure and
// the shell reloads the page; in-memory resume state dies with it. The
// framework's cold-resume contract: the feed layer persists its cursor
// — { segment, seq, snapshot } — on a throttled cadence, and a cold
// start re-enters via snapshot + stream, never by accumulating from
// mid-segment. createCursorStore is that persistence, duck-typed over
// any { getItem, setItem } storage.
export function createCursorStore({ storage, key = 'seeker-framework.cursor', throttleMs = 1000, now } = {}) {
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
  const clock = typeof now === 'function' ? now : () => Date.now();
  let lastWrite = -Infinity;
  let pendingValue = null;

  function write(value) {
    if (!store) return false;
    try {
      store.setItem(key, JSON.stringify(value));
      lastWrite = clock();
      pendingValue = null;
      return true;
    } catch {
      return false;
    }
  }

  return {
    // Throttled save: at most one write per throttleMs; the latest
    // value is kept for flush().
    save(cursor) {
      pendingValue = cursor;
      if (clock() - lastWrite >= throttleMs) return write(cursor);
      return false;
    },
    // Write the pending value now (pause, settle, shutdown).
    flush() {
      return pendingValue ? write(pendingValue) : false;
    },
    load() {
      if (!store) return null;
      try {
        const raw = store.getItem(key);
        return raw ? JSON.parse(raw) : null;
      } catch {
        return null;
      }
    },
    clear() {
      pendingValue = null;
      try { store?.removeItem(key); } catch { /* absence is fine */ }
    },
    get supported() { return !!store; },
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
//
// SNAPSHOT events (hole L-3) are the one exception to the live path's
// animation: a snapshot is a mid-segment reconciliation — authoritative
// state arriving to repair a fold that may have drifted — so ingest
// applies it with animation SUPPRESSED even live. State snaps; effects
// never re-fire for a correction.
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
      applyOne(event, event.kind !== 'snapshot');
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
