# ORE Quarry — Prep Report (2026-12-04)

## What this repo is

ORE Quarry — a living 3D visual of ORE rounds (TxStreet for ORE): the 5x5
board as a glowing quarry, miners as rigs, settlement as eruption. One
visual, three tenants: the Quarry owns the present (live round), HAUNT owns
the past (replay + dossiers), NIGHTSHIFT owns the decision (ghost layer +
shift console docked into the scene).

Naming note: the visual was commissioned as "Ore Pit" on 2026-12-04, but
that name already belonged to the owner's Miner Cockpit Wallet (November
2026). Per the owner's ruling the same night, the visual was renamed
**ORE Quarry** and the cockpit merged into its own new repo
(`raaruofficial/ore-pit`, private). The abandoned local clone
`ore-pit-visual` was never used: the runtime's execution-risk check flagged
its content in every session, so this repo was built from a fresh staging
tree and pushed over git instead — no file from that clone is in this
history.

## Landed

- **Scaffold** — Vite 8.4.1 + Three.js 0.187.0 (pinned exactly),
  `package-lock.json` committed, local `npm run build` smoke check passed.
  `src/main.js` is a smoke stub (wireframe 5x5 footprint + label) that
  proves the toolchain; it is NOT the pit scene.
- **Module skeleton** — `src/{scene,particles,instancing,post,governor,feed}`,
  each with a README stating its role and budgets from the concept spec.
- **FEED_CONTRACT.md** — contract v1 at implementable precision: envelope,
  `round_open` / `deploy` / `round_close` / `motherlode`, per-tile
  aggregates, miner display records (derived/shipped fields only, fence
  stated), replay form (offset clock), ghost form (`ghost_overlay`,
  pre-settlement, expires at close).
- **Fixtures** — deterministic generator (`tools/gen-fixtures.mjs`,
  mulberry32, fixed seed 20261204; re-runs verified byte-identical by
  sha256): `fixtures/miners.json` (24 synthetic miners, stable livery
  seeds) + 5 rounds (3 ordinary, 1 crowded, 1 motherlode at a synthetic
  131 ORE). All fixture data is synthetic — no real census material.
- **Pages** — Actions workflow (build → deploy-pages); Pages enabled with
  the workflow builder. First run completed successfully; the smoke stub
  serves at https://raaruofficial.github.io/ore-quarry/

## Honesty clause

Every performance figure in the design documents (particle counts,
draw-call / triangle budgets, frame rates, memory ceilings) is an
**estimate** until the Seeker measurement plan runs on a real device.
Nothing in this repo is device-confirmed.

## Next

- The scene shell is a separate specialist's whole commission
  (deepseek-v4-pro, one whole task against this contract + fixtures),
  balance-gated on the estate's DeepSeek pot.
- Then, in-house: livery/narrative/copy integration, the real-feed adapter
  against the poller stream, and the Seeker measurement pass.
