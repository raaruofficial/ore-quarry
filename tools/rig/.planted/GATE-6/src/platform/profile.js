// profile.js — Seeker Platform Framework
//
// LIMIT ANSWERED: the WebView memory fence. A WebView lives under a
// tighter memory allowance than a native app, inside RAM shared with the
// OS and the host app; blow the fence and the platform kills the WebView,
// not the scene. So the scene's appetite is set by the device profile, not
// by hope — and what gets allocated gets disposed, on schedule.
//
//   - detectProfile(): user-agent / feature detection into tiers
//     (seeker / desktop / low) with a per-tier pixel-ratio cap and budget
//     hints.
//   - HARD RULE, encoded: no external textures. All imagery is procedural
//     or emissive, generated on-device. assertLocalSource() enforces it at
//     any asset boundary; the CI budget gate greps for violations.
//   - Disposal discipline: disposeObject() walks a scene subtree freeing
//     geometry/material/texture GPU resources; createDisposalBag() tracks
//     per-cycle allocations so a state reset frees the whole cycle.
//
// Product-agnostic: three objects are duck-typed (traverse/dispose), never
// imported. Thresholds are ESTIMATES until the adopting title's on-device
// measurement pass runs (see PLATFORM.md honesty clause).

export const EXTERNAL_TEXTURES_ALLOWED = false;

// Budgets are DATA keyed by capability class (hole D-6): the Seeker is
// the reference row, not a law of physics. A future device class adds a
// row; no title hard-codes these numbers, and every row inherits the
// honesty clause — estimates until the measurement plan runs per class.
const TIER_DEFAULTS = {
  // Pixel-ratio caps: rendering at full native density is the fastest way
  // to spend the GPU and memory budget on pixels nobody can see.
  seeker:  { pixelRatioCap: 1.5,  targetFps: 60, particleScale: 1.0,  sceneMemoryMB: 400, inputClass: 'pointer' },
  desktop: { pixelRatioCap: 2.0,  targetFps: 60, particleScale: 2.5,  sceneMemoryMB: 800, inputClass: 'pointer' },
  low:     { pixelRatioCap: 1.25, targetFps: 30, particleScale: 0.4,  sceneMemoryMB: 200, inputClass: 'pointer' },
  // X-8: a TV is not a big phone — older WebView vintage, no pointer,
  // always-on duty cycle. Its own class, adopted or not per title.
  tv:      { pixelRatioCap: 1.0,  targetFps: 30, particleScale: 0.8,  sceneMemoryMB: 300, inputClass: 'remote' },
};

function hasWebGL2(env) {
  if (typeof env.webgl2 === 'boolean') return env.webgl2;
  try {
    const doc = env.document ?? (typeof document !== 'undefined' ? document : null);
    if (!doc || typeof doc.createElement !== 'function') return false;
    const canvas = doc.createElement('canvas');
    return !!(canvas.getContext && canvas.getContext('webgl2'));
  } catch {
    return false;
  }
}

