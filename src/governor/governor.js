// governor.js — Seeker Platform Framework
//
// LIMIT ANSWERED: thermals + GPU headroom. A WebView scene that flies for
// 30 seconds and throttles into sludge by minute three is a failed scene.
// The design target is the 10-minute sustained state on a warm phone, so
// quality is a feedback system, not a setting.
//
// An FPS-feedback loop (rolling ~2 s windows) walks a single quality ladder
// in a fixed order — render scale first, then particle counts, then
// post/bloom off — and steps back up only after sustained headroom, with
// hysteresis so the ladder never oscillates. A sustained FPS decline at
// constant quality is treated as a thermal proxy and triggers a preemptive
// step-down BEFORE the floor is hit.
//
// FLOORS PROTECT THE FACTS: the ladder degrades spectacle only. Whatever
// the adopting title treats as content (its data made visible) is never
// wired into this ladder.
//
// Product-agnostic: no imports, no title vocabulary. The renderer is
// duck-typed (setPixelRatio / getPixelRatio); everything else reaches the
// scene through hooks the adopter supplies.
//
// Thresholds are ESTIMATES until the adopting title's on-device
// measurement pass runs (see PLATFORM.md honesty clause).

// The ladder, best → most degraded. Order is the contract: scale steps
// (1.0 → 0.85 → 0.7 → 0.6), then particle tiers, then post off.
export const QUALITY_LEVELS = [
  { name: 'full',         renderScale: 1.0,  particleFraction: 1.0,  post: true  },
  { name: 'scale-85',     renderScale: 0.85, particleFraction: 1.0,  post: true  },
  { name: 'scale-70',     renderScale: 0.7,  particleFraction: 1.0,  post: true  },
  { name: 'scale-60',     renderScale: 0.6,  particleFraction: 1.0,  post: true  },
  { name: 'particles-60', renderScale: 0.6,  particleFraction: 0.6,  post: true  },
  { name: 'particles-35', renderScale: 0.6,  particleFraction: 0.35, post: true  },
  { name: 'particles-15', renderScale: 0.6,  particleFraction: 0.15, post: true  },
  { name: 'post-off',     renderScale: 0.6,  particleFraction: 0.15, post: false },
];

const MAX_LEVEL = QUALITY_LEVELS.length - 1;

