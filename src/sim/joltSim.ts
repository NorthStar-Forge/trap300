// Real-time 240 Hz Jolt Physics WASM + 480 Hz Wheel/Brake/Thermal/Aero Simulation Engine.
// Supports interactive keyboard/gamepad driving, Auto-Launch classic mode, Braking Zone (0-X-0),
// Corridor Run with drafting & Canadian hazards, multi-speed Traps (200-600 km/h),
// and compact deterministic input-stream replays.

import initJolt from 'jolt-physics/wasm-compat';
import type JoltNamespace from 'jolt-physics';
import {
  BARRIER, BIOMES, DT, G, INNER_SUBSTEPS, POST_IMPACT_SECONDS, ROAD_WIDTH,
  SHOULDER_WIDTH, START_X, TRAP_TIERS,
  type BiomeId, type BiomeSpec, type GameMode, type Surface, type TrapTier, type TrapTierId,
} from './constants.ts';
import { InputShaper, type RawControls, type ShapedControls } from './inputShaper.ts';
import { atan2Det, clamp, cosDet, expNegDet, lerp, moveToward, PI, sinDet } from './math.ts';
import { makeRng, range } from './rng.ts';
import {
  defaultTuningFor, resolveVehicleSpec,
  type EffectiveVehicleSpec, type TuningConfig, type VehicleSpec,
} from './vehicles.ts';

export type JoltAPI = typeof JoltNamespace;

let joltPromise: Promise<JoltAPI> | null = null;
export function initPhysics(): Promise<JoltAPI> {
  if (!joltPromise) {
    joltPromise = initJolt() as unknown as Promise<JoltAPI>;
  }
  return joltPromise;
}

export interface Conditions {
  biomeId: BiomeId;
  tempC: number;
  airDensity: number; // kg/m^3 (altitude + temperature accurate!)
  windMs: number; // + tailwind, - headwind along X
  crosswindMs: number; // lateral Z gust
  surface: Surface;
  surfaceGrip: number;
  wetness: number; // 0..1 standing water / sheen
  coldSoakFactor: number; // EV cold-soak penalty in Arctic, NA cold air boost
}

export type Verdict =
  | 'BROKE IT'
  | 'BRUTE FORCE'
  | 'CLOCKED, BOUNCED'
  | 'DENIED'
  | 'STOPPED ON A DIME'
  | 'SAFE STOP'
  | 'TOO SLOW AT RADAR'
  | 'OVERSHOT CLIFF'
  | 'WRECKED'
  | 'DNF';

export interface TrafficAgentState {
  id: number;
  kind: 'sedan' | 'pickup' | 'semi';
  x: number;
  y: number;
  z: number;
  vx: number;
  length: number;
  width: number;
  height: number;
  color: number;
  hit: boolean;
}

export interface BlackIcePatch {
  xStart: number;
  xEnd: number;
  zCenter: number;
  halfWidth: number;
}

export interface MooseHazard {
  active: boolean;
  triggerX: number;
  x: number;
  z: number;
  vz: number;
  hit: boolean;
}

export interface DetachedPartState {
  kind: 'hood' | 'bumper' | 'wing';
  p: [number, number, number];
  q: [number, number, number, number];
  active: boolean;
}

export interface ImpactEvent {
  impulse: number;
  localPoint: [number, number, number];
  localNormal: [number, number, number];
  worldPoint: [number, number, number];
}

export interface TelemetrySnapshot {
  t: number;
  tick: number;
  finished: boolean;
  verdict: Verdict | null;
  speedKmh: number;
  peakSpeedKmh: number;
  rpm: number;
  redlineRpm: number;
  gear: number; // -1=R, 0=N, 1..N
  throttle: number;
  brake: number;
  steer: number;
  handbrake: number;
  absActive: boolean;
  absOn: boolean;
  tcsActive: boolean;
  escActive: boolean;
  assistMode: 'street' | 'sport' | 'off';
  airBrakeDeploy: number; // 0..1
  chuteDeployed: boolean;
  drsActive: boolean;
  boostActive: boolean;
  jakeActive: boolean;
  draftingFactor: number; // 0..0.55
  hydroplaning: number; // 0..1
  onShoulder: boolean;
  onBlackIce: boolean;
  blownWheel: number; // -1 or wheel index
  rotorTempC: number; // front brake rotor temperature
  brakeFadeFactor: number; // 0.35..1.0
  tireTempC: number;
  longG: number;
  latG: number;
  downforceN: number; // negative = lift, positive = downforce
  chassisPos: [number, number, number];
  chassisQuat: [number, number, number, number];
  wheelSusp: number[];
  wheelRot: number[];
  wheelSteer: number[];
  wheelSlip: number[];
  radarKmh: number | null;
  radarTime: number | null;
  impactKmh: number | null;
  impactEnergyJ: number | null;
  impactTime: number | null;
  brokeBarrier: boolean;
  stopMarginM: number | null; // Braking Zone margin before stop line
  brakingDistM: number | null;
  distanceToTrapM: number;
  barrierActive: boolean;
  chunkTransforms: Float32Array; // 28 * 7 [x,y,z,qx,qy,qz,qw]
  detachedParts: DetachedPartState[];
  traffic: TrafficAgentState[];
  moose: MooseHazard | null;
  damageLevel: number; // 0..1
  newImpacts: ImpactEvent[];
}

export interface InputLogEntry {
  tick: number;
  t: number; // u8 0..255
  b: number; // u8 0..255
  s: number; // i16 -32767..32767
  f: number; // bitmask flags
}

export interface RunConfig {
  vehicle: VehicleSpec;
  tuning: TuningConfig;
  biomeId: BiomeId;
  tierId: TrapTierId;
  mode: GameMode;
  seed: number;
  forcedSurface?: Surface;
  forcedWindMs?: number;
}

export function rollConditions(biomeId: BiomeId, seed: number, forcedSurface?: Surface, forcedWindMs?: number): Conditions {
  const biome: BiomeSpec = BIOMES[biomeId];
  const rng = makeRng((seed ^ 0x9e3779b9) >>> 0);
  const tempC = Math.round(range(rng, biome.tempRangeC[0], biome.tempRangeC[1]));
  // Barometric altitude pressure (Pa) + ideal gas air density
  const pressurePa = 101325 * expNegDet(biome.elevationM / 8434);
  const airDensity = pressurePa / (287.05 * (tempC + 273.15));
  const windMs = forcedWindMs !== undefined
    ? forcedWindMs
    : Math.round(range(rng, biome.windRangeMs[0], biome.windRangeMs[1]) * 10) / 10;
  const crosswindMs = Math.round(range(rng, -8, 8) * biome.crosswindScale * 10) / 10;
  const surface = forcedSurface ?? biome.defaultSurface;
  const surfaceGrip = surface === 'dry' ? 1.0 : surface === 'wet' ? 0.76 : surface === 'snow' ? 0.44 : 0.16;
  const wetness = surface === 'wet' ? Math.max(0.75, biome.wetness) : surface === 'ice' ? 0.65 : biome.wetness;
  const coldSoakFactor = tempC < -15 ? clamp(1 - (-15 - tempC) * 0.008, 0.74, 1.0) : 1.0;

  return {
    biomeId,
    tempC,
    airDensity,
    windMs,
    crosswindMs,
    surface,
    surfaceGrip,
    wetness,
    coldSoakFactor,
  };
}

function packFlags(c: RawControls): number {
  let f = 0;
  if (c.handbrake) f |= 1;
  if (c.boost) f |= 2;
  if (c.jakeBrake) f |= 4;
  if (c.shiftUpEdge) f |= 8;
  if (c.shiftDownEdge) f |= 16;
  if (c.absOn) f |= 32;
  if (c.assistMode === 'sport') f |= 64;
  else if (c.assistMode === 'off') f |= 128;
  if (c.isAnalog) f |= 256;
  return f;
}

function unpackInput(e: InputLogEntry): RawControls {
  return {
    throttle: e.t / 255,
    brake: e.b / 255,
    steer: e.s / 32767,
    handbrake: Boolean(e.f & 1),
    boost: Boolean(e.f & 2),
    jakeBrake: Boolean(e.f & 4),
    shiftUpEdge: Boolean(e.f & 8),
    shiftDownEdge: Boolean(e.f & 16),
    absOn: Boolean(e.f & 32),
    assistMode: e.f & 128 ? 'off' : e.f & 64 ? 'sport' : 'street',
    isAnalog: Boolean(e.f & 256),
  };
}

// Collision layers
const LAYER_STATIC = 0;
const LAYER_MOVING = 1;
const LAYER_BARRIER = 2;
const LAYER_DEBRIS = 3;

export class JoltSimulation {
  private Jolt: JoltAPI;
  private joltInterface: JoltNamespace.JoltInterface;
  private physicsSystem: JoltNamespace.PhysicsSystem;
  private bodyInterface: JoltNamespace.BodyInterface;
  private chassisBody: JoltNamespace.Body;
  private chassisId: JoltNamespace.BodyID;
  private vehicleConstraint: JoltNamespace.VehicleConstraint;
  private stepListener: JoltNamespace.VehicleConstraintStepListener;
  private controller: JoltNamespace.WheeledVehicleController;
  private barrierBodies: JoltNamespace.BodyID[] = [];
  private barrierBodyObjs: JoltNamespace.Body[] = [];
  private debrisBodies: { kind: 'hood' | 'bumper' | 'wing'; id: JoltNamespace.BodyID; active: boolean }[] = [];
  private staticBodyIds: JoltNamespace.BodyID[] = [];
  private ownedObjects: unknown[] = [];

