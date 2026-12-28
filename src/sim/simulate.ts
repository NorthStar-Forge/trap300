import RAPIER from '@dimforge/rapier3d-deterministic-compat';
import {
  BARRIER, BARRIER_X, DT, G, MAX_SIM_SECONDS, POST_IMPACT_SECONDS, RADAR_X,
  RECORD_EVERY, ROAD_LENGTH, ROAD_WIDTH, START_X, TRAP_ENERGY,
} from './constants.ts';
import { makeRng, range } from './rng.ts';
import type { VehicleSpec } from './vehicles.ts';

let ready: Promise<void> | null = null;
export const initPhysics = () => (ready ??= RAPIER.init());

export type Surface = 'dry' | 'wet' | 'snow';
export interface Conditions {
  tempC: number;
  airDensity: number;
  windMs: number; // + tailwind, − headwind
  surface: Surface;
  surfaceGrip: number;
}

export type Verdict = 'BROKE IT' | 'BRUTE FORCE' | 'CLOCKED, BOUNCED' | 'DENIED' | 'DNF';

export interface Frame {
  t: number;
  speedKmh: number;
  p: [number, number, number];
  q: [number, number, number, number];
  wheelRot: number[];
  wheelSusp: number[];
  chunks?: Float32Array; // [x,y,z,qx,qy,qz,qw] per chunk, only after impact
}

export interface RunResult {
  vehicleId: string;
  seed: number;
  conditions: Conditions;
  radarKmh: number | null;
  impactKmh: number | null;
  impactEnergyJ: number | null;
  broke: boolean;
  verdict: Verdict;
  radarTime: number | null;
  impactTime: number | null;
  endTime: number;
  frames: Frame[];
  chunkHalf: [number, number, number];
  chunkStart: Float32Array;
}

export function rollConditions(seed: number): Conditions {
  const rng = makeRng(seed ^ 0x9e3779b9);
  const tempC = Math.round(range(rng, -28, 22));
  const airDensity = 101325 / (287.05 * (tempC + 273.15));
  const windMs = Math.round(range(rng, -9, 9) * 10) / 10;
  const r = rng();
  const surface: Surface = tempC <= 0 ? (r < 0.55 ? 'dry' : 'snow') : r < 0.7 ? 'dry' : 'wet';
  const surfaceGrip = surface === 'dry' ? 1 : surface === 'wet' ? 0.75 : 0.45;
  return { tempC, airDensity, windMs, surface, surfaceGrip };
}

export function verdictFor(broke: boolean, radarKmh: number | null, reached: boolean): Verdict {
  if (!reached) return 'DNF';
  const clocked = (radarKmh ?? 0) >= 300;
  if (broke && clocked) return 'BROKE IT';
  if (broke) return 'BRUTE FORCE';
  if (clocked) return 'CLOCKED, BOUNCED';
  return 'DENIED';
}

