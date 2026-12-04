// net-fence.js — Seeker Platform Framework
//
// HOLE ANSWERED: C-1, runtime layer — the CI gate's static scan
// cannot see a URL an attacker (or a careless dependency) builds at
// runtime: 'https:' + '//' + host assembles a remote load no grep
// will ever name. The gate is the build-time layer; this module is
// the runtime layer. Installed at boot, it wraps the network
// surfaces a WebView scene can reach — fetch, XMLHttpRequest,
// WebSocket, EventSource — and REFUSES any non-local URL at the
// moment of the attempt, logging every refusal. A refused load is a
// named error, never a silent no-op and never a network packet.
//
// WHAT "LOCAL" MEANS: relative URLs (the title's own bundle),
// data:/blob: URLs (generated on-device — the procedural rule's own
// products), and absolute URLs on the adopter's own origin. Anything
// else — another host, a protocol-relative URL to another host, an
// unexpected scheme — is remote and refused. When the origin is
// unknown, absolute URLs are refused: the fence errs toward silence.
//
// DYNAMIC IMPORT: the language-level import() cannot be wrapped.
// Adopters route every dynamic import through fence.import(spec) —
// or the standalone guardedImport() — which applies the same check
// before delegating to the real import. This is the documented
// loader hook: a dynamic import that does not pass through it is a
// code-review finding, and the static gate still scans for the
// literal half of the problem.
//
// Product-agnostic: the target object is duck-typed (any subset of
// fetch / XMLHttpRequest / WebSocket / EventSource); absent surfaces
// are skipped, never faked. No imports.

export class NetFenceRefusal extends Error {
  constructor(url, via) {
    super(`platform/net-fence: remote load refused (${via}): ${url}`);
    this.name = 'NetFenceRefusal';
    this.url = String(url);
    this.via = via;
  }
}

const LOCAL_SCHEMES = new Set(['data:', 'blob:', 'about:', 'filesystem:']);

// isLocalUrl(url, origin?) — origin, when given, is the adopter's own
// origin string ('https://title.example'). Relative URLs are local;
// scheme-ful URLs are local only when generated on-device (LOCAL_SCHEMES)
// or same-origin with `origin`.
export function isLocalUrl(url, origin) {
  const s = String(url ?? '').trim();
  if (s === '') return true; // an empty URL resolves against the document itself
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(s);
  if (!schemeMatch) {
    if (s.startsWith('//')) {
      // Protocol-relative: local only if the host is the origin's host.
      if (!origin) return false;
      try { return new URL(s, origin).host === new URL(origin).host; }
      catch { return false; }
    }
    return true; // relative — the bundle's own tree
  }
  const scheme = schemeMatch[1].toLowerCase() + ':';
  if (LOCAL_SCHEMES.has(scheme)) return true;
  if (scheme === 'http:' || scheme === 'https:' || scheme === 'ws:' || scheme === 'wss:') {
    if (!origin) return false;
    try {
      const target = new URL(s);
      const own = new URL(origin);
      const ownProtocol = own.protocol === 'https:' ? 'wss:' : own.protocol === 'http:' ? 'ws:' : own.protocol;
      const protocolOk = target.protocol === own.protocol
        || ((own.protocol === 'https:' || own.protocol === 'http:') && target.protocol === ownProtocol);
      return protocolOk && target.host === own.host;
    } catch {
      return false;
    }
  }
  return false; // any other scheme is not a local load
}

// createNetFence({ target, origin, onRefusal }) — target defaults to
// globalThis; origin defaults to target.location?.origin when present.
// Returns { install, uninstall, guardUrl, import, refusals, installed }.
export function createNetFence(options = {}) {
  const target = options.target ?? (typeof globalThis !== 'undefined' ? globalThis : {});
  const origin = options.origin
    ?? (target.location && typeof target.location.origin === 'string' ? target.location.origin : undefined);
  const onRefusal = typeof options.onRefusal === 'function' ? options.onRefusal : null;
  const refusals = [];
  let installed = false;
  const originals = {};

  function refuse(url, via) {
    const refusal = new NetFenceRefusal(url, via);
    const record = { url: String(url), via, error: refusal };
    refusals.push(record);
    if (onRefusal) {
      try { onRefusal(record); } catch { /* a logging hook must never break the fence */ }
    }
    return refusal;
  }

  // guardUrl(url, via) — returns the URL when local; throws
  // NetFenceRefusal (and logs it) when remote.
  function guardUrl(url, via = 'guard') {
    if (isLocalUrl(url, origin)) return url;
    throw refuse(url, via);
  }

  // The documented dynamic-import hook: adopters write
  //   const mod = await fence.import(spec);
  // for every dynamic import. Local specifiers delegate to the real
  // import; remote ones are refused before any resolution happens.
  async function fencedImport(specifier) {
    guardUrl(specifier, 'import');
    return import(specifier);
  }

  function install() {
    if (installed) return api;
    // fetch — refusal REJECTS (fetch's own failure shape), never throws sync.
    if (typeof target.fetch === 'function') {
      const origFetch = target.fetch;
      originals.fetch = origFetch;
      target.fetch = function fencedFetch(input, init) {
        const url = typeof input === 'string' ? input : input?.url ?? String(input);
        if (!isLocalUrl(url, origin)) return Promise.reject(refuse(url, 'fetch'));
        return origFetch.call(this, input, init);
      };
    }
    // XMLHttpRequest — refusal throws at open(), before any send.
    if (typeof target.XMLHttpRequest === 'function') {
      const OrigXHR = target.XMLHttpRequest;
      originals.XMLHttpRequest = OrigXHR;
      target.XMLHttpRequest = class FencedXMLHttpRequest extends OrigXHR {
        open(method, url, ...rest) {
          guardUrl(url, 'XMLHttpRequest');
          return super.open(method, url, ...rest);
        }
      };
    }
    // WebSocket / EventSource — refusal throws at construction.
    for (const name of ['WebSocket', 'EventSource']) {
      if (typeof target[name] === 'function') {
        const Orig = target[name];
        originals[name] = Orig;
        target[name] = class extends Orig {
          constructor(url, ...rest) {
            guardUrl(url, name);
            super(url, ...rest);
          }
        };
        // Preserve the constructor's public name for feature checks.
        try { Object.defineProperty(target[name], 'name', { value: name }); } catch { /* cosmetic only */ }
      }
    }
    installed = true;
    return api;
  }

  function uninstall() {
    if (!installed) return api;
    for (const [name, orig] of Object.entries(originals)) target[name] = orig;
    for (const name of Object.keys(originals)) delete originals[name];
    installed = false;
    return api;
  }

  const api = {
    install,
    uninstall,
    guardUrl,
    import: fencedImport,
    refusals,
    get installed() { return installed; },
    get origin() { return origin; },
  };
  return api;
}

// guardedImport(fence, specifier) — the same hook in free-function
// form, for adopters that keep the fence in a module singleton.
export function guardedImport(fence, specifier) {
  if (!fence || typeof fence.import !== 'function') {
    throw new Error('platform/net-fence: guardedImport requires a fence created by createNetFence()');
  }
  return fence.import(specifier);
}
