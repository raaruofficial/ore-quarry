// strobe-guard.js — Seeker Platform Framework
//
// HOLE ANSWERED: X-1 — the climax is a safety surface, not a preference.
// A settlement eruption with a FOV punch, positional shake, and a
// full-screen flash can breach photosensitivity guidance (WCAG 2.3.1:
// no more than three flashes in any one-second period) all by itself —
// and `prefers-reduced-motion` handling that calms the chrome while
// leaving the eruption intact protects the decoration and exposes the
// user to the hazard.
//
// THE GUARD: a hard, governor-independent cap on full-screen luminance
// flashes — 3 per second, for ALL users, enforced in the effect layer.
// Every eruption-class effect must pass its flash through
// guard.flash() (or a wrapped emitter from guard.limit()); a flash
// that would breach the cap is SUPPRESSED, counted, and reported —
// the fact (who won, how big) is rendered by the non-flash channels,
// the assault is not. With reduced motion the cap is ZERO: no
// full-screen flashes at all, and shake/punch classes are refused by
// the same gate (guard.motion()).
//
// A "flash" is a full-screen luminance swing at or above
// flashThreshold (fraction of full scale). Sub-threshold luminance
// changes are not flashes and pass uncounted. Timing is a monotonic
// clock, injected for the rig (hole L-8: wall clock never governs).
// Product-agnostic, no imports.

export const MAX_FLASHES_PER_SECOND = 3;

export function createStrobeGuard(options = {}) {
  const maxPerSecond = options.maxPerSecond ?? MAX_FLASHES_PER_SECOND;
  const windowMs = options.windowMs ?? 1000;
  const flashThreshold = options.flashThreshold ?? 0.5;
  const now = typeof options.now === 'function' ? options.now : () => performance.now();
  const onSuppressed = typeof options.onSuppressed === 'function' ? options.onSuppressed : null;
  let reducedMotion = !!options.reducedMotion;

  let flashTimes = [];   // monotonic stamps of admitted flashes
  let suppressed = 0;

  function prune(t) {
    flashTimes = flashTimes.filter((s) => t - s < windowMs);
  }

  function cap() {
    return reducedMotion ? 0 : maxPerSecond;
  }

  return {
    // Ask permission for one full-screen flash of the given luminance
    // swing (0..1+). Returns true if the flash may fire. Suppressed
    // flashes are counted and reported via onSuppressed.
    flash(swing = 1) {
      if (!(swing >= flashThreshold)) return true; // not a flash
      const t = now();
      prune(t);
      if (flashTimes.length < cap()) {
        flashTimes.push(t);
        return true;
      }
      suppressed += 1;
      if (onSuppressed) onSuppressed({ swing, suppressed, cap: cap() });
      return false;
    },
    // Shake / FOV-punch class motion: allowed normally, refused
    // outright under reduced motion.
    motion() {
      return !reducedMotion;
    },
    // Wrap an effect emitter: the wrapped function runs only when its
    // flash is admitted; otherwise it is dropped (and counted).
    limit(effectFn, swing = 1) {
      return (...args) => {
        if (!this.flash(swing)) return false;
        effectFn(...args);
        return true;
      };
    },
    setReducedMotion(value) {
      reducedMotion = !!value;
    },
    get reducedMotion() { return reducedMotion; },
    get capPerSecond() { return cap(); },
    get stats() {
      prune(now());
      return { admittedInWindow: flashTimes.length, suppressed, cap: cap() };
    },
  };
}
