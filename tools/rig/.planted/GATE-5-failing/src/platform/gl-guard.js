// gl-guard.js — Seeker Platform Framework
//
// HOLE ANSWERED: D-5 (first half) — WebGL context loss had no story.
// Android WebViews lose WebGL contexts under memory pressure and GPU
// resets, mid-session, mid-spectacle. Without handlers the title shows
// a frozen last frame or a black screen where a live round's facts
// should be. The framework's answer is mandatory and structural:
//
//   - webglcontextlost: the guard calls preventDefault() (which is
//     what makes restoration possible at all), FREEZES the event fold
//     — events arriving during the outage are buffered, never applied
//     to a scene that isn't there — and notifies the title, whose job
//     is to swap in the DOM facts board (facts-board.js) fed by the
//     same fold. The facts stay readable with zero GPU.
//   - webglcontextrestored: the buffered events flush through the fold
//     with animation suppressed (resume semantics: state, never
//     re-fired effects — hole L-4), and the title rebuilds its scene
//     from the fold state and swaps the canvas back in.
//   - GL unavailable at boot: probeGlSupport() lets the title boot
//     straight into the facts board instead of an error page.
//
// The guard is duck-typed (canvas: addEventListener/removeEventListener;
// fold: anything with ingest(event) — e.g. lifecycle's createRebuilder)
// and product-agnostic. No imports.

export function probeGlSupport(env = {}) {
  try {
    const doc = env.document ?? (typeof document !== 'undefined' ? document : null);
    if (!doc || typeof doc.createElement !== 'function') return { supported: false, kind: null };
    const canvas = doc.createElement('canvas');
    if (!canvas || typeof canvas.getContext !== 'function') return { supported: false, kind: null };
    if (canvas.getContext('webgl2')) return { supported: true, kind: 'webgl2' };
    if (canvas.getContext('webgl') || canvas.getContext('experimental-webgl')) {
      return { supported: true, kind: 'webgl1' };
    }
    return { supported: false, kind: null };
  } catch {
    return { supported: false, kind: null };
  }
}

// createGlGuard({ canvas, fold, onContextLost, onContextRestored })
//   fold: { ingest(event) } — wrapped so ingest() queues while lost.
//   The returned guard exposes the WRAPPED fold as guard.fold: titles
//   must feed events through it, so the freeze cannot be bypassed.
export function createGlGuard({ canvas, fold, onContextLost, onContextRestored } = {}) {
  if (!canvas || typeof canvas.addEventListener !== 'function') {
    throw new Error('platform/gl-guard: createGlGuard requires a canvas-like object');
  }
  if (!fold || typeof fold.ingest !== 'function') {
    throw new Error('platform/gl-guard: createGlGuard requires a fold with ingest(event)');
  }

  let lost = false;
  let listening = false;
  let buffered = [];
  let lostCount = 0;

  function handleLost(event) {
    // preventDefault is what permits the browser to restore the
    // context later; without it the loss is permanent for this canvas.
    if (event && typeof event.preventDefault === 'function') event.preventDefault();
    if (lost) return;
    lost = true;
    lostCount += 1;
    if (typeof onContextLost === 'function') onContextLost({ buffered: buffered.length, lostCount });
  }

  function handleRestored() {
    if (!lost) return;
    lost = false;
    const queued = buffered;
    buffered = [];
    // Flush as a resume: if the fold supports resumeFrom, use it so
    // history lands WITHOUT animation (state, never effects — L-4);
    // otherwise ingest in order.
    let applied = queued.length;
    if (typeof fold.resumeFrom === 'function' && typeof fold.lastSeq === 'number') {
      const res = fold.resumeFrom(queued, fold.lastSeq);
      applied = res?.applied ?? queued.length;
    } else {
      for (const event of queued) fold.ingest(event);
    }
    if (typeof onContextRestored === 'function') {
      onContextRestored({ flushed: applied, lostCount });
    }
  }

  const wrappedFold = {
    ingest(event) {
      if (lost) {
        buffered.push(event);
        return 'buffered';
      }
      return fold.ingest(event);
    },
    get bufferedCount() { return buffered.length; },
    get inner() { return fold; },
  };

  return {
    start() {
      if (listening) return this;
      canvas.addEventListener('webglcontextlost', handleLost);
      canvas.addEventListener('webglcontextrestored', handleRestored);
      listening = true;
      return this;
    },
    stop() {
      if (!listening) return;
      canvas.removeEventListener('webglcontextlost', handleLost);
      canvas.removeEventListener('webglcontextrestored', handleRestored);
      listening = false;
    },
    // For titles (and tests) that drive the transitions directly.
    simulateLoss() { handleLost({ preventDefault() {} }); },
    simulateRestore() { handleRestored(); },
    get contextLost() { return lost; },
    get lostCount() { return lostCount; },
    get fold() { return wrappedFold; },
  };
}
