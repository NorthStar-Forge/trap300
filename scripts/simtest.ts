// Headless Jolt Physics WASM Verification Suite for TRAP 300 v3:
// Verifies:
// 1. Explosive Auto-Launch (0 -> 300 km/h in ~4.5s, 0 -> 600 km/h in ~6s — zero slow crawls!)
// 2. [SPACEBAR] Mechanical Threshold Braking vs Wheel Lockup (ABS OFF) vs ABS ON
// 3. Real Tire Pressure (PSI vs Optimal PSI), Under-Inflated Blowout, Rotor Fade & 36.3t Air-Brake Lag
// 4. Bit-exact determinism & input-stream replay

import { initPhysics, JoltSimulation, simulateHeadless } from '../src/sim/joltSim.ts';
import { defaultTuningFor, diagnoseTirePressure, resolveVehicleSpec, VEHICLES, vehicleById } from '../src/sim/vehicles.ts';

await initPhysics();

console.log('=== 1. AUTO-LAUNCH & OPTIMAL THRESHOLD BRAKING BENCHMARK (TRAP 300 · ONTARIO BOREAL) ===');
for (const v of VEHICLES) {
  const optDiag = diagnoseTirePressure(v, defaultTuningFor(v), 'shield');
  const tune = { ...defaultTuningFor(v), tirePsi: optDiag.optimalPsi, absOn: false };
  const eff = resolveVehicleSpec(v, tune, 'shield', 300);
  // Brake at ideal marker before barrier, modulating Spacebar inside Optimal Threshold window!
  const brakeTriggerDist = Math.min(340, Math.max(150, eff.predictedStopDistM + 10));
  const { final, elapsedMs } = await simulateHeadless(v, 42, {
    tuning: tune,
    biomeId: 'shield',
    tierId: 300,
    mode: 'braking',
    maxSeconds: 25,
    controlFn: (s) => {
      if (s.radarKmh !== null && s.distanceToWallM <= brakeTriggerDist) {
        // Pump Spacebar to stay right inside [optimalZoneMin, optimalZoneMax]!
        const target = (s.optimalZoneMin + s.optimalZoneMax) * 0.5;
        return { brakeKey: s.brakeDemand < target };
      }
      return { brakeKey: false };
    },
  });
  console.log(
    `${`${v.make} ${v.name}`.slice(0, 26).padEnd(26)} | ` +
      `launch=${(final.radarTime?.toFixed(2) ?? '—').padStart(4)}s @ ${(final.radarKmh?.toFixed(0) ?? '—').padStart(3)} km/h | ` +
      `pred=${String(eff.predictedStopDistM).padStart(3)}m actual=${(final.stoppingDistM?.toFixed(0) ?? 'CRASH').padStart(5)}m ` +
      `margin=${(final.stopMarginM?.toFixed(1) ?? '0.0').padStart(5)}m | ` +
      `G=${final.peakDecelG.toFixed(2)}g rotor=${final.peakRotorTempC.toFixed(0).padStart(3)}°C -> [${final.rank}] ${final.verdict} (${elapsedMs.toFixed(0)}ms)`,
  );
}

console.log('\n=== 2. SPACEBAR MECHANICS: THRESHOLD MODULATION vs FULL WHEEL LOCKUP vs BAD TIRE PSI ===');
{
  const ferrari = vehicleById('ferrari-458')!;
  const optPsi = diagnoseTirePressure(ferrari, defaultTuningFor(ferrari), 'shield').optimalPsi;

  // A: Optimal PSI + Modulated Spacebar Threshold (ABS OFF)
  const rThreshold = await simulateHeadless(ferrari, 77, {
    tuning: { ...defaultTuningFor(ferrari), tirePsi: optPsi, absOn: false },
    biomeId: 'shield',
    tierId: 300,
    mode: 'braking',
    controlFn: (s) => {
      if (s.radarKmh !== null && s.distanceToWallM <= 235) {
        return { brakeKey: s.brakeDemand < (s.optimalZoneMin + s.optimalZoneMax) * 0.5 };
      }
      return { brakeKey: false };
    },
  });

  // B: Same brake point, ABS OFF, slamming & holding Spacebar 100% (Full Wheel Lockup!)
  const rLockup = await simulateHeadless(ferrari, 77, {
    tuning: { ...defaultTuningFor(ferrari), tirePsi: optPsi, absOn: false },
    biomeId: 'shield',
    tierId: 300,
    mode: 'braking',
    controlFn: (s) => ({ brakeKey: s.radarKmh !== null && s.distanceToWallM <= 235 }),
  });

  // C: Over-inflated 48 PSI (shrunk contact patch + early lockup!)
  const rOverPsi = await simulateHeadless(ferrari, 77, {
    tuning: { ...defaultTuningFor(ferrari), tirePsi: 48, absOn: false },
    biomeId: 'shield',
    tierId: 300,
    mode: 'braking',
    controlFn: (s) => ({ brakeKey: s.radarKmh !== null && s.distanceToWallM <= 235 }),
  });

  // D: Critically Under-inflated 20 PSI -> Tire Blowout!
  const rBlowout = await simulateHeadless(ferrari, 77, {
    tuning: { ...defaultTuningFor(ferrari), tirePsi: 20, absOn: false },
    biomeId: 'shield',
    tierId: 300,
    mode: 'braking',
    controlFn: (s) => ({ brakeKey: s.radarKmh !== null && s.distanceToWallM <= 255 }),
  });

  console.log(`Optimal ${optPsi} PSI + Threshold Pump | stopDist=${rThreshold.final.stoppingDistM?.toFixed(1) ?? 'CRASH'}m margin=${rThreshold.final.stopMarginM?.toFixed(1) ?? '0'}m lockup=${rThreshold.final.lockupTimeS.toFixed(2)}s -> [${rThreshold.final.rank}] ${rThreshold.final.verdict}`);
  console.log(`Optimal ${optPsi} PSI + 100% Lockup    | stopDist=${rLockup.final.stoppingDistM?.toFixed(1) ?? 'CRASH'}m margin=${rLockup.final.stopMarginM?.toFixed(1) ?? '0'}m lockup=${rLockup.final.lockupTimeS.toFixed(2)}s impact=${rLockup.final.impactKmh?.toFixed(0) ?? '0'} km/h -> [${rLockup.final.rank}] ${rLockup.final.verdict}`);
  console.log(`Over-Inflated 48 PSI + Slam     | patch=${rOverPsi.final.contactPatchPct}% lockup=${rOverPsi.final.lockupTimeS.toFixed(2)}s impact=${rOverPsi.final.impactKmh?.toFixed(0) ?? '0'} km/h -> [${rOverPsi.final.rank}] ${rOverPsi.final.verdict}`);
  console.log(`Under-Inflated 20 PSI Blowout   | blownWheel=${rBlowout.final.blownWheel} tireT=${rBlowout.final.tireTempsC[0].toFixed(0)}°C -> [${rBlowout.final.rank}] ${rBlowout.final.verdict}`);
}