  readonly config: RunConfig;
  readonly spec: EffectiveVehicleSpec;
  readonly tier: TrapTier;
  readonly biome: BiomeSpec;
  readonly conditions: Conditions;

  private rng: () => number;
  private shaper = new InputShaper();
  private inputLog: InputLogEntry[] = [];
  private lastLoggedHash = '';
  private replayLog: InputLogEntry[] | null = null;
  private replayCursor = 0;
  private replayCurrentRaw: RawControls;

  // Dynamic simulation state
  private t = 0;
  private tick = 0;
  private nWheels = 4;
  private wheelBaseRadius: number[] = [];
  private wheelMountPos: [number, number, number][] = [];
  private manualGear = 1;
  private filteredBrake = 0; // pneumatic lag for heavy semis
  private rotorTempC = 65;
  private tireTempC = 45;
  private blownWheel = -1;
  private absPulsePhase = 0;
  private airBrakeDeploy = 0;
  private chuteDeployed = false;
  private prevVx = 0;
  private prevVz = 0;
  private longG = 0;
  private latG = 0;
  private lastDownforceN = 0;
  private absActive = false;
  private tcsActive = false;
  private escActive = false;
  private draftingFactor = 0;
  private hydroplaning = 0;
  private onShoulder = false;
  private onBlackIce = false;
  private boostActive = false;
  private drsActive = false;
  private jakeActive = false;
  private lastShaped: ShapedControls = {
    throttle: 0,
    brake: 0,
    steer: 0,
    handbrake: 0,
    boost: false,
    jakeBrake: false,
    absOn: true,
    assistMode: 'street',
  };

  // Run outcome state
  private peakSpeedKmh = 0;
  private radarKmh: number | null = null;
  private radarTime: number | null = null;
  private impactKmh: number | null = null;
  private impactEnergyJ: number | null = null;
  private impactTime: number | null = null;
  private brokeBarrier = false;
  private barrierDynamic = false;
  private stopMarginM: number | null = null;
  private brakingDistM: number | null = null;
  private finished = false;
  private verdict: Verdict | null = null;
  private finishHoldTimer = 0;
  private damageLevel = 0;
  private pendingImpacts: ImpactEvent[] = [];

  // Corridor hazards
  readonly blackIcePatches: BlackIcePatch[] = [];
  private traffic: TrafficAgentState[] = [];
  private moose: MooseHazard | null = null;

  // Reusable buffers
  readonly chunkHalf: [number, number, number];
  readonly chunkStart: Float32Array;
  private chunkTransforms: Float32Array;
  private disposed = false;

  // Track peak rotor temp for telemetry/verdict
  peakRotorTempC = 65;

