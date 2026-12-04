# FRAMEWORK.md — the Seeker Platform Framework

The estate's standard framework for shipping games and apps on Seeker.
It is the set of preemptive solutions to the known limits of
Three.js-in-a-WebView on Seeker-class hardware (mid-range GPU, a WebView
memory fence tighter than a native app's, a battery the user notices,
background death, touch latency, budget drift). PLATFORM.md carries the
limit → solution map and the layer's status; this document is the
adoption manual.

## What the framework is

Five small, dependency-free modules plus a CI gate. The modules are
**product-agnostic**: no title imports, no title vocabulary — a new game
or app adopts them unchanged.

| Piece | File | What it does |
|---|---|---|
| Adaptive quality governor | `src/governor/governor.js` | FPS-feedback quality ladder (render scale → particle tiers → post off), hysteresis, thermal-decline preemption, external level floor |
| Device profile + memory discipline | `src/platform/profile.js` | Tier detection (seeker / desktop / low), pixel-ratio caps, disposal helpers, the encoded no-external-textures rule |
| Power guard | `src/platform/power.js` | Battery-aware full / low-power mode with hysteresis; graceful no-op without the Battery API |
| Visibility lifecycle | `src/platform/lifecycle.js` | Pause on hide; event-stream state rebuild on return (no re-animated history); pausable clock; reduced-motion calm start |
| Input hygiene | `src/platform/input.js` | Pointer-move coalescing: at most one raycast per frame against the pickable set; immediate one-shot pick for taps |
| CI budget gate | `tools/check-budgets.mjs` | Fails the build on external asset URLs in `src/` or an over-envelope `dist/`; prints the runtime budget reminders it honestly cannot measure |

Proof harness: `tools/platform-smoke.mjs` (node, test doubles, no scene
required).

## How a new title adopts it

1. **Copy the trees**: `src/governor/`, `src/platform/`, and
   `tools/check-budgets.mjs` (+ `tools/platform-smoke.mjs` if you want
   the proof harness). Add the budget-gate step to your build workflow
   after the build step:
   `- run: node tools/check-budgets.mjs`
2. **Wire the four attach points** (below).
3. **Set your numbers**: your particle ceiling (the governor's budget),
   your transfer envelope in the gate if the defaults don't fit, and
   your runtime budgets in your own spec — measured on-device per the
   honesty clause in PLATFORM.md.

### The four attach points

1. **Governor ↔ renderer + scene hooks.** At startup:
   `governor.attach(renderer, { onParticleBudget, onPostEnabled, onLevelChange })`,
   `governor.setParticleBudget(yourCeiling)`, and call
   `governor.tick(frameDeltaMs)` once per rendered frame. The governor
   owns pixel ratio (base = your profile's cap), particle counts, and
   post on/off. Nothing else should touch those levers.
2. **Profile at boot.** `const profile = detectProfile()` before the
   renderer exists: seed the renderer's pixel ratio from
   `profile.pixelRatioCap`, size particle budgets by
   `profile.particleScale`, and route every asset load through
   `assertLocalSource()`. At every state-cycle boundary (reset, scene
   swap), free the cycle: `disposeObject(subtree)` /
   `bag.disposeAll()`.
3. **Lifecycle ↔ render loop + event stream.** `lifecycle.start()` with
   `onPause` stopping your loop (and pausing your pausable clock) and
   `onResume` restarting it. Keep scene state in a `createRebuilder()`
   fold over your event stream: live events go through `ingest()`;
   after a background return, call `resumeFrom(missedEvents, lastSeq)`
   so the scene is correct instantly, without re-animating history. If
   `lifecycle.calm` is true, start in your calm profile.
4. **Power guard → governor.** `powerGuard.start()` with `onChange`
   wired so low-power mode clamps the governor
   (`governor.setLevelFloor(n)` at your low-power ladder depth, plus
   your frame cap) and full mode releases it
   (`governor.setLevelFloor(0)`).

Optional: adopt `createPointerPicker()` for any pointer picking — it is
a helper, not an attach point.

## Versioning

This repo (ORE Quarry) is the framework's home until it earns its own
repo. Changes land here first, versioned with the repo; an adopting
title copies the trees at a known commit and notes the commit in its
own docs. When a second and third title have adopted it and the shape
has stopped moving, the framework graduates to its own repository and
this file becomes a pointer. Until then: one home, no forks — a fix
made for one title is made for every title.
