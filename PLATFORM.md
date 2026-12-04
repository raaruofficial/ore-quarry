# PLATFORM.md — the Seeker Platform Framework layer

**Status: standard-of-record for WebView-class Seeker titles from
2026-12-04.** Every estate title that ships a WebView scene on Seeker
adopts this layer (see FRAMEWORK.md for how). Native titles follow the
same principles as a checklist — governor, power, lifecycle, budgets —
implemented with native equivalents (dynamic resolution / quality tiers,
OS battery + thermal APIs, engine pause + state restore, asset budgets
in the native build pipeline).

This layer exists because the limits of Three.js-in-a-WebView on Seeker
are known in advance. Each limit gets its solution built BEFORE it is met
in production, not after. First example throughout: ORE Quarry (this
repo), whose fidelity spec (ORE_PIT_3D_CONCEPT §2) is where the numbers
come from.

## Limit → solution → where it lives

| # | Known limit | Preemptive solution | Where |
|---|---|---|---|
| 1 | **Thermals + GPU headroom** — a mid-range GPU (Mali-G615 class) throttles under sustained load; a scene tuned for the first 30 seconds is sludge by minute three | **Adaptive quality governor**: FPS-feedback loop (~2 s windows) walking one ladder in fixed order — render scale 1.0 → 0.85 → 0.7 → 0.6, then particle tiers, then post/bloom off. Step-ups need sustained headroom (hysteresis, no oscillation). A steady FPS decline at constant quality is treated as a thermal proxy and steps down *preemptively*. Floors protect the facts: the ladder degrades spectacle only, never the title's content | `src/governor/governor.js` |
| 2 | **WebView memory fence** — a WebView's allowance is tighter than a native app's, inside RAM shared with OS + host; blow it and the platform kills the WebView | **Device profile + memory discipline**: UA/feature detection into tiers (seeker / desktop / low) with per-tier pixel-ratio caps (seeker ≤ 1.5) and budget hints; scene-graph disposal helpers free geometry/material/textures at cycle boundaries (round reset, scene swap). **Hard rule, encoded in the profile: no external textures** — imagery is procedural/emissive, generated on-device | `src/platform/profile.js` |
| 3 | **Battery** — full-tilt 3D is the fastest way to drain a 4,500 mAh handset; battery-hungry titles get uninstalled | **Power guard**: Battery API where available — low charge + not charging ⇒ low-power profile (30 fps cap, particles halved, post off); charging or > 40% ⇒ full profile (with a hysteresis band so the mode never flaps). Absent API ⇒ graceful no-op | `src/platform/power.js` |
| 4 | **Background death** — a hidden WebView stalls; on return a naive scene is frozen or seconds behind the world | **Visibility lifecycle**: pause the render loop and scene timers on hide; on return, rebuild state by replaying the event stream after the last applied `seq` with animation suppressed — instantly correct, never re-animating history. `prefers-reduced-motion` starts the scene in its calm profile | `src/platform/lifecycle.js` |
| 5 | **Budget drift** — limits agreed in a spec quietly stop being true as a title grows | **CI budget gate**: fails the build on any external asset URL under `src/` (the no-external-textures rule, enforced) or if `dist/` exceeds the framework transfer envelope. It prints the runtime budget reminders (draw calls, triangles, memory, heap) on every run — and states plainly that those are measured on-device, never by the gate | `tools/check-budgets.mjs`, wired into `.github/workflows/pages.yml` |
| 6 | **Touch / latency** — raw pointermove streams outrun the frame rate; naive picking raycasts the whole scene per event | **Throttled raycast helper**: moves only record the latest pointer; at most one raycast per animation frame, against the pickable (instanced) set only; taps use an immediate one-shot pick | `src/platform/input.js` |

## Proof

`node tools/platform-smoke.mjs` drives every module with test doubles
(fake renderer, battery, element) and asserts the logic — 41 checks:
ladder order + hysteresis + thermal proxy + level floor, tier
classification + external-source refusal + disposal, power-mode flips +
hysteresis, pausable clock + non-animated history rebuild, raycast
coalescing. The scene shell is not required to run it.

## Honesty clause

Every threshold in this layer — FPS targets, ladder steps, pixel-ratio
caps, battery percentages, particle fractions, size envelopes — is an
**estimate** until the adopting title's measurement plan runs on a real
Seeker: a scripted 10-minute session logging frame-time percentiles,
governor step history, thermal state at start/end, and battery drain.
Results are filed against the budgets; any budget the device misses gets
revised in the spec, not explained away. Nothing here is claimed as
measured.