  constructor(Jolt: JoltAPI, config: RunConfig, replayLog?: InputLogEntry[]) {
    this.Jolt = Jolt;
    this.config = config;
    this.spec = resolveVehicleSpec(config.vehicle, config.tuning);
    this.tier = TRAP_TIERS[config.tierId];
    this.biome = BIOMES[config.biomeId];
    this.conditions = rollConditions(config.biomeId, config.seed, config.forcedSurface, config.forcedWindMs);
    this.rng = makeRng(config.seed >>> 0);
    this.replayLog = replayLog ?? null;
    this.replayCurrentRaw = {
      throttle: 0,
      brake: 0,
      steer: 0,
      handbrake: false,
      boost: false,
      jakeBrake: false,
      shiftUpEdge: false,
      shiftDownEdge: false,
      absOn: true,
      assistMode: 'street',
      isAnalog: false,
    };

    // --- Fresh JoltInterface per run (100% bit-exact determinism + clean full teardown!) ---
    const objectFilter = new Jolt.ObjectLayerPairFilterTable(4);
    objectFilter.EnableCollision(LAYER_STATIC, LAYER_MOVING);
    objectFilter.EnableCollision(LAYER_STATIC, LAYER_BARRIER);
    objectFilter.EnableCollision(LAYER_STATIC, LAYER_DEBRIS);
    objectFilter.EnableCollision(LAYER_MOVING, LAYER_MOVING);
    objectFilter.EnableCollision(LAYER_MOVING, LAYER_BARRIER);
    objectFilter.EnableCollision(LAYER_BARRIER, LAYER_BARRIER);
    objectFilter.EnableCollision(LAYER_DEBRIS, LAYER_BARRIER);
    objectFilter.DisableCollision(LAYER_MOVING, LAYER_DEBRIS);
    objectFilter.DisableCollision(LAYER_DEBRIS, LAYER_DEBRIS);

    const bpNonMoving = new Jolt.BroadPhaseLayer(0);
    const bpMoving = new Jolt.BroadPhaseLayer(1);
    const bpInterface = new Jolt.BroadPhaseLayerInterfaceTable(4, 2);
    bpInterface.MapObjectToBroadPhaseLayer(LAYER_STATIC, bpNonMoving);
    bpInterface.MapObjectToBroadPhaseLayer(LAYER_MOVING, bpMoving);
    bpInterface.MapObjectToBroadPhaseLayer(LAYER_BARRIER, bpMoving);
    bpInterface.MapObjectToBroadPhaseLayer(LAYER_DEBRIS, bpMoving);
    Jolt.destroy(bpNonMoving);
    Jolt.destroy(bpMoving);

    const objVsBpFilter = new Jolt.ObjectVsBroadPhaseLayerFilterTable(bpInterface, 2, objectFilter, 4);

    const settings = new Jolt.JoltSettings();
    settings.mMaxBodies = 512;
    settings.mMaxBodyPairs = 2048;
    settings.mMaxContactConstraints = 1024;
    settings.mObjectLayerPairFilter = objectFilter;
    settings.mBroadPhaseLayerInterface = bpInterface;
    settings.mObjectVsBroadPhaseLayerFilter = objVsBpFilter;

    this.joltInterface = new Jolt.JoltInterface(settings);
    Jolt.destroy(settings);
    this.physicsSystem = this.joltInterface.GetPhysicsSystem();
    this.bodyInterface = this.physicsSystem.GetBodyInterface();
    const grav = new Jolt.Vec3(0, -G, 0);
    this.physicsSystem.SetGravity(grav);
    Jolt.destroy(grav);

    // --- Road & Guardrails (Static) ---
    const roadLen = this.tier.roadLength + 2400;
    const roadHalfW = ROAD_WIDTH / 2 + SHOULDER_WIDTH + 60;
    this.addStaticBox(roadLen / 2 - 200, -0.5, 0, roadLen / 2, 0.5, roadHalfW, 1.0);

    // Steel highway guardrails on both edges (tall enough to contain 600 km/h scrapes cleanly!)
    const railZ = ROAD_WIDTH / 2 + SHOULDER_WIDTH + 0.55;
    this.addStaticBox(roadLen / 2 - 200, 1.8, -railZ, roadLen / 2, 1.8, 0.4, 0.35);
    this.addStaticBox(roadLen / 2 - 200, 1.8, railZ, roadLen / 2, 1.8, 0.4, 0.35);

    // --- Destructible Barrier Chunks (7 x 4 = 28 blocks) ---
    const barrierX = this.getBarrierX();
    const cw = BARRIER.width / BARRIER.cols;
    const ch = BARRIER.height / BARRIER.rows;
    this.chunkHalf = [BARRIER.thickness / 2, ch / 2, cw / 2];
    const totalChunks = BARRIER.cols * BARRIER.rows;
    this.chunkStart = new Float32Array(totalChunks * 7);
    this.chunkTransforms = new Float32Array(totalChunks * 7);

    const chunkHalfVec = new Jolt.Vec3(this.chunkHalf[0], this.chunkHalf[1], this.chunkHalf[2]);
    const chunkShape = new Jolt.BoxShape(chunkHalfVec, 0.02);
    Jolt.destroy(chunkHalfVec);
    let idx = 0;
    for (let r = 0; r < BARRIER.rows; r++) {
      for (let c = 0; c < BARRIER.cols; c++) {
        const x = barrierX + BARRIER.thickness / 2;
        const y = ch / 2 + r * ch;
        const z = -BARRIER.width / 2 + cw / 2 + c * cw;
        const pos = new Jolt.RVec3(x, y, z);
        const rot = new Jolt.Quat(0, 0, 0, 1);
        const bcs = new Jolt.BodyCreationSettings(
          chunkShape,
          pos,
          rot,
          Jolt.EMotionType_Dynamic,
          LAYER_BARRIER,
        );
        bcs.mMotionQuality = Jolt.EMotionQuality_LinearCast;
        bcs.mFriction = 0.65;
        bcs.mRestitution = 0.12;
        bcs.mOverrideMassProperties = Jolt.EOverrideMassProperties_CalculateInertia;
        bcs.mMassPropertiesOverride.mMass = BARRIER.chunkMass;
        const body = this.bodyInterface.CreateBody(bcs);
        const bid = body.GetID();
        this.bodyInterface.AddBody(bid, Jolt.EActivation_DontActivate);
        this.bodyInterface.SetMotionType(bid, Jolt.EMotionType_Kinematic, Jolt.EActivation_DontActivate);
        this.barrierBodies.push(bid);
        this.barrierBodyObjs.push(body);
        this.chunkStart.set([x, y, z, 0, 0, 0, 1], idx * 7);
        this.chunkTransforms.set([x, y, z, 0, 0, 0, 1], idx * 7);
        Jolt.destroy(pos);
        Jolt.destroy(rot);
        Jolt.destroy(bcs);
        idx++;
      }
    }

    // --- Chassis Rigid Body with Offset Center of Mass + LinearCast CCD ---
    const { length: L, width: W, height: H, effectiveMass: m } = this.spec;
    const startY = this.spec.wheelRadius + this.spec.suspMax * 0.65 + H / 2;
    const chassisHalfVec = new Jolt.Vec3(L / 2, H / 2, W / 2);
    const boxSettings = new Jolt.BoxShapeSettings(chassisHalfVec, 0.04);
    Jolt.destroy(chassisHalfVec);
    const comOffset = new Jolt.Vec3(0, -this.spec.comDrop, 0);
    const comSettings = new Jolt.OffsetCenterOfMassShapeSettings(comOffset, boxSettings);
    const shapeRes = comSettings.Create();
    const chassisShape = shapeRes.Get();
    Jolt.destroy(comOffset);

    const startPos = new Jolt.RVec3(START_X, startY, ROAD_WIDTH * 0.22);
    const startRot = new Jolt.Quat(0, 0, 0, 1);
    const chassisBCS = new Jolt.BodyCreationSettings(
      chassisShape,
      startPos,
      startRot,
      Jolt.EMotionType_Dynamic,
      LAYER_MOVING,
    );
    chassisBCS.mMotionQuality = Jolt.EMotionQuality_LinearCast;
    chassisBCS.mAllowSleeping = false;
    chassisBCS.mMaxLinearVelocity = 400;
    chassisBCS.mFriction = 0.4;
    chassisBCS.mRestitution = 0.08;
    chassisBCS.mLinearDamping = 0.0;
    chassisBCS.mAngularDamping = 0.08;
    chassisBCS.mOverrideMassProperties = Jolt.EOverrideMassProperties_CalculateInertia;
    chassisBCS.mMassPropertiesOverride.mMass = m;
    chassisBCS.mInertiaMultiplier = 1.08;

    this.chassisBody = this.bodyInterface.CreateBody(chassisBCS);
    this.chassisId = this.chassisBody.GetID();
    this.bodyInterface.AddBody(this.chassisId, Jolt.EActivation_Activate);
    Jolt.destroy(startPos);
    Jolt.destroy(startRot);
    Jolt.destroy(chassisBCS);

    // --- Jolt WheeledVehicleController + Swept Cylinder Wheels + Anti-Roll Bars ---
    const vSettings = new Jolt.VehicleConstraintSettings();
    vSettings.mUp = new Jolt.Vec3(0, 1, 0);
    vSettings.mForward = new Jolt.Vec3(1, 0, 0);
    vSettings.mMaxPitchRollAngle = (72 * PI) / 180;

    const ctrlSettings = new Jolt.WheeledVehicleControllerSettings();
    ctrlSettings.mEngine.mMaxTorque = this.spec.effectiveTorqueNm;
    ctrlSettings.mEngine.mMinRPM = Math.max(400, this.spec.idleRpm);
    ctrlSettings.mEngine.mMaxRPM = this.spec.redlineRpm;
    ctrlSettings.mEngine.mInertia = this.spec.powertrain === 'diesel' ? 1.5 : this.spec.powertrain === 'ev' ? 0.25 : 0.45;
    ctrlSettings.mEngine.mAngularDamping = 0.2;

    const tc = ctrlSettings.mEngine.mNormalizedTorque;
    tc.Clear();
    if (this.spec.powertrain === 'ev') {
      tc.AddPoint(0.0, 1.0);
      tc.AddPoint(0.45, 1.0);
      tc.AddPoint(0.75, 0.78);
      tc.AddPoint(1.0, 0.52);
    } else if (this.spec.powertrain === 'diesel') {
      tc.AddPoint(0.0, 0.85);
      tc.AddPoint(0.35, 1.0);
      tc.AddPoint(0.72, 0.96);
      tc.AddPoint(0.95, 0.78);
      tc.AddPoint(1.0, 0.5);
    } else {
      tc.AddPoint(0.0, 0.58);
      tc.AddPoint(0.28, 0.84);
      tc.AddPoint(0.58, 1.0);
      tc.AddPoint(0.86, 0.96);
      tc.AddPoint(1.0, 0.78);
    }
    tc.Sort();

    const tr = ctrlSettings.mTransmission;
    tr.mMode = this.spec.transmission === 'manual' ? Jolt.ETransmissionMode_Manual : Jolt.ETransmissionMode_Auto;
    tr.mGearRatios.clear();
    for (const g of this.spec.gearRatios) tr.mGearRatios.push_back(g);
    tr.mReverseGearRatios.clear();
    tr.mReverseGearRatios.push_back(-3.2);
    tr.mSwitchTime = this.spec.powertrain === 'ev' ? 0.04 : this.spec.powertrain === 'diesel' ? 0.14 : 0.08;
    tr.mClutchReleaseTime = 0.1;
    tr.mSwitchLatency = 0.06;
    tr.mShiftUpRPM = this.spec.shiftUpRpm;
    tr.mShiftDownRPM = this.spec.shiftDownRpm;
    tr.mClutchStrength = this.spec.effectiveMass > 10000 ? 120 : 16;

    this.nWheels = this.spec.axles.length * 2;
    const wheelMountY = -H / 2 + this.spec.wheelRadius * 0.45;
    const halfTrack = W / 2 - this.spec.wheelWidth * 0.45;
    const baseLongGrip = this.computeSurfaceTireGrip(this.conditions.surface);

    const tempDestroy: unknown[] = [];
    this.spec.axles.forEach((ax, ai) => {
      const isSteered = this.spec.steeredAxles.includes(ai);
      const isFront = ai === 0;
      const isRear = ai === this.spec.axles.length - 1;
      for (const side of [-1, 1]) {
        const ws = new Jolt.WheelSettingsWV();
        ws.mPosition = new Jolt.Vec3(ax, wheelMountY, side * halfTrack);
        ws.mSuspensionDirection = new Jolt.Vec3(0, -1, 0);
        ws.mSteeringAxis = new Jolt.Vec3(0, 1, 0);
        ws.mWheelUp = new Jolt.Vec3(0, 1, 0);
        ws.mWheelForward = new Jolt.Vec3(1, 0, 0);
        ws.mSuspensionMinLength = this.spec.suspMin;
        ws.mSuspensionMaxLength = this.spec.suspMax;
        ws.mSuspensionPreloadLength = (this.spec.suspMax - this.spec.suspMin) * 0.35;
        ws.mSuspensionSpring.mFrequency = this.spec.suspFreq;
        ws.mSuspensionSpring.mDamping = this.spec.suspDamp;
        ws.mRadius = this.spec.wheelRadius;
        ws.mWidth = this.spec.wheelWidth;
        ws.mInertia = this.spec.wheelRadius * this.spec.wheelRadius * (this.spec.effectiveMass > 10000 ? 32 : 12);
        ws.mAngularDamping = 0.12;
        ws.mMaxSteerAngle = isSteered ? (this.spec.maxSteerDeg * PI) / 180 : 0;

        const axleBias = isFront ? this.spec.brakeBias * 2 : (1 - this.spec.brakeBias) * 2 / Math.max(1, this.spec.axles.length - 1);
        ws.mMaxBrakeTorque = this.spec.maxBrakeTorqueNm * this.spec.brakeMaxMult * axleBias;
        ws.mMaxHandBrakeTorque = isRear ? this.spec.maxBrakeTorqueNm * 3.2 : 0;

        ws.mLongitudinalFriction.Clear();
        ws.mLongitudinalFriction.AddPoint(0.0, 0.0);
        ws.mLongitudinalFriction.AddPoint(0.08, baseLongGrip * 1.05);
        ws.mLongitudinalFriction.AddPoint(0.16, baseLongGrip * 1.0);
        ws.mLongitudinalFriction.AddPoint(0.45, baseLongGrip * 0.84);
        ws.mLongitudinalFriction.AddPoint(1.0, baseLongGrip * 0.72);
        ws.mLongitudinalFriction.Sort();

        ws.mLateralFriction.Clear();
        ws.mLateralFriction.AddPoint(0.0, 0.0);
        ws.mLateralFriction.AddPoint(3.0, baseLongGrip * 1.12);
        ws.mLateralFriction.AddPoint(8.0, baseLongGrip * 1.08);
        ws.mLateralFriction.AddPoint(20.0, baseLongGrip * 0.88);
        ws.mLateralFriction.AddPoint(45.0, baseLongGrip * 0.74);
        ws.mLateralFriction.Sort();

        vSettings.mWheels.push_back(ws);
        this.wheelBaseRadius.push(this.spec.wheelRadius);
        this.wheelMountPos.push([ax, wheelMountY, side * halfTrack]);
      }

      const arb = new Jolt.VehicleAntiRollBar();
      arb.mLeftWheel = ai * 2;
      arb.mRightWheel = ai * 2 + 1;
      arb.mStiffness = this.spec.antiRollStiffness;
      vSettings.mAntiRollBars.push_back(arb);
      tempDestroy.push(arb);
    });

    const nDrivenAxles = this.spec.drivenAxles.length;
    ctrlSettings.mDifferentials.clear();
    for (const ai of this.spec.drivenAxles) {
      const diff = new Jolt.VehicleDifferentialSettings();
      diff.mLeftWheel = ai * 2;
      diff.mRightWheel = ai * 2 + 1;
      diff.mDifferentialRatio = this.spec.finalDrive;
      diff.mLeftRightSplit = 0.5;
      diff.mLimitedSlipRatio = 1.4;
      diff.mEngineTorqueRatio = 1 / nDrivenAxles;
      ctrlSettings.mDifferentials.push_back(diff);
      tempDestroy.push(diff);
    }
    ctrlSettings.mDifferentialLimitedSlipRatio = 1.4;
    vSettings.mController = ctrlSettings;

    this.vehicleConstraint = new Jolt.VehicleConstraint(this.chassisBody, vSettings);
    const tester = new Jolt.VehicleCollisionTesterCastCylinder(LAYER_MOVING, 0.05);
    this.vehicleConstraint.SetVehicleCollisionTester(tester);
    this.physicsSystem.AddConstraint(this.vehicleConstraint);
    this.stepListener = new Jolt.VehicleConstraintStepListener(this.vehicleConstraint);
    this.physicsSystem.AddStepListener(this.stepListener);
    this.controller = Jolt.castObject(this.vehicleConstraint.GetController(), Jolt.WheeledVehicleController);

    for (const o of tempDestroy) Jolt.destroy(o as never);
    Jolt.destroy(vSettings);

    // Pre-allocate 3 detachable crash parts (hood, bumper, rear wing) hidden beneath road until crash
    for (const kind of ['hood', 'bumper', 'wing'] as const) {
      const dhv = new Jolt.Vec3(kind === 'hood' ? 0.65 : 0.25, kind === 'bumper' ? 0.22 : 0.07, W * 0.44);
      const ds = new Jolt.BoxShape(dhv, 0.02);
      Jolt.destroy(dhv);
      const dp = new Jolt.RVec3(0, -40, 0);
      const dq = new Jolt.Quat(0, 0, 0, 1);
      const dbcs = new Jolt.BodyCreationSettings(ds, dp, dq, Jolt.EMotionType_Dynamic, LAYER_DEBRIS);
      dbcs.mOverrideMassProperties = Jolt.EOverrideMassProperties_CalculateInertia;
      dbcs.mMassPropertiesOverride.mMass = kind === 'hood' ? 24 : 15;
      dbcs.mFriction = 0.55;
      dbcs.mRestitution = 0.25;
      const body = this.bodyInterface.CreateBody(dbcs);
      const id = body.GetID();
      this.bodyInterface.AddBody(id, Jolt.EActivation_DontActivate);
      this.bodyInterface.SetMotionType(id, Jolt.EMotionType_Kinematic, Jolt.EActivation_DontActivate);
      this.debrisBodies.push({ kind, id, active: false });
      Jolt.destroy(dp);
      Jolt.destroy(dq);
      Jolt.destroy(dbcs);
    }

    this.initCanadianHazards();

    this.physicsSystem.OptimizeBroadPhase();
    for (let i = 0; i < 10; i++) {
      this.joltInterface.Step(DT, 1);
    }
  }

