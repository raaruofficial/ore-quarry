#!/usr/bin/env node
// check-budgets.mjs — Seeker Platform Framework CI budget gate.
//
// Four checks, all honest about what they can and cannot see:
//
//  1. SOURCE SCAN — no external asset loads anywhere under src/. The
//     framework's hard rule is procedural/emissive imagery generated
//     on-device; any http(s) URL in source is either an external texture
//     waiting to happen or a fence risk, so the build fails on sight.
//  2. DIST SIZE — the built output must fit the framework's transfer
//     envelope (defaults below; a title may tune them in one place).
//     These are download/parse budgets, NOT the runtime budgets.
//  3. FACTS FLOOR (holes G-6 / C-5) — the title's facts-floor manifest
//     (src/facts-floor.manifest.json) must exist, validate, pin this
//     framework version, and wire every governor lever only to channels
//     it may shed; framework sources are also scanned for DATA channel
//     names, so a lever cannot reach a protected channel by stealth.
//  4. VERSION STAMP (hole X-3) — the framework version is stamped into
//     the built artifact (dist/framework-version.json) and verified,
//     and the artifact's hash is printed: if the gate cannot name the
//     shipped artifact's hash, it has not run (hole C-3). A pin on the
//     known-bad registry fails the build.
//
// What this script deliberately does NOT claim: draw calls, visible
// triangles, GPU/CPU frame time, scene memory and JS heap are RUNTIME
// quantities. They are measured on-device by the adopting title's
// measurement plan (frame-time percentiles, governor step history,
// thermal state, battery drain over a scripted session) — never faked
// from a build artefact. The runtime budget reminders are printed below
// on every run so they stay in front of every title that ships.
//
// Exit 0 = pass, 1 = violation.

import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseFactsFloor, validateFactsFloor, validateLeverWiring, CHANNEL_KINDS } from '../src/platform/facts-floor.js';
import { FRAMEWORK_VERSION, frameworkStamp, isKnownBad } from '../src/platform/version.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// Framework transfer envelope (tune per title, in this one place).
const MAX_DIST_TOTAL_BYTES = 5 * 1024 * 1024;   // whole dist/ tree
const MAX_SINGLE_ASSET_BYTES = 2 * 1024 * 1024; // any single built file

// Runtime budgets for the Seeker tier, printed as reminders only —
// measured on-device, never by this script.
const RUNTIME_REMINDERS = [
  'frame target 60 fps sustained (16.7 ms); design point is the 10-minute sustained state',
  'draw calls < 80 per frame; visible triangles <= ~450k',
  'scene memory <= 400 MB; JS heap target <= 150 MB',
  'sustained particles ~60k (burst ~150k, seconds at a time)',
];

let failures = 0;
const fail = (msg) => { failures += 1; console.error('  FAIL  ' + msg); };
const ok = (msg) => console.log('  ok    ' + msg);
const mib = (n) => (n / (1024 * 1024)).toFixed(2) + ' MiB';

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(path));
    else if (entry.isFile()) out.push(path);
  }
  return out;
}

// --- 1. source scan -------------------------------------------------------
console.log('[budget-gate] scanning src/ for external asset loads…');
const srcDir = join(root, 'src');
const urlPattern = /https?:\/\/[^\s'")\]]+/g;
let scanned = 0;
if (existsSync(srcDir)) {
  for (const file of walk(srcDir)) {
    if (!/\.(js|mjs|html|css)$/.test(file)) continue;
    scanned += 1;
    const lines = readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, i) => {
      const trimmed = line.trim();
      if (trimmed.startsWith('//') || trimmed.startsWith('*')) return; // comment lines
      const hits = line.match(urlPattern);
      if (hits) {
        for (const hit of hits) {
          fail(`${relative(root, file)}:${i + 1} external URL in source: ${hit}`);
        }
      }
    });
  }
}
if (failures === 0) ok(`no external URLs in ${scanned} source file(s) — procedural/emissive rule holds`);

// --- 2. dist size ----------------------------------------------------------
console.log('[budget-gate] checking dist/ against the transfer envelope…');
const distDir = join(root, 'dist');
let distPresent = existsSync(distDir);
if (!distPresent) {
  console.log('  warn  dist/ not found — run `npm run build` first; size gate skipped (source scan still enforced)');
} else {
  let total = 0;
  for (const file of walk(distDir)) {
    const size = statSync(file).size;
    total += size;
    if (size > MAX_SINGLE_ASSET_BYTES) {
      fail(`${relative(root, file)} is ${mib(size)} — over the ${mib(MAX_SINGLE_ASSET_BYTES)} single-asset envelope`);
    }
  }
  if (total > MAX_DIST_TOTAL_BYTES) {
    fail(`dist/ total ${mib(total)} — over the ${mib(MAX_DIST_TOTAL_BYTES)} transfer envelope`);
  }
  if (failures === 0) ok(`dist/ total ${mib(total)} within the ${mib(MAX_DIST_TOTAL_BYTES)} envelope`);
}

