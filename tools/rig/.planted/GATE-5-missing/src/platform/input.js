// input.js — Seeker Platform Framework
//
// LIMIT ANSWERED: touch / latency hygiene. Pointer-move picking is the
// classic WebView scene leak: a raw pointermove stream can fire far
// faster than the frame rate, and raycasting a full scene per event
// burns the CPU frame budget on redundant work — most of it against
// objects that can never be picked.
//
// createPointerPicker coalesces the stream: moves only RECORD the latest
// pointer position; at most one raycast runs per animation frame; and
// the adopter's raycast callback is expected to test instanced meshes
// only (the pickable set), never the whole scene graph. Taps that need
// an answer now use pickNow(), which raycasts immediately, once.
//
// Product-agnostic: the raycast itself (three Raycaster, a custom test,
// anything returning a hit or null) belongs to the adopter. No imports.

export function createPointerPicker(options = {}) {
  const { element, raycast, onPick } = options;
  if (!element || typeof element.addEventListener !== 'function') {
    throw new Error('platform/input: createPointerPicker requires a DOM element');
  }
  if (typeof raycast !== 'function') {
    throw new Error('platform/input: createPointerPicker requires a raycast(ndc) function');
  }
  const scheduleFrame = typeof options.raf === 'function'
    ? options.raf
    : (cb) => (typeof requestAnimationFrame !== 'undefined'
        ? requestAnimationFrame(cb)
        : setTimeout(() => cb(Date.now()), 16));

  let attached = false;
  let pending = null;      // latest NDC pointer awaiting a frame
  let frameQueued = false;

  function toNDC(event) {
    const rect = element.getBoundingClientRect();
    const width = rect.width || 1;
    const height = rect.height || 1;
    return {
      x: ((event.clientX - rect.left) / width) * 2 - 1,
      y: -((event.clientY - rect.top) / height) * 2 + 1,
    };
  }

  function runFrame() {
    frameQueued = false;
    if (!pending) return;
    const ndc = pending;
    pending = null;
    const hit = raycast(ndc);
    if (typeof onPick === 'function') onPick(hit, ndc);
  }

  function onPointerMove(event) {
    pending = toNDC(event);
    if (!frameQueued) {
      frameQueued = true;
      scheduleFrame(runFrame);
    }
  }

  return {
    attach() {
      if (attached) return this;
      element.addEventListener('pointermove', onPointerMove, { passive: true });
      attached = true;
      return this;
    },
    detach() {
      if (!attached) return;
      element.removeEventListener('pointermove', onPointerMove);
      attached = false;
      pending = null;
    },
    // Immediate single raycast for taps/clicks — no coalescing, no queue.
    pickNow(event) {
      const ndc = toNDC(event);
      const hit = raycast(ndc);
      if (typeof onPick === 'function') onPick(hit, ndc);
      return hit;
    },
    get attached() {
      return attached;
    },
  };
}
