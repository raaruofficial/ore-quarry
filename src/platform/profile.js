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

const TIER_DEFAULTS = {
  // Pixel-ratio caps: rendering at full native density is the fastest way
  // to spend the GPU and memory budget on pixels nobody can see.
  seeker:  { pixelRatioCap: 1.5,  targetFps: 60, particleScale: 1.0,  sceneMemoryMB: 400 },
  desktop: { pixelRatioCap: 2.0,  targetFps: 60, particleScale: 2.5,  sceneMemoryMB: 800 },
  low:     { pixelRatioCap: 1.25, targetFps: 30, particleScale: 0.4,  sceneMemoryMB: 200 },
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

// detectProfile(env?): env may inject { userAgent, navigator,
// hardwareConcurrency, deviceMemory, webgl2, document } for testing;
// in the browser it reads the real navigator.
export function detectProfile(env = {}) {
  const nav = env.navigator ?? (typeof navigator !== 'undefined' ? navigator : {});
  const ua = String(env.userAgent ?? nav.userAgent ?? '');
  const cores = env.hardwareConcurrency ?? nav.hardwareConcurrency ?? 4;
  const memoryGB = env.deviceMemory ?? nav.deviceMemory ?? null;

  const isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
  const isSolanaHandset = /Seeker|Saga|Solana/i.test(ua);
  let tier;
  if (!isMobile) tier = 'desktop';
  else if (isSolanaHandset) tier = 'seeker';
  else if (cores <= 4 || (memoryGB != null && memoryGB <= 4)) tier = 'low';
  else tier = 'seeker'; // a capable handset is treated as seeker-class

  return {
    tier,
    userAgent: ua,
    hardwareConcurrency: cores,
    deviceMemoryGB: memoryGB,
    webgl2: hasWebGL2(env),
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

// Free every GPU resource under a scene-graph root (duck-typed traversal:
// geometry.dispose, material.dispose, and any texture found on a material).
export function disposeObject(root) {
  if (!root || typeof root.traverse !== 'function') return;
  root.traverse((node) => {
    if (node.geometry && typeof node.geometry.dispose === 'function') node.geometry.dispose();
    const materials = Array.isArray(node.material) ? node.material : node.material ? [node.material] : [];
    for (const material of materials) {
      for (const key of Object.keys(material)) {
        const value = material[key];
        if (value && value.isTexture && typeof value.dispose === 'function') value.dispose();
      }
      if (typeof material.dispose === 'function') material.dispose();
    }
  });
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
    },
    get size() {
      return items.size;
    },
  };
}