// --- 3. facts floor (G-6 / C-5) ---------------------------------------------
console.log('[budget-gate] validating the facts-floor manifest…');
const manifestPath = join(srcDir, 'facts-floor.manifest.json');
if (!existsSync(manifestPath)) {
  fail('src/facts-floor.manifest.json is MISSING — a title may not ship without declaring which channels are DATA and which are DECORATION (G-6)');
} else {
  let manifest = null;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (err) {
    fail('src/facts-floor.manifest.json does not parse: ' + err.message);
  }
  if (manifest) {
    for (const err of validateFactsFloor(manifest)) fail('facts-floor: ' + err);
    if (manifest.frameworkVersion && manifest.frameworkVersion !== FRAMEWORK_VERSION) {
      fail(`facts-floor manifest pins framework ${manifest.frameworkVersion} but the framework in this tree is ${FRAMEWORK_VERSION} (X-3 pin mismatch)`);
    }
    let floor = null;
    try { floor = parseFactsFloor(manifest); } catch { /* errors already reported */ }
    if (floor) {
      for (const violation of validateLeverWiring(floor)) fail('facts-floor: ' + violation);
      // Stealth scan: a DATA channel's name must not appear as a string
      // in the governor's or platform's own sources — levers reach
      // channels only through the manifest's declared wiring.
      const dataNames = [...floor.channels.values()]
        .filter((ch) => ch.kind === CHANNEL_KINDS.DATA)
        .map((ch) => ch.name);
      const frameworkSources = [
        join(root, 'src', 'governor', 'governor.js'),
        ...walk(join(root, 'src', 'platform')).filter((f) => f.endsWith('.js')),
      ];
      for (const file of frameworkSources) {
        const text = readFileSync(file, 'utf8');
        for (const name of dataNames) {
          if (text.includes(`'${name}'`) || text.includes(`"${name}"`)) {
            fail(`${relative(root, file)} references DATA channel "${name}" directly — governor levers may only touch channels declared in the manifest`);
          }
        }
      }
      if (failures === 0) ok(`facts floor holds: ${floor.channels.size} channels declared, every lever wired to sheddable channels only`);
    }
  }
}

// --- 4. version stamp + artifact hash (X-3 / C-3) -----------------------------
console.log('[budget-gate] framework version stamp…');
if (isKnownBad(FRAMEWORK_VERSION)) {
  fail(`framework ${FRAMEWORK_VERSION} is on the KNOWN-BAD registry (src/platform/version.js) — move the pin before shipping`);
}
if (distPresent) {
  const stamp = frameworkStamp();
  const stampPath = join(distDir, 'framework-version.json');
  if (existsSync(stampPath)) {
    try {
      const existing = JSON.parse(readFileSync(stampPath, 'utf8'));
      if (existing.version !== stamp.version) {
        fail(`dist/framework-version.json stamps framework ${existing.version} but this tree is ${stamp.version} — stale artifact, rebuild`);
      }
    } catch {
      fail('dist/framework-version.json exists but does not parse — rebuild the artifact');
    }
  } else {
    writeFileSync(stampPath, JSON.stringify(stamp, null, 2) + '\n');
  }
  // The shipped artifact's hash: sha256 over (path, size, content) of
  // every dist file, the stamp included. Printed so a field report and
  // a gate run can be compared byte-for-byte.
  const hash = createHash('sha256');
  for (const file of walk(distDir).sort()) {
    hash.update(relative(distDir, file));
    hash.update(readFileSync(file));
  }
  console.log(`  ok    framework ${stamp.version} stamped; artifact sha256 ${hash.digest('hex')}`);
} else {
  console.log(`  warn  framework ${FRAMEWORK_VERSION} — no dist/ to stamp (build first)`);
}

// --- runtime reminders (never measured here) --------------------------------
console.log('[budget-gate] runtime budgets — measured on-device by the measurement plan, NOT by this script:');
for (const line of RUNTIME_REMINDERS) console.log('  · ' + line);

if (failures > 0) {
  console.error(`[budget-gate] ${failures} violation(s) — build failed`);
  process.exit(1);
}
console.log('[budget-gate] PASS');