// HOLE D-4: the GPGPU particle architecture rests on rendering to
// float/half-float framebuffers in WebGL2. Where EXT_color_buffer_float
// (or its half-float sibling) is absent the GPU path is DEAD, and where
// full float is emulated it is slow — so support is probed, never
// assumed, and the profile names the fallback path: a CPU point-sprite
// system at a much lower count behind the same impulse API, so the
// scene's behaviour survives the loss of the GPU path.
function hasFloatFramebuffer(env) {
  if (typeof env.floatFramebuffer === 'boolean') return env.floatFramebuffer;
  try {
    const doc = env.document ?? (typeof document !== 'undefined' ? document : null);
    if (!doc || typeof doc.createElement !== 'function') return false;
    const canvas = doc.createElement('canvas');
    const gl = canvas.getContext && canvas.getContext('webgl2');
    if (!gl || typeof gl.getExtension !== 'function') return false;
    return !!(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'));
  } catch {
    return false;
  }
}

// detectProfile(env?, opts?): env may inject { userAgent, navigator,
// hardwareConcurrency, deviceMemory, webgl2, floatFramebuffer, document }
// for testing; in the browser it reads the real navigator.
// NOTE (hole D-1): the UA tier is a PRIOR, never a verdict — capability
// probes (webgl2, float framebuffer, and the runtime load probe below)
// refine it. The tier table is versioned framework data.
//
// HOLE ANSWERED: D-2 — the runtime load probe. A UA string cannot
// feel a hot SoC, a tired battery saver, or a bottom-bin part wearing
// a flagship's name, so detectProfile accepts opts.probe: a bounded
// boot-time micro-benchmark (runLoadProbe) measures real typed-array
// throughput once, and the measured verdict may only DOWNGRADE the
// prior — a fast probe never talks a weak prior up. With opts.probe
// the result is { prior, probe, final } so the basis of the shipped
// tier is never hidden; without it, the plain prior profile returns
// (the shape every existing caller uses).
export function detectProfile(env = {}, opts = {}) {
  const prior = profileFromEnv(env);
  if (!opts.probe) return prior;
  const probeOpts = typeof opts.probe === 'object' && opts.probe !== null ? opts.probe : {};
  const probe = runLoadProbe(env, probeOpts);
  const downTier = TIER_DOWNGRADE[prior.tier] ?? prior.tier;
  const final = probe.verdict === 'slow' && downTier !== prior.tier
    ? { ...prior, ...TIER_DEFAULTS[downTier], tier: downTier, probeDowngradedFrom: prior.tier }
    : prior;
  return { prior, probe, final };
}

// One rung down the capability ladder. `low` is the floor; a TV that
// measures slow lands on the low budgets rather than its own row —
// the budgets are the conservative part of the tv row, and a slow TV
// needs conservative budgets more than it needs its own.
const TIER_DOWNGRADE = { desktop: 'seeker', seeker: 'low', low: 'low', tv: 'low' };

const LOAD_PROBE_DEFAULTS = {
  budgetMs: 50,
  // ESTIMATE (honesty clause): healthy handsets clear ~1e6 simple
  // typed-array ops/ms in a JIT loop; a throttled or bottom-tier part
  // falls well under 2.5e5. The measurement plan revises this number
  // per device class; it is a starting value, not a fact.
  slowBelowOpsPerMs: 250000,
};

let cachedLoadProbe = null;

// Forget the memoized probe (tests, and a title that re-probes after
// a deliberate thermal event). The probe otherwise runs ONCE.
export function resetLoadProbe() {
  cachedLoadProbe = null;
}

// runLoadProbe(env?, opts?) → { score, budgetMs, slowBelowOpsPerMs,
// verdict: 'ok' | 'slow', measured: true }. The default measurement
// is a typed-array accumulate loop in chunks, clock-checked between
// chunks and hard-stopped at budgetMs of measured time (plus at most
// one chunk of overshoot). Tests and titles may inject the
// measurement itself (opts.measureLoad / env.measureLoad → ops/ms)
// and the clock (opts.now / env.now). Memoized: the benchmark runs
// once per boot unless resetLoadProbe() is called.
export function runLoadProbe(env = {}, opts = {}) {
  if (cachedLoadProbe && !opts.fresh) return cachedLoadProbe;
  const budgetMs = opts.budgetMs ?? LOAD_PROBE_DEFAULTS.budgetMs;
  const slowBelow = opts.slowBelowOpsPerMs ?? LOAD_PROBE_DEFAULTS.slowBelowOpsPerMs;
  const now = typeof opts.now === 'function' ? opts.now
    : typeof env.now === 'function' ? env.now
      : () => (typeof performance !== 'undefined' && typeof performance.now === 'function'
        ? performance.now()
        : Date.now());
  const measure = typeof opts.measureLoad === 'function' ? opts.measureLoad
    : typeof env.measureLoad === 'function' ? env.measureLoad : null;
  let score;
  if (measure) {
    score = measure();
  } else {
    const buf = new Float64Array(8192);
    for (let i = 0; i < buf.length; i++) buf[i] = i * 0.5 + 1;
    let ops = 0;
    let sink = 0;
    const start = now();
    let elapsed = 0;
    const CHUNK = 4096;
    let guard = 0;
    while (elapsed < budgetMs && guard < 2000) {
      for (let r = 0; r < CHUNK; r++) {
        sink += buf[r] * 1.0000001 + r;
      }
      ops += CHUNK;
      guard += 1;
      elapsed = now() - start;
      if (!Number.isFinite(sink)) sink = 0; // keep the loop un-elidable and the sum finite
    }
    score = ops / Math.max(elapsed, 0.01);
    if (!Number.isFinite(score) || score < 0) score = 0;
  }
  const result = {
    score,
    budgetMs,
    slowBelowOpsPerMs: slowBelow,
    verdict: score < slowBelow ? 'slow' : 'ok',
    measured: true,
  };
  cachedLoadProbe = result;
  return result;
}

function profileFromEnv(env = {}) {
  const nav = env.navigator ?? (typeof navigator !== 'undefined' ? navigator : {});
  const ua = String(env.userAgent ?? nav.userAgent ?? '');
  const cores = env.hardwareConcurrency ?? nav.hardwareConcurrency ?? 4;
  const memoryGB = env.deviceMemory ?? nav.deviceMemory ?? null;

  const isTV = /SmartTV|FireTV|AFT|HbbTV|BRAVIA|Web0S|Tizen/i.test(ua);
  const isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
  const isSolanaHandset = /Seeker|Saga|Solana/i.test(ua);
  let tier;
  if (isTV) tier = 'tv';
  else if (!isMobile) tier = 'desktop';
  else if (isSolanaHandset) tier = 'seeker';
  else if (cores <= 4 || (memoryGB != null && memoryGB <= 4)) tier = 'low';
  else tier = 'seeker'; // a capable handset is treated as seeker-class

  const webgl2 = hasWebGL2(env);
  const floatFramebuffer = webgl2 ? hasFloatFramebuffer(env) : false;

  return {
    tier,
    userAgent: ua,
    hardwareConcurrency: cores,
    deviceMemoryGB: memoryGB,
    webgl2,
    floatFramebuffer,
    // The particle architecture this device can actually run (D-4).
    particlePath: floatFramebuffer ? 'gpu-fbo' : 'cpu-sprites',
    externalTextures: EXTERNAL_TEXTURES_ALLOWED,
    ...TIER_DEFAULTS[tier],
  };
}

// The hard rule, enforced: scene imagery is procedural/emissive and
// generated on-device. Any remote asset source is a build-time smell and
// a runtime fence risk — refuse it loudly.
export function assertLocalSource(source) {
  const s = String(source ?? '');
  if (/^https?:\/\//i.test(s) || s.startsWith('//')) {
    throw new Error(
      'platform/profile: external asset source refused (no external textures — procedural/emissive only): ' + s,
    );
  }
  return source;
}

// Disposal-cycle marks (D-3 residual, closed in the stage-2 closure
// pass): every resource disposeObject frees is marked with the
// current disposal cycle in a WeakMap, and disposeObject never
// disposes a marked resource again in the same cycle — a geometry,
// material, or texture shared across N nodes is freed EXACTLY ONCE,
// however many nodes reference it and however many teardown passes
// run. The cycle advances at the framework's own cycle boundaries
// (asset-registry disposeCycle(), disposal-bag disposeAll()) or when
// a title calls advanceDisposalCycle() at a teardown boundary of its
// own. Marks are weak: the bookkeeping never retains a resource.
const disposalMarks = new WeakMap();
let disposalCycle = 0;

export function advanceDisposalCycle() {
  disposalCycle += 1;
  return disposalCycle;
}

// Free every GPU resource under a scene-graph root (duck-typed traversal:
// geometry.dispose, material.dispose, and any texture found on a material).
// Ownership-aware: shared resources are disposed once per cycle (above).
export function disposeObject(root) {
  if (!root || typeof root.traverse !== 'function') return;
  const freeOnce = (resource) => {
    if (!resource || typeof resource.dispose !== 'function') return;
    if (disposalMarks.get(resource) === disposalCycle) return;
    disposalMarks.set(resource, disposalCycle);
    resource.dispose();
  };
  root.traverse((node) => {
    freeOnce(node.geometry);
    const materials = Array.isArray(node.material) ? node.material : node.material ? [node.material] : [];
    for (const material of materials) {
      for (const key of Object.keys(material)) {
        const value = material[key];
        if (value && value.isTexture) freeOnce(value);
      }
      freeOnce(material);
    }
  });
}

// HOLE ANSWERED: D-3 — dispose-on-reset frees the shared furniture.
// Instanced meshes persist across cycles BY DESIGN; a reset routine
// that disposes "cycle assets" without an ownership model will
// eventually free a shared geometry/material/texture — black tiles or
// a re-upload hitch at the exact moment the scene should stream in
// fresh. The registry makes ownership explicit at allocation:
//
//   register(asset, 'shared')     — framework/scene lifetime; cycle
//                                   disposal never touches it, and an
//                                   explicit dispose() of it through
//                                   the registry is TRAPPED (throws):
//                                   freeing shared furniture is a
//                                   programming error, caught in dev.
//   register(asset, 'per-cycle')  — disposed by disposeCycle() at the
//                                   cycle boundary, and only those.
// Assets are duck-typed disposables ({ dispose() }) or functions.
export function createAssetRegistry() {
  const shared = new Set();
  const perCycle = new Set();

  function free(asset) {
    if (typeof asset === 'function') asset();
    else if (asset && typeof asset.dispose === 'function') asset.dispose();
  }

  return {
    register(asset, ownership = 'per-cycle') {
      if (!asset) return asset;
      if (ownership === 'shared') { shared.add(asset); perCycle.delete(asset); }
      else if (ownership === 'per-cycle') { perCycle.add(asset); shared.delete(asset); }
      else throw new Error(`platform/profile: unknown asset ownership "${ownership}" (shared | per-cycle)`);
      return asset;
    },
    // Dispose one asset through the registry. Shared assets refuse.
    dispose(asset) {
      if (shared.has(asset)) {
        throw new Error('platform/profile: refusing to dispose a SHARED asset through the registry — shared furniture lives for the scene lifetime (D-3)');
      }
      perCycle.delete(asset);
      free(asset);
    },
    // The cycle boundary: frees exactly the per-cycle set.
    disposeCycle() {
      for (const asset of perCycle) free(asset);
      perCycle.clear();
      advanceDisposalCycle();
    },
    get counts() {
      return { shared: shared.size, perCycle: perCycle.size };
    },
  };
}

// A bag of per-cycle allocations. Add disposables (or dispose functions)
// as they are created; disposeAll() at the cycle boundary (round reset,
// level change, scene swap) frees the whole cycle at once.
export function createDisposalBag() {
  const items = new Set();
  return {
    add(item) {
      if (item) items.add(item);
      return item;
    },
    track(item) {
      return this.add(item);
    },
    disposeAll() {
      for (const item of items) {
        if (typeof item === 'function') item();
        else if (item && typeof item.dispose === 'function') item.dispose();
      }
      items.clear();
      advanceDisposalCycle();
    },
    get size() {
      return items.size;
    },
  };
}