  getBarrierX(): number {
    return this.config.mode === 'braking'
      ? this.tier.radarX + this.tier.brakingZoneLen
      : this.tier.barrierX;
  }

  private addStaticBox(x: number, y: number, z: number, hx: number, hy: number, hz: number, friction: number) {
    const Jolt = this.Jolt;
    const hv = new Jolt.Vec3(hx, hy, hz);
    const shape = new Jolt.BoxShape(hv, 0.02);
    Jolt.destroy(hv);
    const pos = new Jolt.RVec3(x, y, z);
    const rot = new Jolt.Quat(0, 0, 0, 1);
    const bcs = new Jolt.BodyCreationSettings(shape, pos, rot, Jolt.EMotionType_Static, LAYER_STATIC);
    bcs.mFriction = friction;
    bcs.mRestitution = 0.1;
    const body = this.bodyInterface.CreateBody(bcs);
    const id = body.GetID();
    this.bodyInterface.AddBody(id, Jolt.EActivation_DontActivate);
    this.staticBodyIds.push(id);
    Jolt.destroy(pos);
    Jolt.destroy(rot);
    Jolt.destroy(bcs);
  }

  private computeSurfaceTireGrip(surface: Surface): number {
    const t = this.spec.tire;
    if (surface === 'dry') return t.dryGrip;
    if (surface === 'wet') return t.wetGrip;
    if (surface === 'snow') return t.snowGrip;
    return t.iceGrip;
  }

  private initCanadianHazards() {
    // Black ice patches in cold biomes or Corridor Run
    if (this.conditions.tempC <= 2 || this.config.mode === 'corridor') {
      const count = this.conditions.surface === 'ice' ? 5 : this.conditions.tempC <= 0 ? 3 : 1;
      for (let i = 0; i < count; i++) {
        const xStart = range(this.rng, 320, this.tier.radarX - 350);
        this.blackIcePatches.push({
          xStart,
          xEnd: xStart + range(this.rng, 70, 160),
          zCenter: range(this.rng, -ROAD_WIDTH * 0.25, ROAD_WIDTH * 0.25),
          halfWidth: range(this.rng, 2.2, 4.2),
        });
      }
    }

    // AI Corridor Traffic (for drafting & lane weaving!)
    if (this.config.mode === 'corridor') {
      const nTraffic = Math.min(12, Math.max(5, Math.floor(this.tier.radarX / 420)));
      const palette = [0x334155, 0x991b1b, 0x1e3a5f, 0xe2e8f0, 0x14532d, 0x713f12];
      for (let i = 0; i < nTraffic; i++) {
        const kind: 'sedan' | 'pickup' | 'semi' = i % 3 === 0 ? 'semi' : i % 2 === 0 ? 'pickup' : 'sedan';
        const lane = i % 2 === 0 ? ROAD_WIDTH * 0.24 : -ROAD_WIDTH * 0.24;
        const speedKmh = kind === 'semi' ? 105 : range(this.rng, 102, 122);
        this.traffic.push({
          id: i,
          kind,
          x: 240 + i * ((this.tier.radarX - 550) / nTraffic) + range(this.rng, -40, 40),
          y: kind === 'semi' ? 1.85 : kind === 'pickup' ? 0.95 : 0.72,
          z: lane,
          vx: speedKmh / 3.6,
          length: kind === 'semi' ? 15.8 : kind === 'pickup' ? 5.6 : 4.6,
          width: kind === 'semi' ? 2.55 : kind === 'pickup' ? 2.0 : 1.82,
          height: kind === 'semi' ? 3.4 : kind === 'pickup' ? 1.6 : 1.2,
          color: palette[i % palette.length],
          hit: false,
        });
      }

      // Northern Shield / Coquihalla Moose Crossing hazard!
      if (this.config.biomeId === 'shield' || this.config.biomeId === 'coquihalla') {
        const mx = range(this.rng, 650, this.tier.radarX - 450);
        const startSide = this.rng() < 0.5 ? -1 : 1;
        this.moose = {
          active: false,
          triggerX: mx - 230,
          x: mx,
          z: startSide * (ROAD_WIDTH / 2 + 4.5),
          vz: -startSide * 4.4,
          hit: false,
        };
      }
    }
  }

  getInputLog(): InputLogEntry[] {
    return this.inputLog;
  }

