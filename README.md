# TRAP 300 — Canadian High-Speed Vehicle Physics Simulator

**Pick a ride. Drive the trap. Physics decides.**  
Isolated target domain: **trap300.northstarforge.dev** *(zero coupling to `northstarforge.dev`)*

## Highlights

- **240 Hz Jolt Physics WASM + 480 Hz Wheel/Brake/Thermal ODE** (`jolt-physics`): swept cylinder wheels (`VehicleCollisionTesterCastCylinder`), `EMotionQuality::LinearCast` CCD up to 660+ km/h, multi-gear Auto/Manual transmissions, differentials, anti-roll bars, combined-slip surface grip, NASA Horne hydroplaning, tire speed-rating thermal blowouts, cast-iron vs. carbon-ceramic rotor fade, semi 0.44 s air-brake lag + Jake brake (`J`), active airbrake wings, drogue parachute, aerodynamic lift/downforce, crosswinds, and slipstream drafting.
- **4-Stage Deterministic Keyboard & Web Gamepad Controls:** `W/S` gas/brake, `A/D` steer, `Space` handbrake/chute, `Shift` boost/DRS, `E/Q` manual shifts, `J` Jake/airbrake, `B` ABS, `N` ESC (`Street`/`Sport`/`Off`), `C` camera cycle (`Chase`/`Cockpit`/`Bumper`/`Broadcast`), `T` bullet-time slow-mo, `R` instant reset.
- **12 IP-Safe Canadian Fictional OEM Vehicles + Garage Tuning Lab:** Commuter sedans, Canada's half-ton pickup, winter AWD rally, Northland Highway Patrol SUV, supercharged drag muscle, tri-motor hyper-EV, supercar, 510 km/h Vmax hypercar, 36t / 63.5t B-Train Class 8 Semi (with authentic ON/QC 105 km/h ECM limiter toggle!), tandem wing snowplow, arena ice resurfacer, and 660 km/h Afterburner J-600 LSR.
- **5 Speed Traps (200 / 300 / 400 / 500 / 600 km/h) × 4 Game Modes × 5 Canadian Biomes:** Trap Breakthrough, Braking Zone (0–X–0), Corridor Run (live traffic & moose crossings), and Classic Auto-Launch across Northern Shield Hwy 17, Sea-to-Sky Hwy 99, Coquihalla Summit Hwy 5, Saskatchewan Hwy 33 Straightaway, and Dempster Arctic Ice Road (with animated Aurora Borealis).
- **Photorealistic Broadcast Rendering (Three.js r188):** AgX filmic tone mapping, physically based Sky + PMREM reflections, wet specular asphalt puddles, clearcoat metallic car paint, glowing brake rotors, procedural vertex crumple damage, flying detached panels, HDR bloom, radial speed motion blur, and procedural Web Audio synthesis.
- **Commercial Architecture:** Isolated Cloudflare Worker + D1 + R2 (`trap300.northstarforge.dev`), 15 active driving min/day free tier (never cuts off mid-run), Paddle Merchant of Record checkout (`$4.99/mo · $39.99/yr · $24.99 Founder's Forever Pass`), zero-friction local dev auto-unlock (`import.meta.env.DEV`, dead-code stripped in prod), and hardened `scrypt`-verified production Master Account (`/master` or `Ctrl+Shift+M`).

## Local Development

```bash
npm install
npm run dev      # Everything unlocked automatically on localhost!
npm run sim      # Headless Jolt WASM 200-600 km/h & determinism check
npm run build    # Typecheck (src + scripts + worker) + production Vite build
```

## Production Master Secret Setup (Never Commit Secrets!)

```bash
node scripts/hash-master.mjs "your-strong-unique-production-passphrase"
# Then run the printed `npx wrangler secret put` commands and apply D1 migration:
# npx wrangler d1 migrations apply trap300-prod
```