export function createGovernor(options = {}) {
  const targetFps = options.targetFps ?? 60;
  const windowMs = options.windowMs ?? 2000;
  const downFps = options.downFps ?? targetFps * 0.92;   // below → step down
  const upFps = options.upFps ?? targetFps * 0.995;      // above → build up-streak
  const upWindowsNeeded = options.upWindows ?? 4;        // ~8 s of headroom
  const dwellDownMs = options.dwellDownMs ?? 3000;       // min time between steps
  const dwellUpMs = options.dwellUpMs ?? 6000;           // up-steps are lazier
  // Thermal proxy: FPS history across the last N windows at constant level.
  const trendWindows = options.trendWindows ?? 3;
  const trendDropFps = options.trendDropFps ?? 4;        // cumulative decline

  let renderer = null;
  let basePixelRatio = options.basePixelRatio ?? 1;
  let hooks = {};
  let level = Math.min(options.startLevel ?? 0, MAX_LEVEL);
  let levelFloor = 0; // external clamp (e.g. power guard): never better than this
  let particleBudget = options.particleBudget ?? 0; // ceiling set by the adopter

  let nowMs = 0;              // internal clock, advanced by tick(dt)
  let lastChangeAt = -Infinity;
  let winFrames = 0;
  let winElapsed = 0;
  let upStreak = 0;
  let fpsHistory = [];        // [{ fps, level }] per closed window

  function currentConfig() {
    return QUALITY_LEVELS[level];
  }

  function apply() {
    const cfg = currentConfig();
    if (renderer && typeof renderer.setPixelRatio === 'function') {
      renderer.setPixelRatio(basePixelRatio * cfg.renderScale);
    }
    if (typeof hooks.onParticleBudget === 'function') {
      hooks.onParticleBudget(Math.round(particleBudget * cfg.particleFraction), cfg);
    }
    if (typeof hooks.onPostEnabled === 'function') {
      hooks.onPostEnabled(cfg.post, cfg);
    }
    if (typeof hooks.onLevelChange === 'function') {
      hooks.onLevelChange(level, cfg);
    }
  }

  function setLevel(next, reason) {
    const clamped = Math.max(levelFloor, Math.min(MAX_LEVEL, next));
    if (clamped === level) return false;
    level = clamped;
    lastChangeAt = nowMs;
    upStreak = 0;
    fpsHistory = [];
    if (typeof hooks.onStep === 'function') hooks.onStep(level, currentConfig(), reason);
    apply();
    return true;
  }

  function evaluateWindow(fps) {
    fpsHistory.push({ fps, level });
    if (fpsHistory.length > trendWindows + 2) fpsHistory.shift();

    // Thermal proxy: steady decline at constant quality → step down early,
    // before the absolute floor forces it. Checked before the plain
    // threshold so a slow slide is caught while there is still headroom.
    if (fpsHistory.length >= trendWindows) {
      const recent = fpsHistory.slice(-trendWindows);
      const sameLevel = recent.every((h) => h.level === level);
      const declining =
        recent[0].fps - recent[recent.length - 1].fps >= trendDropFps &&
        recent.every((h, i) => i === 0 || h.fps <= recent[i - 1].fps + 0.5);
      if (sameLevel && declining && nowMs - lastChangeAt >= dwellDownMs) {
        if (setLevel(level + 1, 'thermal-decline')) return;
      }
    }

    if (fps < downFps) {
      upStreak = 0;
      if (nowMs - lastChangeAt >= dwellDownMs) setLevel(level + 1, 'fps-below-target');
    } else if (fps >= upFps) {
      upStreak += 1;
      if (upStreak >= upWindowsNeeded && nowMs - lastChangeAt >= dwellUpMs) {
        setLevel(level - 1, 'sustained-headroom');
      }
    } else {
      upStreak = 0;
    }
  }

  return {
    // attach(renderer, hooks): hooks may carry onLevelChange(level, cfg),
    // onStep(level, cfg, reason), onParticleBudget(count, cfg),
    // onPostEnabled(enabled, cfg).
    attach(r, h = {}) {
      renderer = r || null;
      hooks = h || {};
      if (renderer && typeof renderer.getPixelRatio === 'function' && !options.basePixelRatio) {
        basePixelRatio = renderer.getPixelRatio() || 1;
      }
      apply();
      return this;
    },
    detach() {
      renderer = null;
      hooks = {};
    },
    // Call once per rendered frame with the frame delta in ms.
    tick(dtMs) {
      if (!(dtMs > 0)) return;
      nowMs += dtMs;
      winFrames += 1;
      winElapsed += dtMs;
      if (winElapsed >= windowMs) {
        const fps = winFrames / (winElapsed / 1000);
        winFrames = 0;
        winElapsed = 0;
        evaluateWindow(fps);
      }
    },
    // The adopter's particle ceiling (its full-quality count). The governor
    // hands back ceiling × current tier fraction through onParticleBudget.
    setParticleBudget(n) {
      particleBudget = Math.max(0, Math.round(n) || 0);
      if (typeof hooks.onParticleBudget === 'function') {
        hooks.onParticleBudget(Math.round(particleBudget * currentConfig().particleFraction), currentConfig());
      }
    },
    // External clamp: the governor will not run better than level n while
    // set (pass 0 to release). Used by the power guard's low-power mode.
    setLevelFloor(n) {
      levelFloor = Math.max(0, Math.min(MAX_LEVEL, n | 0));
      if (level < levelFloor) setLevel(levelFloor, 'level-floor');
    },
    get tier() {
      const cfg = currentConfig();
      return { level, name: cfg.name, ...cfg };
    },
    get state() {
      return {
        level,
        levelFloor,
        particleBudget,
        effectiveParticles: Math.round(particleBudget * currentConfig().particleFraction),
        lastWindowFps: fpsHistory.length ? fpsHistory[fpsHistory.length - 1].fps : null,
      };
    },
  };
}