  /**
   * Advances simulation by one fixed 240 Hz step (`DT`).
   */
  stepFixed(liveRaw: RawControls): void {
    if (this.disposed) return;

    // Resolve input source: Replay vs Classic Auto-Launch vs Interactive Live Controls
    const Jolt = this.Jolt;
    const pos = this.bodyInterface.GetPosition(this.chassisId);
    const vel = this.bodyInterface.GetLinearVelocity(this.chassisId);
    const angVel = this.bodyInterface.GetAngularVelocity(this.chassisId);
    const rot = this.bodyInterface.GetRotation(this.chassisId);

    const px = pos.GetX();
    const py = pos.GetY();
    const pz = pos.GetZ();
    const vx = vel.GetX();
    const vy = vel.GetY();
    const vz = vel.GetZ();

    let raw: RawControls;
    if (this.replayLog) {
      while (this.replayCursor < this.replayLog.length && this.replayLog[this.replayCursor].tick <= this.tick) {
        this.replayCurrentRaw = unpackInput(this.replayLog[this.replayCursor]);
        this.replayCursor++;
      }
      raw = this.replayCurrentRaw;
    } else if (this.config.mode === 'classic') {
      // Hands-off classic mode: AI lane-centering fights prairie crosswinds while staying full throttle!
      const laneErr = ROAD_WIDTH * 0.22 - pz;
      const autoSteer = this.impactTime === null ? clamp(laneErr * 0.09 - vz * 0.08, -0.45, 0.45) : 0;
      raw = {
        throttle: this.impactTime === null ? 1 : 0,
        brake: this.impactTime !== null ? 1 : 0,
        steer: autoSteer,
        handbrake: false,
        boost: this.impactTime === null && (this.spec.effectiveJetThrustN > 0 || this.tier.targetKmh >= 400),
        jakeBrake: false,
        shiftUpEdge: false,
        shiftDownEdge: false,
        absOn: true,
        assistMode: 'street',
        isAnalog: true,
      };
    } else {
      const tQ = Math.round(clamp(liveRaw.throttle, 0, 1) * 255);
      const bQ = Math.round(clamp(liveRaw.brake, 0, 1) * 255);
      const sQ = Math.round(clamp(liveRaw.steer, -1, 1) * 32767);
      const fQ = packFlags(liveRaw);
      const hash = `${tQ},${bQ},${sQ},${fQ}`;
      if (hash !== this.lastLoggedHash) {
        this.inputLog.push({ tick: this.tick, t: tQ, b: bQ, s: sQ, f: fQ });
        this.lastLoggedHash = hash;
      }
      // Feed exact quantized bits to live sim so compact replay is 100% bit-identical!
      raw = unpackInput({ tick: this.tick, t: tQ, b: bQ, s: sQ, f: fQ });
    }

    const qx = rot.GetX();
    const qy = rot.GetY();
    const qz = rot.GetZ();
    const qw = rot.GetW();

    // Forward & right unit vectors from chassis quaternion
    const fwdX = 1 - 2 * (qy * qy + qz * qz);
    const fwdY = 2 * (qx * qy + qw * qz);
    const fwdZ = 2 * (qx * qz - qw * qy);
    const rightX = 2 * (qx * qz + qw * qy);
    const rightZ = 1 - 2 * (qx * qx + qy * qy);

    const vForward = vx * fwdX + vy * fwdY + vz * fwdZ;
    const vLateral = vx * rightX + vz * rightZ;
    const speedMs = Math.hypot(vx, vy, vz);
    const speedKmh = speedMs * 3.6;
    if (speedKmh > this.peakSpeedKmh) this.peakSpeedKmh = speedKmh;

    const sideslipRad = speedMs > 3 ? atan2Det(vLateral, Math.max(Math.abs(vForward), 2.5)) : 0;

    // 4-Stage Deterministic Input Shaping
    const shaped = this.shaper.step(raw, speedMs, sideslipRad, DT);
    this.lastShaped = shaped;

    // Manual gear shifting
    const tr = this.controller.GetTransmission();
    if (this.spec.transmission === 'manual') {
      if (raw.shiftUpEdge) this.manualGear = Math.min(this.spec.gearRatios.length, this.manualGear + 1);
      if (raw.shiftDownEdge) this.manualGear = Math.max(-1, this.manualGear - 1);
      if (tr.GetCurrentGear() !== this.manualGear) {
        tr.Set(this.manualGear, 1.0);
      }
    }

    // --- Local Surface, Gravel Shoulder & Black Ice Detection ---
    this.onShoulder = Math.abs(pz) > ROAD_WIDTH / 2 - 0.35;
    this.onBlackIce = this.conditions.surface === 'ice';
    for (const patch of this.blackIcePatches) {
      if (px >= patch.xStart && px <= patch.xEnd && Math.abs(pz - patch.zCenter) <= patch.halfWidth) {
        this.onBlackIce = true;
        break;
      }
    }

    // NASA Horne Dynamic Hydroplaning: Vp = 6.34 * sqrt(p_kPa)
    const hydroVpKmh = 6.34 * Math.sqrt(this.spec.tire.pressureKpa);
    if (this.conditions.surface === 'wet' && speedKmh > hydroVpKmh && !this.onShoulder) {
      this.hydroplaning = clamp((speedKmh - hydroVpKmh) / (0.55 * hydroVpKmh), 0, 0.78);
    } else {
      this.hydroplaning = moveToward(this.hydroplaning, 0, 3 * DT);
    }

    // --- 480 Hz Inner Sub-Step: Braking, ABS, Pneumatic Lag, Thermal Fade & Tire Standing Wave ---
    const subDt = DT / INNER_SUBSTEPS;
    let absTriggered = false;
    const lagTau = this.spec.airBrakeLagS ?? 0.04;
    for (let s = 0; s < INNER_SUBSTEPS; s++) {
      // First-order brake actuator / semi pneumatic air-brake lag
      const alphaLag = clamp(subDt / Math.max(0.015, lagTau), 0, 1);
      this.filteredBrake += (shaped.brake - this.filteredBrake) * alphaLag;

      // ABS 15 Hz slip-threshold modulation
      this.absPulsePhase += subDt * 15 * 6.28318;
      if (shaped.absOn && this.filteredBrake > 0.25 && speedMs > 4) {
        const surfaceLimit = this.onBlackIce ? 0.22 : this.conditions.surface === 'snow' ? 0.45 : this.conditions.surface === 'wet' ? 0.72 : 0.92;
        if (this.filteredBrake > surfaceLimit) absTriggered = true;
      }

      // Brake Rotor Thermal ODE (Steel fades >540°C, Carbon-Ceramic holds >1020°C)
      // Stopping from 300-500 km/h dumps 5-13 MJ into rotors -> realistic 600-980°C orange glow!
      const brakePowerW = this.filteredBrake * this.spec.effectiveMass * G * 1.05 * speedMs * (1 - this.airBrakeDeploy * 0.25);
      const heatCap = this.spec.brakeFadeTempC > 800 ? 11500 : 8200;
      const coolW = (28 + 1.45 * speedMs) * (this.rotorTempC - Math.max(-10, this.conditions.tempC));
      this.rotorTempC = clamp(this.rotorTempC + ((brakePowerW * 0.65 - coolW) / heatCap) * subDt, Math.max(25, this.conditions.tempC + 25), 1250);
      if (this.rotorTempC > this.peakRotorTempC) this.peakRotorTempC = this.rotorTempC;

      // Tire Standing-Wave Thermal Heating above Speed Rating
      const overSpeed = Math.max(0, speedKmh - this.spec.tire.speedRatingKmh);
      const tireHeatRate = overSpeed * overSpeed * 0.014 + Math.abs(sideslipRad) * speedMs * 0.18;
      const tireCoolRate = (0.14 + 0.008 * speedMs) * (this.tireTempC - Math.max(15, this.conditions.tempC + 25));
      this.tireTempC = clamp(this.tireTempC + (tireHeatRate - tireCoolRate) * subDt, 25, 240);

      // Blowout check!
      if (this.blownWheel < 0 && this.tireTempC >= 195 && speedKmh > this.spec.tire.speedRatingKmh + 22) {
        this.blownWheel = this.rng() < 0.5 ? 0 : 1; // front left or right blowout!
        this.damageLevel = clamp(this.damageLevel + 0.25, 0, 1);
      }
    }

    this.absActive = absTriggered;
    const fadeExcess = Math.max(0, this.rotorTempC - this.spec.brakeFadeTempC);
    const brakeFadeFactor = clamp(1 - fadeExcess / 360, 0.36, 1.0);

    // Effective brake demand sent to Jolt
    let effectiveBrake = this.filteredBrake * brakeFadeFactor;
    if (absTriggered) {
      const pulse = 0.74 + 0.22 * sinDet(this.absPulsePhase);
      effectiveBrake *= pulse;
    }

    // Active Airbrake Wing & Drogue Chute
    const wantAirBrake = this.spec.activeAirBrake && ((shaped.brake > 0.35 && speedKmh > 130) || shaped.jakeBrake);
    this.airBrakeDeploy = moveToward(this.airBrakeDeploy, wantAirBrake ? 1 : 0, (wantAirBrake ? 6.5 : 3.2) * DT);
    if (this.spec.hasChute && shaped.handbrake > 0.5 && speedKmh > 240) {
      this.chuteDeployed = true;
    } else if (speedKmh < 35) {
      this.chuteDeployed = false;
    }

    // Speed governor / rev limiter taper
    const govMs = this.spec.effectiveGovernorKmh / 3.6;
    const govFactor = clamp((govMs - vForward) / 2.2, 0, 1);

    // TCS & ESC
    this.tcsActive = false;
    this.escActive = false;
    let effectiveThrottle = shaped.throttle * govFactor;
    if (this.spec.powertrain === 'ev') {
      effectiveThrottle *= this.conditions.coldSoakFactor;
    }
    if (shaped.assistMode !== 'off' && effectiveThrottle > 0.2 && speedMs > 2) {
      const gripCap = this.onBlackIce ? 0.24 : this.conditions.surface === 'snow' ? 0.52 : this.conditions.surface === 'wet' ? 0.78 : 1.0;
      const slipAllowance = shaped.assistMode === 'sport' ? 1.25 : 1.0;
      if (effectiveThrottle > gripCap * slipAllowance && this.spec.drive === 'RWD' && this.spec.effectivePowerKW > 400) {
        effectiveThrottle = gripCap * slipAllowance;
        this.tcsActive = true;
      }
    }

    // Apply Driver Controls to Jolt WheeledVehicleController
    const handbrakeInput = this.spec.hasChute && speedKmh > 240 ? 0 : shaped.handbrake;
    this.controller.SetDriverInput(effectiveThrottle, shaped.steer, effectiveBrake, handbrakeInput);

    // --- Supplementary Realistic Forces: High-Speed Power, Aerodynamics, Crosswind, Drafting, Jake Brake, Chute ---
    let fx = 0;
    let fy = 0;
    let fz = 0;
    let tx = 0;
    let ty = 0;
    let tz = 0;

    // 1. Powertrain High-Speed Supplemental Propulsion (ensures exact real-world top speeds 200-660 km/h
    //    even where Jolt's internal clutch/RPM model tapers on extreme multi-gear or jet vehicles)
    this.boostActive = shaped.boost && effectiveThrottle > 0.1 && this.impactTime === null;
    this.drsActive = this.boostActive && this.spec.activeAirBrake && speedKmh > 140;

    if (this.impactTime === null && effectiveThrottle > 0.02 && !this.chuteDeployed) {
      // Cold-air NA oxygen bonus (+15% at -38°C!) vs sea-level reference
      const coldAirPowerBonus = this.spec.powertrain === 'ice' ? clamp(this.conditions.airDensity / 1.225, 0.88, 1.18) : 1.0;
      const boostPowerMult = this.boostActive ? 1.16 : 1.0;
      const targetWheelPowerW = this.spec.effectivePowerKW * 1000 * 0.88 * coldAirPowerBonus * boostPowerMult;
      const gripFactor = this.onBlackIce ? 0.16 : this.onShoulder ? 0.55 : this.conditions.surfaceGrip * (1 - this.hydroplaning * 0.65);
      const maxTractionN = this.spec.effectiveMass * G * this.spec.tire.dryGrip * gripFactor * (this.spec.drive === 'AWD' ? 1.0 : 0.65);
      const desiredDriveN = Math.min(maxTractionN, targetWheelPowerW / Math.max(vForward, this.spec.powertrain === 'diesel' ? 4 : 10)) * effectiveThrottle;
      // Heavy diesels get smooth low-end pulling torque from 1 m/s; cars blend cleanly above 12 m/s
      const highSpeedBlend = this.spec.powertrain === 'diesel'
        ? clamp((vForward - 0.5) / 4, 0.45, 1)
        : clamp((vForward - 10) / 18, 0, 1);
      const shiftDip = tr.IsSwitchingGear() ? 0.45 : 1.0;
      const pushWeight = this.spec.powertrain === 'diesel' ? 0.92 : 0.65;
      const pushN = desiredDriveN * highSpeedBlend * pushWeight * shiftDip;
      fx += fwdX * pushN;
      fz += fwdZ * pushN;

      // Direct Jet / JATO Rocket Thrust (bypasses tire traction limit — essential for 500-660 km/h!)
      if (this.spec.effectiveJetThrustN > 0) {
        const thrustScale = (this.boostActive ? 1.25 : 0.92) * effectiveThrottle * govFactor;
        const thrustN = this.spec.effectiveJetThrustN * thrustScale;
        fx += fwdX * thrustN;
        fz += fwdZ * thrustN;
      }
    }

    // 2. Corridor Slipstream / Drafting behind AI Traffic
    this.draftingFactor = 0;
    for (const car of this.traffic) {
      const dx = car.x - px;
      const dz = Math.abs(car.z - pz);
      if (dx > car.length * 0.6 && dx < 55 && dz < car.width * 0.85 && speedMs > 20) {
        const d0 = car.kind === 'semi' ? 22 : 12;
        const maxRed = car.kind === 'semi' ? 0.5 : 0.34;
        const latFactor = 1 - (dz / (car.width * 0.85)) ** 2;
        const factor = maxRed * expNegDet((dx - car.length * 0.6) / d0) * latFactor;
        if (factor > this.draftingFactor) this.draftingFactor = factor;
      }
    }

    // 3. Quadratic Aerodynamic Drag + DRS + Active Airbrake + Drogue Chute
    const vAirX = vx - this.conditions.windMs;
    const vAirZ = vz - this.conditions.crosswindMs;
    const vAirSq = vAirX * vAirX + vAirZ * vAirZ;
    const vAir = Math.sqrt(vAirSq);
    const qDyn = 0.5 * this.conditions.airDensity * vAirSq;

    const drsDragFactor = this.drsActive ? 0.82 : 1.0;
    const airBrakeCdA = this.airBrakeDeploy * 1.18;
    const chuteCdA = this.chuteDeployed ? 6.8 : 0;
    const totalCdA = (this.spec.effectiveCdA * drsDragFactor * (1 - this.draftingFactor)) + airBrakeCdA + chuteCdA;
    if (vAir > 0.2) {
      const dragN = qDyn * totalCdA;
      fx -= (vAirX / vAir) * dragN;
      fz -= (vAirZ / vAir) * dragN;
    }

    // 4. Aerodynamic Downforce vs Positive Lift (Sedans get light at 300+ km/h; Hypercars pin down!)
    const dirtyAirFactor = 1 - this.draftingFactor * 0.35;
    const drsLiftReduction = this.drsActive ? 0.55 : 1.0;
    const effLiftCoeff = this.spec.effectiveLiftCoeff * drsLiftReduction * dirtyAirFactor;
    const airBrakeDownforceN = this.airBrakeDeploy * qDyn * 1.35;
    // Negative liftCoeff = Downforce (downward -Y); Positive liftCoeff = Upward Lift (+Y)
    const verticalAeroN = (qDyn * effLiftCoeff * this.spec.frontalArea) - airBrakeDownforceN;
    this.lastDownforceN = -verticalAeroN;
    fy += clamp(verticalAeroN, -this.spec.effectiveMass * G * 1.8, this.spec.effectiveMass * G * 0.72);

    // 5. Crosswind Lateral Force & Rollover Torque (Felt strongly on 48 m^2 Semi Trailers!)
    if (Math.abs(this.conditions.crosswindMs) > 0.5 && speedMs > 8) {
      const cwSign = this.conditions.crosswindMs > 0 ? 1 : -1;
      const cwForce = 0.5 * this.conditions.airDensity * this.spec.sideArea * 0.32 * this.conditions.crosswindMs * Math.abs(this.conditions.crosswindMs);
      fz += cwForce * 0.55;
      tx += -cwSign * Math.abs(cwForce) * this.spec.height * 0.22;
    }

    // 6. Rolling Resistance + Gravel Shoulder Asymmetric Pull + Heavy Brake Supplement
    if (speedMs > 0.2) {
      const crrMult = this.onShoulder ? 3.8 : this.conditions.surface === 'snow' ? 2.4 : 1.0;
      const rollN = this.spec.tire.crr * crrMult * this.spec.effectiveMass * G;
      fx -= (vx / speedMs) * rollN;
      fz -= (vz / speedMs) * rollN;

      // Gravel shoulder drags vehicle gently outward if straying off asphalt
      if (this.onShoulder) {
        ty += (pz > 0 ? -1 : 1) * this.spec.effectiveMass * 0.45 * clamp(speedMs / 30, 0, 1);
      }
    }

    // 7. Real Brake Deceleration Calibration & Semi Jake Brake [J]
    this.jakeActive = Boolean(this.spec.hasJakeBrake && shaped.jakeBrake && effectiveThrottle < 0.05 && vForward > 6);
    if (effectiveBrake > 0.02 && vForward > 0.4) {
      const tireBrakeMu = this.onBlackIce ? 0.14 : this.conditions.surface === 'snow' ? 0.42 : this.conditions.surface === 'wet' ? 0.74 * (1 - this.hydroplaning * 0.7) : this.spec.tire.dryGrip;
      const absEff = shaped.absOn ? 0.96 : (effectiveBrake > 0.88 ? 0.72 : 0.99); // lockup penalty when ABS off!
      const totalNormalN = this.spec.effectiveMass * G + Math.max(0, this.lastDownforceN);
      const extraBrakeN = totalNormalN * tireBrakeMu * absEff * effectiveBrake * 0.52;
      fx -= fwdX * extraBrakeN;
      fz -= fwdZ * extraBrakeN;
    }
    if (this.jakeActive) {
      const jakeN = (this.spec.effectivePowerKW * 900) / Math.max(vForward, 10);
      fx -= fwdX * jakeN;
      // On snow/ice, Stage-3 Jake brake induces authentic drive-axle jackknife yaw wobble!
      if (this.onBlackIce || this.conditions.surface === 'snow') {
        ty += sinDet(this.t * 5.2) * this.spec.effectiveMass * 0.65;
      }
    }

    // 8. Blown Tire Asymmetric Pull & Wobble
    if (this.blownWheel >= 0 && speedMs > 4) {
      const pullSide = this.blownWheel % 2 === 0 ? -1 : 1;
      const dragBlow = this.spec.effectiveMass * 1.8;
      fx -= fwdX * dragBlow;
      ty += pullSide * this.spec.effectiveMass * 1.45 * clamp(speedMs / 40, 0.2, 1.4);
    }

    // 9. ESC Yaw-Rate Stability Assist (keeps keyboard 300-600 km/h drives controllable unless OFF)
    const yawRate = angVel.GetY();
    if (shaped.assistMode !== 'off' && speedMs > 8) {
      const desiredYaw = -shaped.steer * clamp(1.3 / (1 + speedMs * 0.045), 0.06, 0.85);
      const yawErr = yawRate - desiredYaw;
      const escThresh = shaped.assistMode === 'sport' ? 0.28 : 0.1;
      if (Math.abs(yawErr) > escThresh && !this.onBlackIce) {
        const escGain = shaped.assistMode === 'sport' ? 0.65 : 1.45;
        ty -= yawErr * this.spec.effectiveMass * this.spec.length * escGain;
        this.escActive = true;
      }
    }
    // Gentle high-speed aerodynamic directional vane stability (straight-line tracking above 200 km/h)
    if (speedMs > 30 && Math.abs(sideslipRad) > 0.015 && !this.onBlackIce) {
      const aeroStab = (this.spec.style === 'jet_lsr' ? 2.4 : 0.65) * qDyn * this.spec.frontalArea * 0.14;
      ty += sideslipRad * aeroStab;
    }

    const fVec = new Jolt.Vec3(fx, fy, fz);
    const tVec = new Jolt.Vec3(tx, ty, tz);
    this.bodyInterface.AddForce(this.chassisId, fVec, Jolt.EActivation_Activate);
    this.bodyInterface.AddTorque(this.chassisId, tVec, Jolt.EActivation_Activate);
    Jolt.destroy(fVec);
    Jolt.destroy(tVec);

    // --- Corridor Traffic & Moose Updates + Collisions ---
    this.stepCorridorHazards(px, py, pz, vx, vz);

    // --- Radar Gantry Trigger ---
    const frontX = px + this.spec.length / 2;
    if (this.radarKmh === null && frontX >= this.tier.radarX) {
      this.radarKmh = speedKmh;
      this.radarTime = this.t;
    }

    // --- Barrier Impact / Braking Zone Stop Evaluation ---
    const barrierX = this.getBarrierX();
    if (this.config.mode === 'braking' && this.radarKmh !== null && this.impactTime === null && !this.finished) {
      if (speedKmh < 1.6 && frontX < barrierX) {
        this.stopMarginM = Math.max(0, barrierX - frontX);
        this.brakingDistM = Math.max(0, frontX - this.tier.radarX);
        this.finished = true;
        if (this.radarKmh < this.tier.targetKmh) {
          this.verdict = 'TOO SLOW AT RADAR';
        } else if (this.stopMarginM <= 18) {
          this.verdict = 'STOPPED ON A DIME';
        } else {
          this.verdict = 'SAFE STOP';
        }
      }
    }

    if (this.impactTime === null && frontX + Math.max(0, vx) * DT * 2.5 >= barrierX - 0.25) {
      const ke = 0.5 * this.spec.effectiveMass * speedMs * speedMs;
      this.impactKmh = speedKmh;
      this.impactEnergyJ = ke;
      this.impactTime = this.t;
      const didBreak = ke > this.tier.energyJ;
      this.brokeBarrier = didBreak;

      // Crumple damage event on front bumper/hood!
      const impactIntensity = clamp(ke / this.tier.energyJ, 0.25, 2.5);
      this.damageLevel = clamp(this.damageLevel + impactIntensity * 0.72, 0, 1);
      this.pendingImpacts.push({
        impulse: ke * 0.00015,
        localPoint: [this.spec.length * 0.48, 0, 0],
        localNormal: [-1, 0.15, 0],
        worldPoint: [frontX, py, pz],
      });

      this.fractureBarrier(didBreak, ke, px, py, pz, vx, vy, vz);
      this.detachPartsOnImpact(px, py, pz, vx, didBreak ? 1.0 : 0.65);
    }

    // Step Jolt 240 Hz!
    this.joltInterface.Step(DT, 1);

    // G-Force telemetry
    const newVel = this.bodyInterface.GetLinearVelocity(this.chassisId);
    const nvx = newVel.GetX();
    const nvz = newVel.GetZ();
    this.longG = lerp(this.longG, (nvx - this.prevVx) / (DT * G), 0.12);
    this.latG = lerp(this.latG, (nvz - this.prevVz) / (DT * G), 0.12);
    this.prevVx = nvx;
    this.prevVz = nvz;

    // Update barrier chunk & debris transforms when active
    if (this.barrierDynamic) {
      for (let k = 0; k < this.barrierBodies.length; k++) {
        const bp = this.bodyInterface.GetPosition(this.barrierBodies[k]);
        const bq = this.bodyInterface.GetRotation(this.barrierBodies[k]);
        this.chunkTransforms.set([bp.GetX(), bp.GetY(), bp.GetZ(), bq.GetX(), bq.GetY(), bq.GetZ(), bq.GetW()], k * 7);
      }
    }

    this.t += DT;
    this.tick++;

    // End-of-run verdict detection
    if (!this.finished) {
      if (this.impactTime !== null) {
        this.finishHoldTimer += DT;
        if (this.finishHoldTimer >= POST_IMPACT_SECONDS) {
          this.finished = true;
          this.verdict = this.computeVerdict();
        }
      } else if (py < -6) {
        this.finished = true;
        this.verdict = 'WRECKED';
      } else if (this.config.mode === 'classic' && this.t > 120) {
        this.finished = true;
        this.verdict = 'DNF';
      }
    }
  }

