# ORE Quarry

A living 3D visual of ORE rounds — TxStreet for ORE. The 5x5 board is a
glowing quarry of 25 plots; miners arrive as rigs liveried by their HAUNT
fingerprint; deployed SOL stacks as light; settlement is an eruption on the
winning tile; a motherlode is a full-pit geyser. The pit resets each round.

One visual, three tenants:

- **The Quarry** owns the present — the live round.
- **HAUNT** owns the past — replay mode and miner dossiers off the same scene.
- **NIGHTSHIFT** owns the decision — a ghost layer of model-expected value
  over the live board, with the shift console docked into the scene.

## Status

Scaffold only. `src/main.js` is a smoke stub that proves the Vite + Three.js
toolchain builds and renders; it is not the pit scene. The scene shell is
built against `FEED_CONTRACT.md` and the deterministic fixtures under
`fixtures/`.

## Honesty clause

Every performance figure in the design documents (particle counts, draw-call
and triangle budgets, frame rates, memory ceilings) is an **estimate** until
the Seeker measurement plan runs on a real device. Nothing here is
device-confirmed yet, and no figure should be quoted as measured.

## Layout

- `FEED_CONTRACT.md` — the event contract every adapter and the scene share
- `fixtures/` — deterministic synthetic rounds (ordinary, crowded, motherlode)
- `src/scene` `src/particles` `src/instancing` `src/post` `src/governor` `src/feed`
- `tools/` — the fixture generator

## Build

```sh
npm install
npm run dev     # local dev server
npm run build   # production build to dist/
```
