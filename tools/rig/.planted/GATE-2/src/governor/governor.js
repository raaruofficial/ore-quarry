// governor.js — Seeker Platform Framework
//
// LIMIT ANSWERED: thermals + GPU headroom. A WebView scene that flies for
// 30 seconds and throttles into sludge by minute three is a failed scene.
// The design target is the 10-minute sustained state on a warm phone, so
// quality is a feedback system, not a setting.
//
// An FPS-feedback loop walks a single quality ladder in a fixed order —
// render scale first, then particle counts, then post/bloom off — and
// steps back up only after sustained headroom, with hysteresis so the
// ladder never oscillates. A sustained FPS decline at constant quality
// is treated as a thermal proxy and triggers a preemptive step-down
// BEFORE the floor is hit.
//
// FLOORS PROTECT THE FACTS: the ladder degrades spectacle only. Whatever
// the adopting title treats as content (its data made visible) is never
// wired into this ladder — and that is no longer a promise in a comment:
// at attach() the governor CONSULTS the title's facts-floor manifest
// (platform/facts-floor.js, hole G-6) through options.factsFloorCheck
// and refuses to run if any ladder aspect would shed a protected
// channel. The CI gate re-checks the same wiring on every build.
//
// HOLES ANSWERED HERE:
//   G-1 — the estimator steps on PERCENTILES, never averages: p95 frame
//     time is the step-down signal, p50 the step-up signal, and any
//     single frame over hitchMs (default 100 ms) is logged as a hitch
//     event with a cause tag (hooks.onHitch). Averages survive only as
//     a display value for other modules (state.lastWindowFps is the
//     p50-derived fps); no decision reads them.
//   G-2 — oscillation and self-grading, closed three ways: asymmetric
//     thresholds + dwell (down eager, up reluctant); STEP-COST
//     ACCOUNTING — frames starting within stepCostMs (default 250 ms)
//     after an applied step are excluded from the estimator, so the
//     governor never grades the reallocation hitch its own step caused;
//     and a PER-SESSION STEP BUDGET (default 24 applied steps) beyond
//     which the governor latches at the current tier and stops hunting.
//   G-3 (governor half) — warmup grace: no step decisions while in
//     warmup (warmupMs and/or the first warmupWindows windows), and
//     frames the adopter tags as compile/parse (tick(dt, { tag })) are
//     excluded from the estimator entirely — cold-start jank is never
//     read as thermal decline. The scene owns up-front shader compile.
//   G-4 — step-up is conservative in the direction of heat: it needs
//     SUSTAINED headroom (upHeadroomMs of consecutive above-threshold
//     windows), it is VETOED while a thermal signal reads warm (an
//     injected thermalProbe, or a thermal-decline step-down inside
//     thermalVetoMs), and step-ups that REVERSE within
//     reversalWindowMs are counted — after maxStepUpReversals (default
//     3) reversals, step-up is LATCHED OFF for the session.
//   G-5 — quality changes land only at safe points: while the effects
//     lock is held (the title holds it across its climax window), step
//     decisions are computed but APPLICATION is deferred to unlock.
//   G-8 — attribution before action: the governor also consumes a JS
//     long-task feed (noteLongTask). A window whose p95 breach is
//     explained by long-task time is attributed CPU-bound: quality does
//     NOT shed (that cannot fix a CPU stall) and hooks.onCpuBound fires
//     so the adopter sheds CPU work instead. Frame pacing is
//     vsync-aware: the frame budget is expressed in vsync intervals
//     (options.refreshHz; state.frameBudgetVsyncs), not raw ms.
//   G-9 — the settled tier persists (options.persistKey + duck-typed
//     storage): a repeat session starts one tier BELOW the persisted
//     stable tier and earns its way up, instead of re-paying the full
//     step-down journey on the user's time. Step-up reversal count
//     persists with it (a hint, never a lock).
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

function percentile(sortedAsc, q) {
  if (sortedAsc.length === 0) return 0;
  const idx = Math.min(sortedAsc.length - 1, Math.max(0, Math.ceil(q * sortedAsc.length) - 1));
  return sortedAsc[idx];
}