  private stepCorridorHazards(px: number, py: number, pz: number, vx: number, vz: number) {
    const L = this.spec.length;
    const W = this.spec.width;
    const Jolt = this.Jolt;

    for (const car of this.traffic) {
      car.x += car.vx * DT;
      if (!car.hit) {
        const dx = Math.abs(car.x - px);
        const dz = Math.abs(car.z - pz);
        if (dx < (car.length + L) * 0.46 && dz < (car.width + W) * 0.46) {
          car.hit = true;
          const relVx = Math.max(10, vx - car.vx);
          car.vx += relVx * 0.65;
          // Knock player speed down & apply realistic sideswipe yaw impulse
          const vSlow = new Jolt.Vec3(vx * 0.58, 1.4, vz + (pz >= car.z ? 4.5 : -4.5));
          this.bodyInterface.SetLinearVelocity(this.chassisId, vSlow);
          Jolt.destroy(vSlow);
          this.damageLevel = clamp(this.damageLevel + 0.35, 0, 1);
          this.pendingImpacts.push({
            impulse: relVx * 18,
            localPoint: [L * 0.45, 0, pz >= car.z ? -W * 0.35 : W * 0.35],
            localNormal: [-0.8, 0.1, pz >= car.z ? 0.5 : -0.5],
            worldPoint: [px + L * 0.45, py, pz],
          });
        }
      }
    }

    if (this.moose) {
      if (!this.moose.active && px >= this.moose.triggerX) {
        this.moose.active = true;
      }
      if (this.moose.active && !this.moose.hit) {
        this.moose.z += this.moose.vz * DT;
        if (Math.abs(this.moose.x - px) < L * 0.52 + 1.1 && Math.abs(this.moose.z - pz) < W * 0.52 + 0.9) {
          this.moose.hit = true;
          const vSlow = new Jolt.Vec3(vx * 0.72, 1.8, vz + this.moose.vz * 0.5);
          this.bodyInterface.SetLinearVelocity(this.chassisId, vSlow);
          Jolt.destroy(vSlow);
          this.damageLevel = clamp(this.damageLevel + 0.45, 0, 1);
          this.pendingImpacts.push({
            impulse: Math.abs(vx) * 20,
            localPoint: [L * 0.46, 0.25, 0],
            localNormal: [-0.9, 0.3, 0],
            worldPoint: [this.moose.x, py + 0.4, this.moose.z],
          });
          this.detachPartsOnImpact(px, py, pz, vx, 0.5);
        }
      }
    }
  }

