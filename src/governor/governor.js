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
// wired into this ladder — and that is no longer a promise in a comment:
// at attach() the governor CONSULTS the title's facts-floor manifest
// (platform/facts-floor.js, hole G-6) through options.factsFloorCheck
// and refuses to run if any ladder aspect would shed a protected
// channel. The CI gate re-checks the same wiring on every build.
//
// MORE HOLES ANSWERED HERE:
//   G-5 — quality changes land only at safe points: while the effects
//     lock is held (the title holds it across its climax window), step
//     decisions are computed but APPLICATION is deferred to unlock.
//   G-9 — the settled tier persists (options.persistKey + duck-typed
//     storage): a repeat session starts one tier BELOW the persisted
//     stable tier and earns its way up, instead of re-paying the full
//     step-down journey on the user's time.
//   G-10 — one governor per session: modes bias targets via
//     setTargetFps() / setLevelFloor(); they never reset the estimator.
//   P-4 — the post-off level carries emissiveLift: when bloom goes
//     off, the scene raises its emissive floor by that factor, so
//     fact-legibility survives the lever (legibility invariance, not
//     pixel invariance).
//
// Product-agnostic: no imports, no title vocabulary. The renderer is
// duck-typed (setPixelRatio / getPixelRatio); everything else reaches the
// scene through hooks the adopter supplies.
//
// Thresholds are ESTIMATES until the adopting title's on-device
// measurement pass runs (see PLATFORM.md honesty clause).

// The ladder, best → most degraded. Order is the contract: scale steps
// (1.0 → 0.85 → 0.7 → 0.6), then particle tiers, then post off.
// emissiveLift compensates bloom-off (P-4): 1.0 everywhere bloom lives.
export const QUALITY_LEVELS = [
  { name: 'full',         renderScale: 1.0,  particleFraction: 1.0,  post: true,  emissiveLift: 1.0 },
  { name: 'scale-85',     renderScale: 0.85, particleFraction: 1.0,  post: true,  emissiveLift: 1.0 },
  { name: 'scale-70',     renderScale: 0.7,  particleFraction: 1.0,  post: true,  emissiveLift: 1.0 },
  { name: 'scale-60',     renderScale: 0.6,  particleFraction: 1.0,  post: true,  emissiveLift: 1.0 },
  { name: 'particles-60', renderScale: 0.6,  particleFraction: 0.6,  post: true,  emissiveLift: 1.0 },
  { name: 'particles-35', renderScale: 0.6,  particleFraction: 0.35, post: true,  emissiveLift: 1.0 },
  { name: 'particles-15', renderScale: 0.6,  particleFraction: 0.15, post: true,  emissiveLift: 1.0 },
  { name: 'post-off',     renderScale: 0.6,  particleFraction: 0.15, post: false, emissiveLift: 1.3 },
];

const MAX_LEVEL = QUALITY_LEVELS.length - 1;

export function createGovernor(options = {}) {
  let targetFps = options.targetFps ?? 60;
  const windowMs = options.windowMs ?? 2000;
  let downFps = options.downFps ?? targetFps * 0.92;   // below → step down
  let upFps = options.upFps ?? targetFps * 0.995;      // above → build up-streak
  const upWindowsNeeded = options.upWindows ?? 4;        // ~8 s of headroom
  const dwellDownMs = options.dwellDownMs ?? 3000;       // min time between steps
  const dwellUpMs = options.dwellUpMs ?? 6000;           // up-steps are lazier
  // Thermal proxy: FPS history across the last N windows at constant level.
  const trendWindows = options.trendWindows ?? 3;
  const trendDropFps = options.trendDropFps ?? 4;        // cumulative decline

  // G-9 persistence: a duck-typed storage ({ getItem, setItem }) plus a
  // per-device-profile key. Default: localStorage where it exists.
  const persistKey = options.persistKey ?? null;
  const storage = options.storage ??
    (typeof localStorage !== 'undefined' ? localStorage : null);
  let persisted = null;
  if (persistKey && storage) {
    try {
      const raw = storage.getItem(persistKey);
      if (raw) persisted = JSON.parse(raw);
    } catch { persisted = null; }
  }

  let renderer = null;
  let basePixelRatio = options.basePixelRatio ?? 1;
  let hooks = {};
  // Cold start begins one tier BELOW the persisted stable tier (a hint,
  // never a lock — the ladder earns its way back up on evidence).
  const persistedStart = persisted && Number.isInteger(persisted.level)
    ? Math.min(persisted.level + 1, MAX_LEVEL)
    : 0;
  let level = Math.min(options.startLevel ?? persistedStart, MAX_LEVEL);
  let levelFloor = 0; // external clamp (e.g. power guard): never better than this
  let particleBudget = options.particleBudget ?? 0; // ceiling set by the adopter
  let effectsLocked = false; // G-5: application of steps deferred while held
  let pendingLevel = null;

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

  function persistTier() {
    if (!persistKey || !storage) return;
    try {
      storage.setItem(persistKey, JSON.stringify({ level, v: 1 }));
    } catch { /* storage is a hint, never a dependency */ }
  }

  function setLevel(next, reason) {
    const clamped = Math.max(levelFloor, Math.min(MAX_LEVEL, next));
    if (clamped === level) return false;
    // G-5: while the effects lock is held (the title's climax window),
    // the decision stands but its application waits for the safe point.
    if (effectsLocked) {
      pendingLevel = clamped;
      return false;
    }
    level = clamped;
    lastChangeAt = nowMs;
    upStreak = 0;
    fpsHistory = [];
    persistTier();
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
    //
    // G-6: if options.factsFloorCheck was supplied (the adopter wires
    // platform/facts-floor's consultGovernor), it runs HERE, once, and
    // a violating ladder is a hard refusal — the governor will not run
    // against a floor its levers can breach.
    attach(r, h = {}) {
      if (typeof options.factsFloorCheck === 'function') {
        const verdict = options.factsFloorCheck();
        if (!verdict || verdict.ok !== true) {
          const detail = verdict?.violations?.join('; ') || 'no verdict returned';
          throw new Error('governor: facts-floor check failed at attach — ' + detail);
        }
      }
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
    // G-5: hold/release the effects lock. While held, step decisions
    // accumulate as a pending level; on release the latest pending
    // level applies at once — the safe point the title chose.
    setEffectsLocked(locked) {
      effectsLocked = !!locked;
      if (!effectsLocked && pendingLevel != null) {
        const target = pendingLevel;
        pendingLevel = null;
        // Apply directly: setLevel would re-check the (now open) lock.
        if (target !== level) {
          level = target;
          lastChangeAt = nowMs;
          upStreak = 0;
          fpsHistory = [];
          persistTier();
          if (typeof hooks.onStep === 'function') hooks.onStep(level, currentConfig(), 'effects-unlock');
          apply();
        }
      }
    },
    // G-10: mode bias. A mode switch retargets the governor (e.g. an
    // ambient mode content at 30 fps); it must never reset the
    // estimator, dwell timers, or history — so this is all it may do.
    setTargetFps(fps) {
      if (!(fps > 0)) return;
      targetFps = fps;
      if (options.downFps === undefined) downFps = targetFps * 0.92;
      if (options.upFps === undefined) upFps = targetFps * 0.995;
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
        effectsLocked,
        pendingLevel,
        targetFps,
      };
    },
  };
}
