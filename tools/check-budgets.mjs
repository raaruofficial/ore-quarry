#!/usr/bin/env node
// check-budgets.mjs — Seeker Platform Framework CI budget gate.
//
// Two checks, both honest about what they can and cannot see:
//
//  1. SOURCE SCAN — no external asset loads anywhere under src/. The
//     framework's hard rule is procedural/emissive imagery generated
//     on-device; any http(s) URL in source is either an external texture
//     waiting to happen or a fence risk, so the build fails on sight.
//  2. DIST SIZE — the built output must fit the framework's transfer
//     envelope (defaults below; a title may tune them in one place).
//     These are download/parse budgets, NOT the runtime budgets.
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

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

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
if (!existsSync(distDir)) {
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

// --- runtime reminders (never measured here) --------------------------------
console.log('[budget-gate] runtime budgets — measured on-device by the measurement plan, NOT by this script:');
for (const line of RUNTIME_REMINDERS) console.log('  · ' + line);

if (failures > 0) {
  console.error(`[budget-gate] ${failures} violation(s) — build failed`);
  process.exit(1);
}
console.log('[budget-gate] PASS');