  private fractureBarrier(broke: boolean, ke: number, px: number, _py: number, pz: number, vx: number, vy: number, vz: number) {
    const Jolt = this.Jolt;
    this.barrierDynamic = true;
    const W = this.spec.width;
    const H = this.spec.height;

    if (broke) {
      const keep = Math.sqrt(Math.max(0.04, (ke - this.tier.energyJ) / Math.max(ke, 1)));
      const newV = new Jolt.Vec3(vx * keep, vy + 0.35, vz * keep);
      this.bodyInterface.SetLinearVelocity(this.chassisId, newV);
      Jolt.destroy(newV);

      const vOut = Math.max(12, vx * keep);
      for (let k = 0; k < this.barrierBodies.length; k++) {
        const bid = this.barrierBodies[k];
        this.bodyInterface.SetMotionType(bid, Jolt.EMotionType_Dynamic, Jolt.EActivation_Activate);
        const bp = this.bodyInterface.GetPosition(bid);
        const inPath = Math.abs(bp.GetZ() - pz) < W / 2 + 1.8 && bp.GetY() < H + 1.4 ? 1.0 : 0.32;
        const lv = new Jolt.Vec3(
          vOut * inPath * range(this.rng, 0.85, 1.45),
          range(this.rng, 1.8, 7.8) * inPath,
          (bp.GetZ() - pz) * range(this.rng, 0.9, 3.2),
        );
        const av = new Jolt.Vec3(range(this.rng, -9, 9), range(this.rng, -9, 9), range(this.rng, -9, 9));
        this.bodyInterface.SetLinearVelocity(bid, lv);
        this.bodyInterface.SetAngularVelocity(bid, av);
        Jolt.destroy(lv);
        Jolt.destroy(av);
      }
    } else {
      // Denied / Bounced: dramatic inelastic rebound + top/impact chunks chip & scatter!
      const bounceV = new Jolt.Vec3(-Math.min(18, vx * 0.24), Math.min(4.2, vx * 0.045), range(this.rng, -2.5, 2.5));
      const bounceSpin = new Jolt.Vec3(range(this.rng, -0.5, 0.5), range(this.rng, -2.2, 2.2), range(this.rng, 0.4, 1.6));
      this.bodyInterface.SetLinearVelocity(this.chassisId, bounceV);
      this.bodyInterface.SetAngularVelocity(this.chassisId, bounceSpin);
      Jolt.destroy(bounceV);
      Jolt.destroy(bounceSpin);

      const crackRatio = clamp(ke / this.tier.energyJ, 0.15, 0.99);
      for (let k = 0; k < this.barrierBodies.length; k++) {
        const bid = this.barrierBodies[k];
        const bp = this.bodyInterface.GetPosition(bid);
        const nearImpact = Math.abs(bp.GetZ() - pz) < W / 2 + 1.4 && (bp.GetY() > 1.5 || crackRatio > 0.6);
        if (nearImpact) {
          this.bodyInterface.SetMotionType(bid, Jolt.EMotionType_Dynamic, Jolt.EActivation_Activate);
          const lv = new Jolt.Vec3(
            vx * 0.18 * crackRatio * range(this.rng, 0.4, 1.1),
            range(this.rng, 0.8, 4.0) * crackRatio,
            (bp.GetZ() - pz) * range(this.rng, 0.4, 1.5),
          );
          const av = new Jolt.Vec3(range(this.rng, -4, 4), range(this.rng, -4, 4), range(this.rng, -4, 4));
          this.bodyInterface.SetLinearVelocity(bid, lv);
          this.bodyInterface.SetAngularVelocity(bid, av);
          Jolt.destroy(lv);
          Jolt.destroy(av);
        }
      }
    }
  }