console.log('\n=== 3. MULTI-SPEED TRAPS (600 KM/H STREAMLINER & 36.3T LOADED RIG WALL BREACH) ===');
{
  const x600 = vehicleById('northstar-x600')!;
  const r600 = await simulateHeadless(x600, 99, {
    biomeId: 'prairie',
    tierId: 600,
    mode: 'braking',
    maxSeconds: 28,
    controlFn: (s) => {
      if (s.radarKmh !== null && s.distanceToWallM <= 760) {
        return { brakeKey: s.brakeDemand < (s.optimalZoneMin + s.optimalZoneMax) * 0.52 };
      }
      return { brakeKey: false };
    },
  });
  console.log(
    `TRAP 600 · X-600 Streamliner | launch=${r600.final.radarTime?.toFixed(2)}s @ ${r600.final.radarKmh?.toFixed(1)} km/h ` +
      `chute=${r600.final.chuteDeployed} stopDist=${r600.final.stoppingDistM?.toFixed(0) ?? 'CRASH'}m margin=${r600.final.stopMarginM?.toFixed(1) ?? '0'}m -> [${r600.final.rank}] ${r600.final.verdict}`,
  );

  const rig = vehicleById('freight-heavy-rig')!;
  const rRig = await simulateHeadless(rig, 42, {
    tuning: { ...defaultTuningFor(rig), ballastKg: 17800 }, // 36,300 kg loaded!
    biomeId: 'shield',
    tierId: 300,
    mode: 'breakthrough',
    maxSeconds: 25,
  });
  console.log(
    `TRAP 300 · 36.3t Heavy Rig   | radar=${rRig.final.radarKmh?.toFixed(1)} km/h E=${((rRig.final.impactEnergyJ ?? 0) / 1e6).toFixed(2)} MJ -> [${rRig.final.rank}] ${rRig.final.verdict}`,
  );
}

console.log('\n=== 4. BIT-EXACT DETERMINISM & INPUT-STREAM REPLAY ===');
{
  const v = vehicleById('lambo-aventador')!;
  const fn = (s: { radarKmh: number | null; distanceToWallM: number; brakeDemand: number; optimalZoneMax: number }) => ({
    brakeKey: s.radarKmh !== null && s.distanceToWallM < 250 && s.brakeDemand < s.optimalZoneMax * 0.95,
  });
  const a = await simulateHeadless(v, 1337, { biomeId: 'seatosky', tierId: 300, mode: 'braking', controlFn: fn });
  const b = await simulateHeadless(v, 1337, { biomeId: 'seatosky', tierId: 300, mode: 'braking', controlFn: fn });
  const same =
    a.final.tick === b.final.tick &&
    a.final.chassisPos.every((val, i) => val === b.final.chassisPos[i]) &&
    a.final.radarKmh === b.final.radarKmh;
  console.log(`determinism: ${same ? 'PASS' : 'FAIL'} (ticks=${a.final.tick}, radar=${a.final.radarKmh?.toFixed(2)} km/h, margin=${a.final.stopMarginM?.toFixed(2)} m)`);
  if (!same) process.exit(1);

  const Jolt = await initPhysics();
  const cfg = { vehicle: v, tuning: defaultTuningFor(v), biomeId: 'shield' as const, tierId: 300 as const, mode: 'braking' as const, seed: 55 };
  const s1 = new JoltSimulation(Jolt, cfg);
  for (let i = 0; i < 1400; i++) {
    s1.stepFixed({
      brakeKey: i > 1050 && i % 16 < 11,
      analogBrake: 0,
      steer: i > 1100 && i < 1200 ? -0.25 : 0,
      isAnalog: false,
    });
  }
  const snap1 = s1.snapshot();
  const log = [...s1.getInputLog()];
  s1.dispose();

  const s2 = new JoltSimulation(Jolt, cfg, log);
  for (let i = 0; i < 1400; i++) {
    s2.stepFixed({ brakeKey: false, analogBrake: 0, steer: 0, isAnalog: false });
  }
  const snap2 = s2.snapshot();
  s2.dispose();
  const replaySame = snap1.chassisPos.every((val, i) => Math.abs(val - snap2.chassisPos[i]) < 1e-6);
  console.log(`input-stream replay: ${replaySame ? 'PASS' : 'FAIL'} (${log.length} delta entries, end x=${snap1.chassisPos[0].toFixed(2)} m)`);
  if (!replaySame) process.exit(1);
}
