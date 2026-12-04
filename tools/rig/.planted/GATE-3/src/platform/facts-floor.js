// facts-floor.js — Seeker Platform Framework
//
// HOLE ANSWERED: G-6 — quality machinery silently rewriting the data.
// A governor that sheds "particles" is shedding a number if any particle
// channel encodes a value (ember density ∝ deployed stake, rig count =
// miner count). Cutting a data-bearing channel doesn't degrade
// decoration — it changes what the scene SAYS, and a merged rig erases
// a miner who exists. The framework's first law — the facts are never
// degraded — was being violated through the floor's own machinery.
//
// THE FIX: a facts-floor manifest, declared per title at adoption.
// Every visual channel is declared DATA or DECORATION:
//
//   - DECORATION channels may be shed freely by any quality lever.
//   - DATA channels may never be shed. A lever may only touch a DATA
//     channel when the manifest declares that channel's FLOOR
//     REPRESENTATION: the form in which the value survives at the
//     lowest tier (an exact DOM number, an impostor that preserves
//     count and aggregate, a heat colour carrying the same value).
//   - Undeclared channels are treated as DATA with no floor: the
//     conservative default. Silence never licenses shedding.
//
// Enforcement is three-layered: this module validates the manifest and
// the lever wiring (runtime, at adoption); the governor consults the
// validation at attach() and refuses to run against a violating ladder;
// the CI budget gate re-validates the manifest on every build and
// scans framework sources for DATA channel names (tools/check-budgets).
//
// Product-agnostic: channel names and floors are the title's; the
// kinds, the rules, and the governor's lever vocabulary are the
// framework's. No imports.

export const CHANNEL_KINDS = Object.freeze({ DATA: 'data', DECORATION: 'decoration' });

// The governor's levers, by the aspect of the ladder they move. A
// title's manifest wires each lever to the channels it sheds in that
// title; validation checks the wiring against the floor.
export const GOVERNOR_LEVERS = Object.freeze(['render-scale', 'particle-fraction', 'post-toggle']);

// parseFactsFloor(manifest) → frozen floor object, or throws with every
// structural problem named. manifest = {
//   title, frameworkVersion?,
//   channels: [{ name, kind: 'data'|'decoration', floor? }],
//   levers:   [{ lever: <GOVERNOR_LEVERS entry>, sheds: [channelName] }],
// }
export function parseFactsFloor(manifest) {
  const errors = validateFactsFloor(manifest);
  if (errors.length) {
    throw new Error('platform/facts-floor: invalid manifest — ' + errors.join('; '));
  }
  const channels = new Map();
  for (const ch of manifest.channels) {
    channels.set(ch.name, Object.freeze({
      name: ch.name,
      kind: ch.kind,
      floor: ch.floor ?? null,
    }));
  }
  const levers = new Map();
  for (const lv of manifest.levers ?? []) {
    levers.set(lv.lever, Object.freeze([...(lv.sheds ?? [])]));
  }
  return Object.freeze({
    title: manifest.title,
    frameworkVersion: manifest.frameworkVersion ?? null,
    channels,
    levers,
    channel(name) { return channels.get(name) ?? null; },
    kindOf(name) {
      const ch = channels.get(name);
      return ch ? ch.kind : CHANNEL_KINDS.DATA; // undeclared = protected
    },
    // May `lever` shed `channel`? Decoration: yes. Data: only with a
    // declared floor representation. Undeclared: never.
    canShed(lever, channel) {
      const ch = channels.get(channel);
      if (!ch) return false;
      if (ch.kind === CHANNEL_KINDS.DECORATION) return true;
      return typeof ch.floor === 'string' && ch.floor.length > 0;
    },
  });
}

// Structural + wiring validation. Returns an array of human-readable
// violations (empty = valid). Never throws — the CI gate and the
// governor both consume the list.
export function validateFactsFloor(manifest) {
  const errors = [];
  if (!manifest || typeof manifest !== 'object') return ['manifest is not an object'];
  if (!manifest.title) errors.push('manifest.title is missing');
  if (!Array.isArray(manifest.channels) || manifest.channels.length === 0) {
    errors.push('manifest.channels must be a non-empty array');
    return errors;
  }
  const seen = new Set();
  for (const ch of manifest.channels) {
    if (!ch || typeof ch.name !== 'string' || !ch.name) {
      errors.push('every channel needs a name');
      continue;
    }
    if (seen.has(ch.name)) errors.push(`channel "${ch.name}" is declared twice`);
    seen.add(ch.name);
    if (ch.kind !== CHANNEL_KINDS.DATA && ch.kind !== CHANNEL_KINDS.DECORATION) {
      errors.push(`channel "${ch.name}" has kind "${ch.kind}" — must be "data" or "decoration"`);
    }
    if (ch.floor !== undefined && ch.floor !== null && typeof ch.floor !== 'string') {
      errors.push(`channel "${ch.name}" floor must be a string describing its floor representation`);
    }
  }
  for (const lv of manifest.levers ?? []) {
    if (!lv || !GOVERNOR_LEVERS.includes(lv.lever)) {
      errors.push(`lever "${lv?.lever}" is not a framework governor lever (${GOVERNOR_LEVERS.join(', ')})`);
      continue;
    }
    for (const name of lv.sheds ?? []) {
      if (!seen.has(name)) errors.push(`lever "${lv.lever}" sheds undeclared channel "${name}"`);
    }
  }
  return errors;
}

// The G-6 check itself: every channel any lever sheds must be
// sheddable. Returns violations (empty = the ladder respects the floor).
export function validateLeverWiring(floor) {
  const violations = [];
  for (const [lever, sheds] of floor.levers) {
    for (const name of sheds) {
      if (!floor.canShed(lever, name)) {
        const ch = floor.channel(name);
        violations.push(
          `governor lever "${lever}" sheds DATA channel "${name}" with no floor representation` +
          (ch && ch.kind !== CHANNEL_KINDS.DATA ? '' : ' — declare the channel DECORATION, or give it a floor representation that preserves the value'),
        );
      }
    }
  }
  return violations;
}

// What the governor consults at attach(): the adopter wires
//   factsFloorCheck: () => consultGovernor(floor, leverChannels)
// where leverChannels maps governor ladder aspects to this title's
// channel names: { renderScale: [...], particleFraction: [...], post: [...] }.
// Any aspect that degrades anywhere on the ladder must have every one
// of its channels sheddable, or the governor refuses to run.
export function consultGovernor(floor, leverChannels = {}) {
  const aspectToLever = {
    renderScale: 'render-scale',
    particleFraction: 'particle-fraction',
    post: 'post-toggle',
  };
  const violations = [];
  for (const [aspect, names] of Object.entries(leverChannels)) {
    const lever = aspectToLever[aspect];
    if (!lever) { violations.push(`unknown governor aspect "${aspect}"`); continue; }
    for (const name of names ?? []) {
      if (!floor.canShed(lever, name)) {
        violations.push(`governor aspect "${aspect}" would shed protected channel "${name}"`);
      }
    }
  }
  // The manifest's own declared wiring must also hold.
  violations.push(...validateLeverWiring(floor));
  return { ok: violations.length === 0, violations };
}