  private detachPartsOnImpact(px: number, py: number, pz: number, vx: number, severity: number) {
    const Jolt = this.Jolt;
    const L = this.spec.length;
    const H = this.spec.height;
    for (const part of this.debrisBodies) {
      if (part.active) continue;
      if (part.kind === 'wing' && severity < 0.7) continue;
      part.active = true;
      this.bodyInterface.SetMotionType(part.id, Jolt.EMotionType_Dynamic, Jolt.EActivation_Activate);
      const ox = part.kind === 'wing' ? -L * 0.45 : part.kind === 'hood' ? L * 0.25 : L * 0.48;
      const oy = part.kind === 'bumper' ? -H * 0.2 : H * 0.45;
      const p = new Jolt.RVec3(px + ox, py + oy + 0.3, pz);
      const q = new Jolt.Quat(0, 0, 0, 1);
      this.bodyInterface.SetPositionAndRotation(part.id, p, q, Jolt.EActivation_Activate);
      const lv = new Jolt.Vec3(vx * range(this.rng, 0.35, 0.95), range(this.rng, 4.5, 11.5), range(this.rng, -4.5, 4.5));
      const av = new Jolt.Vec3(range(this.rng, -11, 11), range(this.rng, -11, 11), range(this.rng, -11, 11));
      this.bodyInterface.SetLinearVelocity(part.id, lv);
      this.bodyInterface.SetAngularVelocity(part.id, av);
      Jolt.destroy(p);
      Jolt.destroy(q);
      Jolt.destroy(lv);
      Jolt.destroy(av);
    }
  }

  private computeVerdict(): Verdict {
    if (this.config.mode === 'braking') {
      return 'OVERSHOT CLIFF';
    }
    if (this.impactTime === null) return 'DNF';
    const clocked = (this.radarKmh ?? 0) >= this.tier.targetKmh;
    if (this.brokeBarrier && clocked) return 'BROKE IT';
    if (this.brokeBarrier) return 'BRUTE FORCE';
    if (clocked) return 'CLOCKED, BOUNCED';
    return 'DENIED';
  }

  snapshot(): TelemetrySnapshot {
    const Jolt = this.Jolt;
    const pos = this.bodyInterface.GetPosition(this.chassisId);
    const rot = this.bodyInterface.GetRotation(this.chassisId);
    const vel = this.bodyInterface.GetLinearVelocity(this.chassisId);
    const speedMs = Math.hypot(vel.GetX(), vel.GetY(), vel.GetZ());

    const wheelSusp: number[] = [];
    const wheelRot: number[] = [];
    const wheelSteer: number[] = [];
    const wheelSlip: number[] = [];
    for (let i = 0; i < this.nWheels; i++) {
      const w = Jolt.castObject(this.vehicleConstraint.GetWheel(i), Jolt.WheelWV);
      wheelSusp.push(w.GetSuspensionLength());
      wheelRot.push(w.GetRotationAngle());
      wheelSteer.push(w.GetSteerAngle());
      wheelSlip.push(Math.hypot(w.mLongitudinalSlip, w.mLateralSlip));
    }

    const detachedParts: DetachedPartState[] = this.debrisBodies.map((d) => {
      if (!d.active) return { kind: d.kind, p: [0, -40, 0], q: [0, 0, 0, 1], active: false };
      const dp = this.bodyInterface.GetPosition(d.id);
      const dq = this.bodyInterface.GetRotation(d.id);
      return {
        kind: d.kind,
        p: [dp.GetX(), dp.GetY(), dp.GetZ()],
        q: [dq.GetX(), dq.GetY(), dq.GetZ(), dq.GetW()],
        active: true,
      };
    });

    const newImpacts = this.pendingImpacts.splice(0, this.pendingImpacts.length);
    const barrierX = this.getBarrierX();
    const dist = Math.max(0, barrierX - (pos.GetX() + this.spec.length / 2));

    const fadeExcess = Math.max(0, this.rotorTempC - this.spec.brakeFadeTempC);
    const brakeFadeFactor = clamp(1 - fadeExcess / 360, 0.36, 1.0);

    return {
      t: this.t,
      tick: this.tick,
      finished: this.finished,
      verdict: this.verdict,
      speedKmh: speedMs * 3.6,
      peakSpeedKmh: this.peakSpeedKmh,
      rpm: this.controller.GetEngine().GetCurrentRPM(),
      redlineRpm: this.spec.redlineRpm,
      gear: this.controller.GetTransmission().GetCurrentGear(),
      throttle: this.lastShaped.throttle,
      brake: this.lastShaped.brake,
      steer: this.lastShaped.steer,
      handbrake: this.lastShaped.handbrake,
      absActive: this.absActive,
      absOn: this.lastShaped.absOn,
      tcsActive: this.tcsActive,
      escActive: this.escActive,
      assistMode: this.lastShaped.assistMode,
      airBrakeDeploy: this.airBrakeDeploy,
      chuteDeployed: this.chuteDeployed,
      drsActive: this.drsActive,
      boostActive: this.boostActive,
      jakeActive: this.jakeActive,
      draftingFactor: this.draftingFactor,
      hydroplaning: this.hydroplaning,
      onShoulder: this.onShoulder,
      onBlackIce: this.onBlackIce,
      blownWheel: this.blownWheel,
      rotorTempC: this.rotorTempC,
      brakeFadeFactor,
      tireTempC: this.tireTempC,
      longG: this.longG,
      latG: this.latG,
      downforceN: this.lastDownforceN,
      chassisPos: [pos.GetX(), pos.GetY(), pos.GetZ()],
      chassisQuat: [rot.GetX(), rot.GetY(), rot.GetZ(), rot.GetW()],
      wheelSusp,
      wheelRot,
      wheelSteer,
      wheelSlip,
      radarKmh: this.radarKmh,
      radarTime: this.radarTime,
      impactKmh: this.impactKmh,
      impactEnergyJ: this.impactEnergyJ,
      impactTime: this.impactTime,
      brokeBarrier: this.brokeBarrier,
      stopMarginM: this.stopMarginM,
      brakingDistM: this.brakingDistM,
      distanceToTrapM: dist,
      barrierActive: this.barrierDynamic,
      chunkTransforms: this.chunkTransforms,
      detachedParts,
      traffic: this.traffic,
      moose: this.moose,
      damageLevel: this.damageLevel,
      newImpacts,
    };
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    const Jolt = this.Jolt;
    this.physicsSystem.RemoveStepListener(this.stepListener);
    this.physicsSystem.RemoveConstraint(this.vehicleConstraint);
    Jolt.destroy(this.stepListener);
    // Note: VehicleConstraint is RefTarget and freed when RemoveConstraint drops its final ref!
    const allIds = [
      this.chassisId,
      ...this.staticBodyIds,
      ...this.barrierBodies,
      ...this.debrisBodies.map((d) => d.id),
    ];
    for (const id of allIds) {
      this.bodyInterface.RemoveBody(id);
      this.bodyInterface.DestroyBody(id);
    }
    Jolt.destroy(this.joltInterface);
    for (const obj of this.ownedObjects) {
      Jolt.destroy(obj as never);
    }
  }
}

/**
 * Convenience headless full-run helper (used in scripts/simtest.ts & automated regression).
 */
export async function simulateHeadless(
  vehicle: VehicleSpec,
  seed: number,
  opts?: {
    tuning?: TuningConfig;
    biomeId?: BiomeId;
    tierId?: TrapTierId;
    mode?: GameMode;
    maxSeconds?: number;
    controlFn?: (snap: TelemetrySnapshot) => Partial<RawControls>;
  },
): Promise<{ final: TelemetrySnapshot; inputLog: InputLogEntry[]; elapsedMs: number }> {
  const Jolt = await initPhysics();
  const t0 = performance.now();
  const sim = new JoltSimulation(Jolt, {
    vehicle,
    tuning: opts?.tuning ?? defaultTuningFor(vehicle),
    biomeId: opts?.biomeId ?? 'shield',
    tierId: opts?.tierId ?? 300,
    mode: opts?.mode ?? 'classic',
    seed,
  });
  const maxTicks = Math.floor((opts?.maxSeconds ?? 90) / DT);
  const baseRaw: RawControls = {
    throttle: 1,
    brake: 0,
    steer: 0,
    handbrake: false,
    boost: false,
    jakeBrake: false,
    shiftUpEdge: false,
    shiftDownEdge: false,
    absOn: true,
    assistMode: 'street',
    isAnalog: false,
  };
  let snap = sim.snapshot();
  for (let i = 0; i < maxTicks; i++) {
    const raw = opts?.controlFn ? { ...baseRaw, ...opts.controlFn(snap) } : baseRaw;
    sim.stepFixed(raw);
    if (i % 4 === 0 || sim.snapshot().finished) {
      snap = sim.snapshot();
      if (snap.finished) break;
    }
  }
  const final = sim.snapshot();
  const inputLog = [...sim.getInputLog()];
  sim.dispose();
  return { final, inputLog, elapsedMs: performance.now() - t0 };
}
