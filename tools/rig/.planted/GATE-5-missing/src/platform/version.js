// version.js — Seeker Platform Framework
//
// HOLE ANSWERED: X-3 — a framework bug ships to every title at once, and
// unpinned copy-adoption leaves no record of who runs what. The defence
// is bookkeeping, enforced by machinery:
//
//   - Every title PINS a framework version (this constant) in its own
//     repo; the pin record format is in FRAMEWORK.md.
//   - The CI budget gate stamps this version into the built artifact
//     (dist/framework-version.json) and verifies the stamp, so any field
//     report can name the framework vintage it ran.
//   - Known-bad versions are registered here; the gate fails a build
//     whose pin is on the registry.
//   - Rollout is staged (FRAMEWORK.md): one title first, rig pass, then
//     the fleet. A version is never fleet-wide on the day it lands.
//
// Product-agnostic: no imports, no title vocabulary.

export const FRAMEWORK_NAME = 'seeker-platform-framework';
export const FRAMEWORK_VERSION = '1.0.0';

// Versions found guilty after release. A build pinned to one of these
// fails the CI gate until the pin moves. Entries are never removed —
// a version that was bad in the field stays named.
export const KNOWN_BAD_VERSIONS = [];

export function isKnownBad(version) {
  return KNOWN_BAD_VERSIONS.includes(String(version));
}

// The stamp the CI gate writes into (and verifies in) the built
// artifact. Kept tiny on purpose: name, version, and the source tree's
// own version string are all a field report needs.
export function frameworkStamp() {
  return { name: FRAMEWORK_NAME, version: FRAMEWORK_VERSION };
}

// The per-title pin record (format specified in FRAMEWORK.md). A title
// stores one of these in its repo — machine-readable, one line of JSON —
// so the fleet's vintage map is greppable, not tribal knowledge.
export function formatPinRecord({ title, version = FRAMEWORK_VERSION, pinnedAt, source } = {}) {
  if (!title) throw new Error('platform/version: formatPinRecord requires a title');
  return {
    title: String(title),
    framework: FRAMEWORK_NAME,
    version: String(version),
    pinnedAt: pinnedAt ?? null,
    source: source ?? null,
  };
}
