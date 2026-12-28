# TRAP 300

**Pick a ride. Physics decides.**  
Live target: **trap300.northstarforge.dev**

A browser vehicle physics game by [NorthStar Forge](https://northstarforge.dev). Pick a vehicle — everything else is out of your control. It launches full-throttle down a Canadian boreal highway into **The Trap**: a radar gantry + breakable barrier rated for the kinetic energy of a 1,500 kg car at 300 km/h (~5.21 MJ).

## Verdicts

- **BROKE IT** — clocked 300+ km/h and smashed straight through
- **BRUTE FORCE** — broke through under 300 km/h (mass wins)
- **CLOCKED, BOUNCED** — hit 300+ km/h, not enough mass for the barrier
- **DENIED** — too slow, too light
- **DNF** — never made it to the trap

## Tech stack

- **Three.js** — WebGL rendering
- **Rapier (`@dimforge/rapier3d-deterministic-compat`)** — 120 Hz WASM rigid-body & raycast vehicle simulation with bit-level cross-platform determinism for shareable seeded replays (`?v=<vehicle>&s=<seed>`)
- **TypeScript + Vite** — static bundle served on Cloudflare

## Local development

```bash
npm install
npm run dev      # Vite dev server
npm run sim      # Headless physics & determinism check
npm run build    # Typecheck + production bundle into dist/
```
