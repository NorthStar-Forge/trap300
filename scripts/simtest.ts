// Headless Jolt Physics WASM verification suite:
// Tests Canadian vehicle fleet across Trap 200/300/500/600, Braking Zone (0-X-0),
// steering response, semi ECM limiter delete, and bit-exact determinism!

import { initPhysics, JoltSimulation, simulateHeadless } from '../src/sim/joltSim.ts';
import { defaultTuningFor, VEHICLES, vehicleById } from '../src/sim/vehicles.ts';

await initPhysics();

console.log('=== 1. TRAP 300 CLASSIC FLEET BENCHMARK (Northern Shield) ===');
const testIds = ['kuroda-pulse', 'boreal-b150', 'voltaic-spulse', 'nordik-valkyrie', 'timberline-w990'];
for (const id of testIds) {
  const v = vehicleById(id)!;
  const { final, elapsedMs } = await simulateHeadless(v, 42, { biomeId: 'shield', tierId: 300, mode: 'classic', maxSeconds: 140 });
  console.log(
    `${v.name.padEnd(22)} | radar=${(final.radarKmh?.toFixed(1) ?? '—').padStart(5)} km/h ` +
      `impact=${(final.impactKmh?.toFixed(1) ?? '—').padStart(5)} km/h ` +
      `E=${final.impactEnergyJ ? (final.impactEnergyJ / 1e6).toFixed(2).padStart(5) : '    —'} MJ ` +
      `-> ${(final.verdict ?? 'NONE').padEnd(17)} (${final.t.toFixed(1)}s, sim ${elapsedMs.toFixed(0)}ms)`,
  );
}

console.log('\n=== 2. MULTI-SPEED TRAPS (200 / 500 / 600 km/h) & SEMI ECM DELETE ===');
{
  // Trap 200 with tuned Boreal B-150 (ECM delete)
  const b150 = vehicleById('boreal-b150')!;
  const b150Tune = { ...defaultTuningFor(b150), ecmDelete: true, powerStage: 'stage1' as const };
  const r200 = await simulateHeadless(b150, 7, { tuning: b150Tune, biomeId: 'shield', tierId: 200, mode: 'classic' });
  console.log(`TRAP 200 · B-150 Tuned  | radar=${r200.final.radarKmh?.toFixed(1)} km/h E=${((r200.final.impactEnergyJ ?? 0) / 1e6).toFixed(2)} MJ -> ${r200.final.verdict}`);

  // Semi ECM Limiter Delete + 63.5t B-Train!
  const semi = vehicleById('timberline-w990')!;
  const semiTune = { ...defaultTuningFor(semi), ecmDelete: true, bTrainLoad: true };
  const rSemi = await simulateHeadless(semi, 42, { tuning: semiTune, biomeId: 'shield', tierId: 300, mode: 'classic', maxSeconds: 140 });
  console.log(`TRAP 300 · 63.5t B-Train| radar=${rSemi.final.radarKmh?.toFixed(1)} km/h E=${((rSemi.final.impactEnergyJ ?? 0) / 1e6).toFixed(2)} MJ -> ${rSemi.final.verdict}`);

  // Trap 600 on Saskatchewan Prairie Straightaway with Northstar Afterburner J-600!
  const jet = vehicleById('northstar-j600')!;
  const r600 = await simulateHeadless(jet, 99, { biomeId: 'prairie', tierId: 600, mode: 'classic', maxSeconds: 65 });
  console.log(`TRAP 600 · J-600 Prairie| radar=${r600.final.radarKmh?.toFixed(1)} km/h peak=${r600.final.peakSpeedKmh.toFixed(1)} km/h E=${((r600.final.impactEnergyJ ?? 0) / 1e6).toFixed(2)} MJ -> ${r600.final.verdict}`);
}

console.log('\n=== 3. INTERACTIVE BRAKING ZONE (0-300-0) & KEYBOARD STEERING TEST ===');
{
  const valk = vehicleById('nordik-valkyrie')!;
  const rBrake = await simulateHeadless(valk, 42, {
    biomeId: 'shield',
    tierId: 300,
    mode: 'braking',
    controlFn: (s) => {
      if (s.radarKmh !== null) {
        return { throttle: 0, brake: 1, boost: false, jakeBrake: true }; // slam brakes + airbrake after radar!
      }
      return { throttle: 1, brake: 0, boost: true, steer: s.t > 2 && s.t < 2.8 ? -0.4 : 0 };
    },
  });
  console.log(
    `BRAKING 300 · Valkyrie  | radar=${rBrake.final.radarKmh?.toFixed(1)} km/h ` +
      `stopMargin=${rBrake.final.stopMarginM?.toFixed(1) ?? '—'} m brakeDist=${rBrake.final.brakingDistM?.toFixed(1) ?? '—'} m ` +
      `rotor=${rBrake.final.rotorTempC.toFixed(0)}°C -> ${rBrake.final.verdict}`,
  );
}

console.log('\n=== 4. BIT-EXACT DETERMINISM CHECK ===');
{
  const v = VEHICLES[7]; // Valkyrie
  const a = await simulateHeadless(v, 1337, { biomeId: 'prairie', tierId: 400, mode: 'classic' });
  const b = await simulateHeadless(v, 1337, { biomeId: 'prairie', tierId: 400, mode: 'classic' });
  const same =
    a.final.tick === b.final.tick &&
    a.final.chassisPos.every((val, i) => val === b.final.chassisPos[i]) &&
    a.final.radarKmh === b.final.radarKmh;
  console.log(`determinism: ${same ? 'PASS' : 'FAIL'} (ticks=${a.final.tick}, radar=${a.final.radarKmh?.toFixed(2)} km/h)`);
  if (!same) process.exit(1);
}

// Verify JoltSimulation interactive replay matches original run
{
  const Jolt = await initPhysics();
  const v = vehicleById('hokkaido-blizzard')!;
  const cfg = { vehicle: v, tuning: defaultTuningFor(v), biomeId: 'coquihalla' as const, tierId: 200 as const, mode: 'breakthrough' as const, seed: 55 };
  const s1 = new JoltSimulation(Jolt, cfg);
  for (let i = 0; i < 600; i++) {
    s1.stepFixed({
      throttle: 1,
      brake: i > 450 ? 0.8 : 0,
      steer: i > 150 && i < 260 ? -0.5 : i > 260 && i < 350 ? 0.5 : 0,
      handbrake: false,
      boost: false,
      jakeBrake: false,
      shiftUpEdge: false,
      shiftDownEdge: false,
      absOn: true,
      assistMode: 'street',
      isAnalog: false,
    });
  }
  const snap1 = s1.snapshot();
  const log = [...s1.getInputLog()];
  s1.dispose();

  const s2 = new JoltSimulation(Jolt, cfg, log);
  for (let i = 0; i < 600; i++) {
    s2.stepFixed({
      throttle: 0, brake: 0, steer: 0, handbrake: false, boost: false, jakeBrake: false,
      shiftUpEdge: false, shiftDownEdge: false, absOn: true, assistMode: 'street', isAnalog: false,
    });
  }
  const snap2 = s2.snapshot();
  s2.dispose();
  const replaySame = snap1.chassisPos.every((val, i) => Math.abs(val - snap2.chassisPos[i]) < 1e-6);
  console.log(`input-stream replay: ${replaySame ? 'PASS' : 'FAIL'} (${log.length} delta entries, end z=${snap1.chassisPos[2].toFixed(2)} m)`);
  if (!replaySame) process.exit(1);
}