export async function simulate(spec: VehicleSpec, seed: number): Promise<RunResult> {
  await initPhysics();
  const rng = makeRng(seed);
  const cond = rollConditions(seed);
  const world = new RAPIER.World({ x: 0, y: -G, z: 0 });
  world.timestep = DT;

  // --- Road (fixed) ---
  const road = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
  world.createCollider(
    RAPIER.ColliderDesc.cuboid(ROAD_LENGTH / 2, 0.5, ROAD_WIDTH * 4).setTranslation(ROAD_LENGTH / 2 - 100, -0.5, 0).setFriction(1),
    road,
  );

  // --- Barrier chunks (fixed until broken) ---
  const cw = BARRIER.width / BARRIER.cols;
  const ch = BARRIER.height / BARRIER.rows;
  const chunkHalf: [number, number, number] = [BARRIER.thickness / 2, ch / 2, cw / 2];
  const chunks: RAPIER.RigidBody[] = [];
  const chunkStart = new Float32Array(BARRIER.cols * BARRIER.rows * 7);
  for (let r = 0; r < BARRIER.rows; r++) {
    for (let c = 0; c < BARRIER.cols; c++) {
      const x = BARRIER_X + BARRIER.thickness / 2;
      const y = ch / 2 + r * ch;
      const z = -BARRIER.width / 2 + cw / 2 + c * cw;
      const body = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(x, y, z).setCcdEnabled(true));
      world.createCollider(RAPIER.ColliderDesc.cuboid(...chunkHalf).setMass(BARRIER.chunkMass).setFriction(0.6), body);
      chunkStart.set([x, y, z, 0, 0, 0, 1], chunks.length * 7);
      chunks.push(body);
    }
  }

  // --- Chassis ---
  const { length: L, width: W, height: H, mass: m } = spec;
  const startY = spec.wheelRadius + 0.45 + H / 2;
  const chassis = world.createRigidBody(
    RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(START_X, startY, -ROAD_WIDTH / 4)
      .setCcdEnabled(true)
      .setCanSleep(false)
      .setAdditionalMassProperties(
        m,
        { x: 0, y: -spec.comDrop, z: 0 },
        { x: (m / 12) * (W * W + H * H), y: (m / 12) * (L * L + W * W), z: (m / 12) * (L * L + H * H) },
        { x: 0, y: 0, z: 0, w: 1 },
      ),
  );
  world.createCollider(RAPIER.ColliderDesc.cuboid(L / 2, H / 2, W / 2).setDensity(0).setFriction(0.5).setRestitution(0.05), chassis);

  // --- Raycast vehicle (suspension + tyres) ---
  const vehicle = world.createVehicleController(chassis);
  const nWheels = spec.axles.length * 2;
  const stiffness = 30;
  const crit = 2 * Math.sqrt(stiffness);
  const wheelY = -H / 2 + spec.wheelRadius * 0.8;
  const driven: number[] = [];
  spec.axles.forEach((ax, ai) => {
    for (const side of [-1, 1]) {
      const i = vehicle.numWheels();
      vehicle.addWheel({ x: ax, y: wheelY, z: side * (W / 2 - 0.15) }, { x: 0, y: -1, z: 0 }, { x: 0, y: 0, z: 1 }, 0.3, spec.wheelRadius);
      vehicle.setWheelSuspensionStiffness(i, stiffness);
      vehicle.setWheelSuspensionCompression(i, 0.3 * crit);
      vehicle.setWheelSuspensionRelaxation(i, 0.45 * crit);
      vehicle.setWheelMaxSuspensionTravel(i, 0.25);
      vehicle.setWheelMaxSuspensionForce(i, (m * G * 4) / nWheels);
      vehicle.setWheelFrictionSlip(i, spec.grip * cond.surfaceGrip);
      vehicle.setWheelSideFrictionStiffness(i, 1);
      if (spec.drivenAxles.includes(ai)) driven.push(i);
    }
  });

  const frames: Frame[] = [];
  let t = 0;
  let step = 0;
  let radarKmh: number | null = null;
  let radarTime: number | null = null;
  let impactKmh: number | null = null;
  let impactEnergyJ: number | null = null;
  let impactTime: number | null = null;
  let broke = false;
  let reached = false;
  let stalledFor = 0;
  const eta = 0.85; // drivetrain efficiency
  const govMs = spec.governorKmh / 3.6;

  const record = () => {
    const p = chassis.translation();
    const q = chassis.rotation();
    const v = chassis.linvel();
    const f: Frame = {
      t,
      speedKmh: Math.hypot(v.x, v.y, v.z) * 3.6,
      p: [p.x, p.y, p.z],
      q: [q.x, q.y, q.z, q.w],
      wheelRot: [],
      wheelSusp: [],
    };
    for (let i = 0; i < nWheels; i++) {
      f.wheelRot.push(vehicle.wheelRotation(i) ?? 0);
      f.wheelSusp.push(vehicle.wheelSuspensionLength(i) ?? 0.3);
    }
    if (impactTime !== null) {
      const arr = new Float32Array(chunks.length * 7);
      chunks.forEach((b, k) => {
        const cp = b.translation();
        const cq = b.rotation();
        arr.set([cp.x, cp.y, cp.z, cq.x, cq.y, cq.z, cq.w], k * 7);
      });
      f.chunks = arr;
    }
    frames.push(f);
  };

  while (t < MAX_SIM_SECONDS) {
    const v = chassis.linvel();
    const vx = v.x;
    const pos = chassis.translation();
    const front = pos.x + L / 2;

    // Powertrain: force limited by torque at low speed, by power at high speed, cut at governor.
    let force = 0;
    if (impactTime === null) {
      force = Math.min(spec.peakForce, (spec.powerKW * 1000 * eta) / Math.max(vx, 1));
      force *= Math.min(1, Math.max(0, (govMs - vx) / 1.5));
    }
    const brake = impactTime !== null ? (m * G * 0.8 * DT) / nWheels : 0; // driver stomps the brakes after impact
    for (let i = 0; i < nWheels; i++) {
      vehicle.setWheelEngineForce(i, driven.includes(i) ? force / driven.length : 0);
      vehicle.setWheelBrake(i, brake);
    }

    // Aero drag (relative to wind) + rolling resistance
    const vAir = vx - cond.windMs;
    const drag = 0.5 * cond.airDensity * spec.cdA * vAir * Math.abs(vAir);
    const roll = vx > 0.1 ? spec.crr * m * G : 0;
    chassis.resetForces(true);
    chassis.addForce({ x: -(drag + roll), y: 0, z: 0 }, true);

    // Radar gantry
    if (radarKmh === null && front >= RADAR_X) {
      radarKmh = Math.hypot(v.x, v.y, v.z) * 3.6;
      radarTime = t;
    }

    // The Trap: does the vehicle's kinetic energy exceed the barrier's rating?
    if (impactTime === null && front + vx * DT >= BARRIER_X - 0.05) {
      reached = true;
      const speed = Math.hypot(v.x, v.y, v.z);
      const ke = 0.5 * m * speed * speed;
      impactKmh = speed * 3.6;
      impactEnergyJ = ke;
      impactTime = t;
      if (ke > TRAP_ENERGY) {
        broke = true;
        const keep = Math.sqrt((ke - TRAP_ENERGY) / ke);
        chassis.setLinvel({ x: v.x * keep, y: v.y, z: v.z * keep }, true);
        const vOut = vx * keep;
        for (const b of chunks) {
          b.setBodyType(RAPIER.RigidBodyType.Dynamic, true);
          const bp = b.translation();
          const inPath = Math.abs(bp.z - pos.z) < W / 2 + 1.5 && bp.y < H + 1 ? 1 : 0.35;
          b.setLinvel({
            x: vOut * inPath * range(rng, 0.9, 1.35),
            y: range(rng, 1, 6) * inPath,
            z: (bp.z - pos.z) * range(rng, 0.5, 2.5),
          }, true);
          b.setAngvel({ x: range(rng, -8, 8), y: range(rng, -8, 8), z: range(rng, -8, 8) }, true);
        }
      }
    }

    vehicle.updateVehicle(DT, RAPIER.QueryFilterFlags.EXCLUDE_DYNAMIC);
    world.step();
    t += DT;
    step++;
    if (step % RECORD_EVERY === 0) record();

    if (impactTime !== null && t - impactTime > POST_IMPACT_SECONDS) break;
    if (chassis.translation().y < -10) break;
    if (impactTime === null && t > 5 && vx < 0.5) {
      stalledFor += DT;
      if (stalledFor > 3) break;
    }
  }

  const result: RunResult = {
    vehicleId: spec.id,
    seed,
    conditions: cond,
    radarKmh,
    impactKmh,
    impactEnergyJ,
    broke,
    verdict: verdictFor(broke, radarKmh, reached),
    radarTime,
    impactTime,
    endTime: t,
    frames,
    chunkHalf,
    chunkStart,
  };
  world.free();
  return result;
}
