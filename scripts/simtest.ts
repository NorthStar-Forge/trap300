// Headless physics check: runs every vehicle over a few seeds and prints the outcome.
import { simulate } from '../src/sim/simulate.ts';
import { VEHICLES } from '../src/sim/vehicles.ts';

const seeds = process.argv.slice(2).map(Number);
if (!seeds.length) seeds.push(1, 42, 777);

for (const spec of VEHICLES) {
  for (const seed of seeds) {
    const t0 = performance.now();
    const r = await simulate(spec, seed);
    const ms = performance.now() - t0;
    const c = r.conditions;
    const last = r.frames[r.frames.length - 1];
    console.log(
      `${spec.name.padEnd(13)} seed=${String(seed).padEnd(4)} ${c.surface.padEnd(4)} ${String(c.tempC).padStart(3)}°C wind=${c.windMs.toFixed(1).padStart(5)} | ` +
        `radar=${r.radarKmh?.toFixed(1) ?? '—'} km/h  impact=${r.impactKmh?.toFixed(1) ?? '—'} km/h  ` +
        `E=${r.impactEnergyJ ? (r.impactEnergyJ / 1e6).toFixed(2) : '—'} MJ  → ${r.verdict.padEnd(16)} ` +
        `t_impact=${r.impactTime?.toFixed(1) ?? '—'}s end x=${last.p[0].toFixed(0)} y=${last.p[1].toFixed(2)} z=${last.p[2].toFixed(2)} | sim ${ms.toFixed(0)} ms`,
    );
  }
}

// Determinism: the same seed must produce a bit-identical run.
const a = await simulate(VEHICLES[1], 42);
const b = await simulate(VEHICLES[1], 42);
const fa = a.frames.at(-1)!, fb = b.frames.at(-1)!;
const same = a.frames.length === b.frames.length && fa.p.every((v, i) => v === fb.p[i]) && fa.q.every((v, i) => v === fb.q[i]);
console.log(`determinism: ${same ? 'PASS' : 'FAIL'} (${a.frames.length} frames)`);
if (!same) process.exit(1);