export function createGovernor(options = {}) {
  let targetFps = options.targetFps ?? 60;
  const windowMs = options.windowMs ?? 2000;
  let downFps = options.downFps ?? targetFps * 0.92;   // p95 above 1000/downFps → step down
  let upFps = options.upFps ?? targetFps * 0.995;      // p50 above upFps → build headroom streak
  const dwellDownMs = options.dwellDownMs ?? 3000;       // min time between down-steps
  const dwellUpMs = options.dwellUpMs ?? 6000;           // up-steps are lazier
  // G-4: sustained headroom, in ms of consecutive above-threshold
  // windows. An explicit upWindows count converts at the window size.
  const upHeadroomMs = options.upHeadroomMs ??
    (options.upWindows !== undefined ? options.upWindows * windowMs : 16000);
  const minUpWindows = options.upWindows ?? 2;
  // Thermal proxy: FPS history across the last N windows at constant level.
  const trendWindows = options.trendWindows ?? 3;
  const trendDropFps = options.trendDropFps ?? 4;        // cumulative decline
  // G-2: step-cost accounting + per-session step budget.
  const stepCostMs = options.stepCostMs ?? 250;
  const stepBudget = options.stepBudget ?? 24;
  // G-3: warmup grace. Warmup ends when BOTH the time and the window
  // count are satisfied (either alone may be 0 = not required).
  const warmupMs = options.warmupMs ?? 0;
  const warmupWindows = options.warmupWindows ?? 2;
  // G-1: frames longer than this are hitch events, logged with a tag.
  const hitchMs = options.hitchMs ?? 100;
  // G-4: step-up reversal latch + thermal veto.
  const reversalWindowMs = options.reversalWindowMs ?? 60000;
  const maxStepUpReversals = options.maxStepUpReversals ?? 3;
  const thermalVetoMs = options.thermalVetoMs ?? 45000;
  const thermalProbe = typeof options.thermalProbe === 'function' ? options.thermalProbe : null;
  // G-8: long-task attribution.
  const longTaskThresholdMs = options.longTaskThresholdMs ?? 50;
  const cpuShare = options.cpuShare ?? 0.5; // long-task share of excess that attributes CPU
  // G-8: vsync-aware pacing. refreshHz defaults to the frame target.
  let refreshHz = options.refreshHz ?? null;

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
  // Current window accumulators (counted frames only — G-2/G-3).
  let winSamples = [];        // frame times (ms) in this window
  let winElapsed = 0;         // counted elapsed ms in this window
  let winLongTaskMs = 0;      // JS long-task time attributed to this window
  let winLongTaskCount = 0;
  let windowsClosed = 0;
  let upStreakMs = 0;
  let upStreakWindows = 0;
  let fpsHistory = [];        // [{ fps, p95Ms, level, attribution }] per closed window
  // G-2: frames starting before this stamp are the governor's own step
  // cost and never enter the estimator.
  let exclusionUntilMs = -Infinity;
  let stepCount = 0;          // governor-initiated applied steps this session
  let budgetLatched = false;
  // G-4 state.
  let stepUpReversals = persisted && Number.isInteger(persisted.reversals) ? persisted.reversals : 0;
  let stepUpLatched = false;
  let lastStepUpAt = null;
  let lastThermalStepAt = null;
  // G-1 hitch log.
  let hitchCount = 0;
  const hitches = [];
  let lastLongTaskAt = -Infinity;
  // G-8: most recent window attribution ('gpu' | 'cpu' | null).
  let lastAttribution = null;
  let lastP95Ms = null;

  function currentConfig() {
    return QUALITY_LEVELS[level];
  }

  function vsyncMs() {
    return 1000 / (refreshHz ?? targetFps);
  }

  function frameBudgetVsyncs() {
    return Math.max(1, Math.round((1000 / targetFps) / vsyncMs()));
  }

  function inWarmup() {
    return nowMs < warmupMs || windowsClosed < warmupWindows;
  }

  function thermalWarm() {
    if (thermalProbe && thermalProbe()) return true;
    if (lastThermalStepAt != null && nowMs - lastThermalStepAt < thermalVetoMs) return true;
    return false;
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
      storage.setItem(persistKey, JSON.stringify({ level, reversals: stepUpReversals, v: 1 }));
    } catch { /* storage is a hint, never a dependency */ }
  }

  // The one path that changes the level. counted = governor-initiated
  // (subject to the G-2 step budget); floor clamps pass counted:false.
  function applyLevel(clamped, reason, counted) {
    level = clamped;
    lastChangeAt = nowMs;
    upStreakMs = 0;
    upStreakWindows = 0;
    fpsHistory = [];
    exclusionUntilMs = nowMs + stepCostMs; // G-2: never grade our own step
    if (counted) {
      stepCount += 1;
      if (stepCount >= stepBudget) budgetLatched = true;
    }
    if (reason === 'thermal-decline') lastThermalStepAt = nowMs;
    if (reason === 'sustained-headroom') lastStepUpAt = nowMs;
    if ((reason === 'fps-below-target' || reason === 'thermal-decline') && lastStepUpAt != null) {
      // G-4: a down-step soon after an up-step is a REVERSAL.
      if (nowMs - lastStepUpAt <= reversalWindowMs) {
        stepUpReversals += 1;
        if (stepUpReversals >= maxStepUpReversals) stepUpLatched = true;
      }
      lastStepUpAt = null;
    }
    persistTier();
    if (typeof hooks.onStep === 'function') hooks.onStep(level, currentConfig(), reason);
    apply();
    return true;
  }

  function setLevel(next, reason, counted = true) {
    const clamped = Math.max(levelFloor, Math.min(MAX_LEVEL, next));
    if (clamped === level) return false;
    // G-2: the session step budget latches governor-initiated hunting.
    if (counted && budgetLatched) return false;
    // G-5: while the effects lock is held (the title's climax window),
    // the decision stands but its application waits for the safe point.
    if (effectsLocked) {
      pendingLevel = clamped;
      return false;
    }
    return applyLevel(clamped, reason, counted);
  }

  function evaluateWindow(stats) {
    const { p50Ms, p95Ms, excessMs, longTaskMs, longTaskCount } = stats;
    const fpsP50 = p50Ms > 0 ? 1000 / p50Ms : Infinity;
    fpsHistory.push({ fps: fpsP50, p95Ms, level, attribution: lastAttribution });
    if (fpsHistory.length > trendWindows + 2) fpsHistory.shift();

    if (inWarmup()) {
      // G-3: warmup windows are recorded (history stays honest) but no
      // step decision of any kind is taken from them.
      upStreakMs = 0;
      upStreakWindows = 0;
      return;
    }

    // A step-up that survived its reversal window is no longer pending.
    if (lastStepUpAt != null && nowMs - lastStepUpAt > reversalWindowMs) lastStepUpAt = null;

    const downFrameMs = 1000 / downFps;

    // G-8 attribution FIRST: a p95 breach explained by JS long tasks is
    // a CPU stall. Shedding GPU quality cannot fix it — report it and
    // hold the ladder.
    if (p95Ms > downFrameMs) {
      const cpuExplained = longTaskMs >= longTaskThresholdMs &&
        longTaskMs >= cpuShare * Math.max(0, excessMs);
      lastAttribution = cpuExplained ? 'cpu' : 'gpu';
      if (cpuExplained) {
        upStreakMs = 0;
        upStreakWindows = 0;
        if (typeof hooks.onCpuBound === 'function') {
          hooks.onCpuBound({ p95Ms, longTaskMs, longTaskCount, excessMs });
        }
        return;
      }
    } else {
      lastAttribution = null;
    }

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

    if (p95Ms > downFrameMs) {
      upStreakMs = 0;
      upStreakWindows = 0;
      if (nowMs - lastChangeAt >= dwellDownMs) setLevel(level + 1, 'fps-below-target');
    } else if (fpsP50 >= upFps) {
      // G-4: headroom must be SUSTAINED (time + windows), un-vetoed by
      // any thermal signal, and not latched off by past reversals.
      upStreakMs += stats.windowElapsedMs;
      upStreakWindows += 1;
      if (upStreakMs >= upHeadroomMs && upStreakWindows >= minUpWindows &&
          nowMs - lastChangeAt >= dwellUpMs && !stepUpLatched && !thermalWarm()) {
        setLevel(level - 1, 'sustained-headroom');
      }
    } else {
      upStreakMs = 0;
      upStreakWindows = 0;
    }
  }

  return {
    // attach(renderer, hooks): hooks may carry onLevelChange(level, cfg),
    // onStep(level, cfg, reason), onParticleBudget(count, cfg),
    // onPostEnabled(enabled, cfg), onHitch(event), onCpuBound(stats).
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
    // opts.tag ('compile' | 'parse' | any string) marks frames that are
    // not steady-state rendering (G-3): they are hitch-logged if long
    // but never enter the estimator.
    tick(dtMs, opts = {}) {
      if (!(dtMs > 0)) return;
      const frameStart = nowMs;
      nowMs += dtMs;

      // G-1: every over-long frame is a hitch event with a cause tag,
      // whoever caused it — including tagged and excluded frames.
      if (dtMs > hitchMs) {
        const tag = opts.tag ??
          (frameStart - lastLongTaskAt <= dtMs + longTaskThresholdMs ? 'long-task' : 'frame');
        const event = { atMs: nowMs, dtMs, tag };
        hitchCount += 1;
        hitches.push(event);
        if (hitches.length > 32) hitches.shift();
        if (typeof hooks.onHitch === 'function') hooks.onHitch(event);
      }

      const tagged = typeof opts.tag === 'string' || opts.exclude === true;
      const excluded = frameStart < exclusionUntilMs; // G-2 step cost
      if (tagged || excluded) return;

      winSamples.push(dtMs);
      winElapsed += dtMs;
      if (winElapsed >= windowMs) {
        const sorted = [...winSamples].sort((a, b) => a - b);
        const p50Ms = percentile(sorted, 0.5);
        const p95Ms = percentile(sorted, 0.95);
        const budgetMs = 1000 / targetFps;
        let excessMs = 0;
        for (const dt of winSamples) excessMs += Math.max(0, dt - budgetMs);
        lastP95Ms = p95Ms;
        const stats = {
          p50Ms, p95Ms, excessMs,
          longTaskMs: winLongTaskMs, longTaskCount: winLongTaskCount,
          windowElapsedMs: winElapsed,
        };
        winSamples = [];
        winElapsed = 0;
        winLongTaskMs = 0;
        winLongTaskCount = 0;
        evaluateWindow(stats);
        windowsClosed += 1;
      }
    },
    // G-8: the adopter's JS long-task feed (PerformanceObserver
    // 'longtask', a manual span timer, a parse marker). Duration in ms;
    // attributed to the window currently accumulating.
    noteLongTask(durationMs) {
      if (!(durationMs > 0)) return;
      winLongTaskMs += durationMs;
      winLongTaskCount += 1;
      lastLongTaskAt = nowMs;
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
    // A floor clamp is an external safety instruction, not governor
    // hunting: it bypasses the step budget (but not the effects lock).
    setLevelFloor(n) {
      levelFloor = Math.max(0, Math.min(MAX_LEVEL, n | 0));
      if (level < levelFloor) setLevel(levelFloor, 'level-floor', false);
    },
    // G-5: hold/release the effects lock. While held, step decisions
    // accumulate as a pending level; on release the latest pending
    // level applies at once — the safe point the title chose.
    setEffectsLocked(locked) {
      effectsLocked = !!locked;
      if (!effectsLocked && pendingLevel != null) {
        const target = pendingLevel;
        pendingLevel = null;
        if (target !== level && !budgetLatched) {
          applyLevel(target, 'effects-unlock', true);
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
    // G-8: declare the panel's refresh rate so pacing is expressed in
    // vsync intervals (e.g. 120 for the Seeker's 120 Hz grid).
    setRefreshHz(hz) {
      if (hz > 0) refreshHz = hz;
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
        // p50-derived fps of the last closed window (display + proxy
        // signal use). No governor decision reads an average (G-1).
        lastWindowFps: fpsHistory.length ? fpsHistory[fpsHistory.length - 1].fps : null,
        lastWindowP95Ms: lastP95Ms,
        lastAttribution,
        effectsLocked,
        pendingLevel,
        targetFps,
        vsyncMs: vsyncMs(),
        frameBudgetVsyncs: frameBudgetVsyncs(),
        warmup: inWarmup(),
        stepCount,
        stepBudget,
        stepBudgetExhausted: budgetLatched,
        stepUpLatched,
        stepUpReversals,
        thermalWarm: thermalWarm(),
        hitchCount,
        hitches: hitches.slice(-8),
      };
    },
  };
}
