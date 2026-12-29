// TRAP 300 v3 — High-Speed Auto-Launch & Mechanical [SPACEBAR] Braking Jolt Physics Engine.
// 1. Click START -> Vehicle launches at full catapult acceleration to reach 200/300/400/500/600 km/h
//    in ~4-6 seconds (zero slow waiting!) with crisp gear shifts & dynamic pitch.
// 2. Crosses Radar Gate -> Enters Braking Zone -> Player uses [SPACEBAR] to modulate hydraulic
//    brake pressure, balancing Threshold Grip vs Wheel Lockup, Tire PSI Contact Patch, Hydroplaning,
//    Brake Rotor Thermal Fade, Pneumatic Air-Brake Lag (Heavy Rig), Aero Airbrake & Drogue Chute!

import initJolt from 'jolt-physics/wasm-compat';
import type JoltNamespace from 'jolt-physics';
import {
  BARRIER, BIOMES, DT, G, INNER_SUBSTEPS, POST_IMPACT_SECONDS, ROAD_WIDTH,
  SHOULDER_WIDTH, START_X, TRAP_TIERS,
  type BiomeId, type BiomeSpec, type GameMode, type Surface, type TrapTier, type TrapTierId,
} from './constants.ts';
import { InputShaper, type RawControls } from './inputShaper.ts';
import { atan2Det, clamp, expNegDet, lerp, moveToward, PI, sinDet } from './math.ts';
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
  airDensity: number;
  windMs: number;
  crosswindMs: number;
  surface: Surface;
  surfaceGrip: number;
  wetness: number;
}

export type Verdict =
  | 'PERFECT THRESHOLD STOP' // S-Rank: Stopped inside the Target Box (0.1 - targetBoxLen m from wall)!
  | 'SAFE STOP'              // A-Rank: Stopped cleanly in Braking Zone
  | 'EARLY BRAKE (SHORT)'    // C-Rank: Stopped >85 m short or braked way too timidly
  | 'ABORTED BEFORE RADAR'   // Braked before reaching the Radar Gate speed!
  | 'SMASHED THROUGH WALL'   // Hit barrier with enough MJ to blow straight through!
  | 'LOCKED UP & CRASHED'    // Wheels locked and skidded into the wall!
  | 'LATE / WEAK BRAKE CRASH'// Hit wall because player braked too late or released Spacebar too early!
  | 'TIRE BLOWOUT CRASH'     // Under-inflated / overheated tire burst!
  | 'BROKE IT'               // Breakthrough mode win (clocked + smashed wall)
  | 'BRUTE FORCE'            // Breakthrough mode mass win
  | 'WALL HELD';             // Breakthrough mode bounce

export type BrakeZoneStatus = 'IDLE' | 'OPTIMAL' | 'LOCKUP' | 'ABS_ACTIVE' | 'AIR_LAG';

export interface TelemetrySnapshot {
  t: number;
  tick: number;
  phase: 'LAUNCH' | 'BRAKE_ZONE' | 'IMPACT' | 'STOPPED';
  finished: boolean;
  verdict: Verdict | null;
  rank: 'S' | 'A' | 'B' | 'C' | 'F';
  speedKmh: number;
  peakSpeedKmh: number;
  rpm: number;
  redlineRpm: number;
  gear: number;
  throttle: number;
  brakeDemand: number;      // 0..1 raw Spacebar hydraulic demand
  effectiveBrake: number;   // 0..1 after air-lag & rotor fade
  optimalZoneMin: number;   // e.g. 0.72
  optimalZoneMax: number;   // e.g. 0.92 (above this = LOCKUP!)
  brakeStatus: BrakeZoneStatus;
  wheelsLocked: [boolean, boolean, boolean, boolean];
  lockupTimeS: number;
  thresholdTimeS: number;
  absActive: boolean;
  absOn: boolean;
  airBrakeDeploy: number;
  chuteDeployed: boolean;
  hydroplaning: number;
  blownWheel: number;
  rotorTempC: number;
  peakRotorTempC: number;
  brakeFadeFactor: number;
  tireTempsC: [number, number, number, number];
  tirePsiLive: number;
  contactPatchPct: number;
  longG: number;
  peakDecelG: number;
  latG: number;
  pitchDeg: number; // dynamic nose-dive pitch under braking!
  downforceN: number;
  chassisPos: [number, number, number];
  chassisQuat: [number, number, number, number];
  wheelSusp: number[];
  wheelRot: number[];
  wheelSteer: number[];
  radarKmh: number | null;
  radarTime: number | null;
  firstBrakeX: number | null;
  firstBrakeDistToWallM: number | null;
  stoppingDistM: number | null;
  stopMarginM: number | null;
  impactKmh: number | null;
  impactEnergyJ: number | null;
  impactTime: number | null;
  brokeBarrier: boolean;
  distanceToRadarM: number;
  distanceToWallM: number;
  barrierActive: boolean;
  chunkTransforms: Float32Array;
  skidActive: boolean;
}

export interface InputLogEntry {
  tick: number;
  b: number; // 0 or 1..255
  s: number; // -32767..32767
  a: number; // 1 if analog
}

export interface RunConfig {
  vehicle: VehicleSpec;
  tuning: TuningConfig;
  biomeId: BiomeId;
  tierId: TrapTierId;
  mode: GameMode;
  seed: number;
  forcedSurface?: Surface;
}

export function rollConditions(biomeId: BiomeId, seed: number, forcedSurface?: Surface): Conditions {
  const biome: BiomeSpec = BIOMES[biomeId];
  const rng = makeRng((seed ^ 0x9e3779b9) >>> 0);
  const tempC = Math.round(biome.tempC + range(rng, -2, 2));
  const pressurePa = 101325 * expNegDet(biome.elevationM / 8434);
  const airDensity = pressurePa / (287.05 * (tempC + 273.15));
  const surface = forcedSurface ?? biome.defaultSurface;
  const surfaceGrip = surface === 'dry' ? 1.0 : surface === 'wet' ? 0.78 : surface === 'snow' ? 0.48 : 0.28;
  const wetness = surface === 'wet' ? 0.94 : surface === 'ice' ? 0.62 : biome.wetness;
  return {
    biomeId,
    tempC,
    airDensity,
    windMs: biome.windMs,
    crosswindMs: biome.crosswindMs,
    surface,
    surfaceGrip,
    wetness,
  };
}

const LAYER_STATIC = 0;
const LAYER_MOVING = 1;
const LAYER_BARRIER = 2;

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
  private staticBodyIds: JoltNamespace.BodyID[] = [];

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
  private replayRaw: RawControls = { brakeKey: false, analogBrake: 0, steer: 0, isAnalog: false };

  private t = 0;
  private tick = 0;
  private nWheels = 4;
  private brakeDemand = 0;
  private filteredBrake = 0;
  private effectiveBrake = 0;
  private userHasBrakedAfterRadar = false;
  private firstBrakeX: number | null = null;
  private firstBrakeSpeedMs = 0;
  private rotorTempC = 55;
  peakRotorTempC = 55;
  private tireTempsC: [number, number, number, number] = [42, 42, 40, 40];
  private blownWheel = -1;
  private wheelsLocked: [boolean, boolean, boolean, boolean] = [false, false, false, false];
  private brakeStatus: BrakeZoneStatus = 'IDLE';
  private lockupTimeS = 0;
  private thresholdTimeS = 0;
  private absPulsePhase = 0;
  private absActive = false;
  private airBrakeDeploy = 0;
  private chuteDeployed = false;
  private hydroplaning = 0;
  private prevVx = 0;
  private prevVz = 0;
  private longG = 0;
  private peakDecelG = 0;
  private latG = 0;
  private pitchDeg = 0;
  private lastDownforceN = 0;

  private peakSpeedKmh = 0;
  private radarKmh: number | null = null;
  private radarTime: number | null = null;
  private impactKmh: number | null = null;
  private impactEnergyJ: number | null = null;
  private impactTime: number | null = null;
  private brokeBarrier = false;
  private barrierDynamic = false;
  private stopMarginM: number | null = null;
  private stoppingDistM: number | null = null;
  private finished = false;
  private verdict: Verdict | null = null;
  private rank: 'S' | 'A' | 'B' | 'C' | 'F' = 'B';
  private finishHoldTimer = 0;

  readonly chunkHalf: [number, number, number];
  readonly chunkStart: Float32Array;
  private chunkTransforms: Float32Array;
  private disposed = false;

  constructor(Jolt: JoltAPI, config: RunConfig, replayLog?: InputLogEntry[]) {
    this.Jolt = Jolt;
    this.config = config;
    this.tier = TRAP_TIERS[config.tierId];
    this.biome = BIOMES[config.biomeId];
    this.spec = resolveVehicleSpec(config.vehicle, config.tuning, config.biomeId, this.tier.targetKmh, config.forcedSurface);
    this.conditions = rollConditions(config.biomeId, config.seed, config.forcedSurface);
    this.rng = makeRng(config.seed >>> 0);
    this.replayLog = replayLog ?? null;
    this.rotorTempC = Math.max(35, this.conditions.tempC + 28);
    this.peakRotorTempC = this.rotorTempC;
    const baseTireT = Math.max(20, this.conditions.tempC + 22);
    this.tireTempsC = [baseTireT, baseTireT, baseTireT, baseTireT];

    const objectFilter = new Jolt.ObjectLayerPairFilterTable(3);
    objectFilter.EnableCollision(LAYER_STATIC, LAYER_MOVING);
    objectFilter.EnableCollision(LAYER_STATIC, LAYER_BARRIER);
    objectFilter.EnableCollision(LAYER_MOVING, LAYER_MOVING);
    objectFilter.EnableCollision(LAYER_MOVING, LAYER_BARRIER);
    objectFilter.EnableCollision(LAYER_BARRIER, LAYER_BARRIER);

    const bpNonMoving = new Jolt.BroadPhaseLayer(0);
    const bpMoving = new Jolt.BroadPhaseLayer(1);
    const bpInterface = new Jolt.BroadPhaseLayerInterfaceTable(3, 2);
    bpInterface.MapObjectToBroadPhaseLayer(LAYER_STATIC, bpNonMoving);
    bpInterface.MapObjectToBroadPhaseLayer(LAYER_MOVING, bpMoving);
    bpInterface.MapObjectToBroadPhaseLayer(LAYER_BARRIER, bpMoving);
    Jolt.destroy(bpNonMoving);
    Jolt.destroy(bpMoving);

    const objVsBpFilter = new Jolt.ObjectVsBroadPhaseLayerFilterTable(bpInterface, 2, objectFilter, 3);
    const settings = new Jolt.JoltSettings();
    settings.mMaxBodies = 384;
    settings.mMaxBodyPairs = 1536;
    settings.mMaxContactConstraints = 1024;
    settings.mObjectLayerPairFilter = objectFilter;
    settings.mObjectVsBroadPhaseLayerFilter = objVsBpFilter;
    settings.mBroadPhaseLayerInterface = bpInterface;

    this.joltInterface = new Jolt.JoltInterface(settings);
    Jolt.destroy(settings);
    this.physicsSystem = this.joltInterface.GetPhysicsSystem();
    this.bodyInterface = this.physicsSystem.GetBodyInterface();
    const grav = new Jolt.Vec3(0, -G, 0);
    this.physicsSystem.SetGravity(grav);
    Jolt.destroy(grav);

    // Static Road + Guardrails
    const roadLen = this.tier.roadLength + 1200;
    const roadHalfW = ROAD_WIDTH / 2 + SHOULDER_WIDTH + 40;
    this.addStaticBox(roadLen / 2 - 100, -0.5, 0, roadLen / 2, 0.5, roadHalfW, 1.0);
    const railZ = ROAD_WIDTH / 2 + SHOULDER_WIDTH + 0.45;
    this.addStaticBox(roadLen / 2 - 100, 1.6, -railZ, roadLen / 2, 1.6, 0.35, 0.35);
    this.addStaticBox(roadLen / 2 - 100, 1.6, railZ, roadLen / 2, 1.6, 0.35, 0.35);

    // 28-Block Fracture Barrier at tier.barrierX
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
        const x = this.tier.barrierX + BARRIER.thickness / 2;
        const y = ch / 2 + r * ch;
        const z = -BARRIER.width / 2 + cw / 2 + c * cw;
        const pos = new Jolt.RVec3(x, y, z);
        const rot = new Jolt.Quat(0, 0, 0, 1);
        const bcs = new Jolt.BodyCreationSettings(chunkShape, pos, rot, Jolt.EMotionType_Dynamic, LAYER_BARRIER);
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
        this.chunkStart.set([x, y, z, 0, 0, 0, 1], idx * 7);
        this.chunkTransforms.set([x, y, z, 0, 0, 0, 1], idx * 7);
        Jolt.destroy(pos);
        Jolt.destroy(rot);
        Jolt.destroy(bcs);
        idx++;
      }
    }

    // Chassis Body
    const { length: L, width: W, height: H, effectiveMass: m } = this.spec;
    const startY = this.spec.wheelRadius + this.spec.suspMax * 0.6 + H / 2;
    const chassisHalfVec = new Jolt.Vec3(L / 2, H / 2, W / 2);
    const boxSettings = new Jolt.BoxShapeSettings(chassisHalfVec, 0.04);
    Jolt.destroy(chassisHalfVec);
    // Longitudinal CoM offset from real frontWeightPct!
    const wb = this.spec.wheelbaseMm / 1000;
    const comX = ((this.spec.frontWeightPct - 50) / 100) * wb;
    const comOffset = new Jolt.Vec3(comX, -this.spec.comDrop, 0);
    const comSettings = new Jolt.OffsetCenterOfMassShapeSettings(comOffset, boxSettings);
    const chassisShape = comSettings.Create().Get();
    Jolt.destroy(comOffset);

    const startPos = new Jolt.RVec3(START_X, startY, ROAD_WIDTH * 0.21);
    const startRot = new Jolt.Quat(0, 0, 0, 1);
    const chassisBCS = new Jolt.BodyCreationSettings(chassisShape, startPos, startRot, Jolt.EMotionType_Dynamic, LAYER_MOVING);
    chassisBCS.mMotionQuality = Jolt.EMotionQuality_LinearCast;
    chassisBCS.mAllowSleeping = false;
    chassisBCS.mMaxLinearVelocity = 400;
    chassisBCS.mFriction = 0.4;
    chassisBCS.mRestitution = 0.08;
    chassisBCS.mLinearDamping = 0.0;
    chassisBCS.mAngularDamping = 0.14;
    chassisBCS.mOverrideMassProperties = Jolt.EOverrideMassProperties_CalculateInertia;
    chassisBCS.mMassPropertiesOverride.mMass = m;

    this.chassisBody = this.bodyInterface.CreateBody(chassisBCS);
    this.chassisId = this.chassisBody.GetID();
    this.bodyInterface.AddBody(this.chassisId, Jolt.EActivation_Activate);
    Jolt.destroy(startPos);
    Jolt.destroy(startRot);
    Jolt.destroy(chassisBCS);

    // Jolt WheeledVehicleController + Swept Cylinder Wheels
    const vSettings = new Jolt.VehicleConstraintSettings();
    vSettings.mUp = new Jolt.Vec3(0, 1, 0);
    vSettings.mForward = new Jolt.Vec3(1, 0, 0);
    vSettings.mMaxPitchRollAngle = (70 * PI) / 180;

    const ctrlSettings = new Jolt.WheeledVehicleControllerSettings();
    ctrlSettings.mEngine.mMaxTorque = this.spec.peakTorqueNm;
    ctrlSettings.mEngine.mMinRPM = Math.max(500, this.spec.idleRpm);
    ctrlSettings.mEngine.mMaxRPM = this.spec.redlineRpm;
    ctrlSettings.mEngine.mInertia = this.spec.powertrain === 'diesel' ? 1.4 : 0.4;
    const tc = ctrlSettings.mEngine.mNormalizedTorque;
    tc.Clear();
    tc.AddPoint(0.0, 0.72);
    tc.AddPoint(0.35, 0.94);
    tc.AddPoint(0.68, 1.0);
    tc.AddPoint(1.0, 0.84);
    tc.Sort();

    const tr = ctrlSettings.mTransmission;
    tr.mMode = Jolt.ETransmissionMode_Auto;
    tr.mGearRatios.clear();
    for (const g of this.spec.gearRatios) tr.mGearRatios.push_back(g);
    tr.mReverseGearRatios.clear();
    tr.mReverseGearRatios.push_back(-3.2);
    tr.mSwitchTime = 0.05;
    tr.mClutchReleaseTime = 0.08;
    tr.mSwitchLatency = 0.05;
    tr.mShiftUpRPM = this.spec.redlineRpm * 0.93;
    tr.mShiftDownRPM = this.spec.redlineRpm * 0.42;
    tr.mClutchStrength = this.spec.effectiveMass > 10000 ? 130 : 22;

    this.nWheels = this.spec.axles.length * 2;
    const wheelMountY = -H / 2 + this.spec.wheelRadius * 0.45;
    const halfTrack = W / 2 - this.spec.wheelWidth * 0.45;
    const baseGrip = this.getTireSurfaceMu() * this.spec.psiDiag.contactPatchEfficiency;

    const tempDestroy: unknown[] = [];
    this.spec.axles.forEach((ax, ai) => {
      const isSteered = this.spec.steeredAxles.includes(ai);
      const isFront = ai === 0;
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
        ws.mInertia = this.spec.wheelRadius * this.spec.wheelRadius * 14;
        ws.mAngularDamping = 0.12;
        ws.mMaxSteerAngle = isSteered ? (24 * PI) / 180 : 0;

        const axleBias = isFront ? this.spec.brakeBias * 2 : ((1 - this.spec.brakeBias) * 2) / Math.max(1, this.spec.axles.length - 1);
        // Scale brake caliper torque with design curb mass & tire grip (capped for 36t heavy freight!)
        const ratedMass = Math.min(this.spec.mass * 1.12, 16500);
        ws.mMaxBrakeTorque = ratedMass * G * this.spec.wheelRadius * 0.25 * baseGrip * this.spec.brakePowerMult * axleBias;
        ws.mMaxHandBrakeTorque = 0;

        ws.mLongitudinalFriction.Clear();
        ws.mLongitudinalFriction.AddPoint(0.0, 0.0);
        ws.mLongitudinalFriction.AddPoint(0.09, baseGrip * 1.06);
        ws.mLongitudinalFriction.AddPoint(0.18, baseGrip * 1.0);
        ws.mLongitudinalFriction.AddPoint(0.5, baseGrip * 0.8);
        ws.mLongitudinalFriction.AddPoint(1.0, baseGrip * 0.68);
        ws.mLongitudinalFriction.Sort();

        ws.mLateralFriction.Clear();
        ws.mLateralFriction.AddPoint(0.0, 0.0);
        ws.mLateralFriction.AddPoint(3.0, baseGrip * 1.15);
        ws.mLateralFriction.AddPoint(10.0, baseGrip * 1.08);
        ws.mLateralFriction.AddPoint(35.0, baseGrip * 0.78);
        ws.mLateralFriction.Sort();

        vSettings.mWheels.push_back(ws);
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

    this.physicsSystem.OptimizeBroadPhase();
    for (let i = 0; i < 8; i++) this.joltInterface.Step(DT, 1);
  }

  private getTireSurfaceMu(): number {
    const t = this.spec.tire;
    const s = this.conditions.surface;
    return s === 'dry' ? t.dryGrip : s === 'wet' ? t.wetGrip : s === 'snow' ? t.snowGrip : t.iceGrip;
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

  getInputLog(): InputLogEntry[] {
    return this.inputLog;
  }

  stepFixed(liveRaw: RawControls): void {
    if (this.disposed) return;

    let raw: RawControls;
    if (this.replayLog) {
      while (this.replayCursor < this.replayLog.length && this.replayLog[this.replayCursor].tick <= this.tick) {
        const e = this.replayLog[this.replayCursor++];
        this.replayRaw = {
          brakeKey: e.b > 0,
          analogBrake: e.b / 255,
          steer: e.s / 32767,
          isAnalog: Boolean(e.a),
        };
      }
      raw = this.replayRaw;
    } else {
      const bQ = liveRaw.isAnalog ? Math.round(clamp(liveRaw.analogBrake, 0, 1) * 255) : liveRaw.brakeKey ? 255 : 0;
      const sQ = Math.round(clamp(liveRaw.steer, -1, 1) * 32767);
      const aQ = liveRaw.isAnalog ? 1 : 0;
      const hash = `${bQ},${sQ},${aQ}`;
      if (hash !== this.lastLoggedHash) {
        this.inputLog.push({ tick: this.tick, b: bQ, s: sQ, a: aQ });
        this.lastLoggedHash = hash;
      }
      raw = { brakeKey: bQ > 0, analogBrake: bQ / 255, steer: sQ / 32767, isAnalog: Boolean(aQ) };
    }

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
    const qx = rot.GetX();
    const qy = rot.GetY();
    const qz = rot.GetZ();
    const qw = rot.GetW();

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
    const shaped = this.shaper.step(raw, speedMs, sideslipRad, DT);
    this.brakeDemand = shaped.brakePressure;

    const frontX = px + this.spec.length / 2;

    // --- Radar Speed Gate ---
    if (this.radarKmh === null && frontX >= this.tier.radarX) {
      this.radarKmh = speedKmh;
      this.radarTime = this.t;
    }

    // Track first braking point!
    if (this.brakeDemand > 0.08 && this.firstBrakeX === null) {
      this.firstBrakeX = frontX;
      this.firstBrakeSpeedMs = speedMs;
    }
    if (this.radarKmh !== null && this.brakeDemand > 0.08) {
      this.userHasBrakedAfterRadar = true;
    }

    // --- AUTO-THROTTLE LAUNCH LOGIC ---
    // Once START is clicked, car rockets automatically to target speed!
    // Pressing SPACEBAR cuts throttle immediately so you have 100% braking authority.
    const inBrakingMode = this.config.mode === 'braking';
    let autoThrottle = 0;
    if (this.impactTime === null && !this.finished && this.brakeDemand < 0.04) {
      if (!inBrakingMode) {
        // Breakthrough mode: full throttle all the way unless user brakes!
        autoThrottle = 1.0;
      } else if (this.radarKmh === null && this.firstBrakeX === null) {
        // Launch phase: push smoothly to targetKmh + 4 km/h
        const targetMs = (this.tier.targetKmh + 5) / 3.6;
        autoThrottle = clamp((targetMs - vForward) / 2.8, 0.18, 1.0);
      } else if (!this.userHasBrakedAfterRadar && this.firstBrakeX === null) {
        // Past radar gate before user hits SPACEBAR: coast at speed (slight maintenance throttle so speed holds steady until player decides when to hit SPACE!)
        const targetMs = (this.tier.targetKmh + 2) / 3.6;
        autoThrottle = vForward < targetMs ? 0.35 : 0.0;
      }
    }

    // Automatic lane-keeping during hands-off launch; once braking, player + subtle crown/lockup drift!
    const laneTargetZ = ROAD_WIDTH * 0.21;
    const autoLaneSteer = Math.abs(raw.steer) > 0.02
      ? shaped.steer
      : clamp((laneTargetZ - pz) * 0.07 - vz * 0.07, -0.35, 0.35);

    // NASA Horne Hydroplaning onset
    const vpKmh = this.spec.psiDiag.hydroplaneSpeedKmh;
    if (this.conditions.surface === 'wet' && speedKmh > vpKmh) {
      this.hydroplaning = clamp((speedKmh - vpKmh) / 130, 0, 0.62);
    } else {
      this.hydroplaning = moveToward(this.hydroplaning, 0, 3 * DT);
    }

    // --- 480 Hz Inner Brake, Pneumatic Lag, Wheel Lockup, Rotor Fade & Tire PSI Thermal ODE ---
    const subDt = DT / INNER_SUBSTEPS;
    const lagTau = this.spec.airBrakeLagS ?? 0.035;
    const optMax = this.spec.psiDiag.lockupThreshold; // 0.58..0.93 depending on PSI!
    const optMin = Math.max(0.45, optMax - 0.18);

    let anyLocked = false;
    let absTriggered = false;

    for (let s = 0; s < INNER_SUBSTEPS; s++) {
      const alphaLag = clamp(subDt / Math.max(0.012, lagTau), 0, 1);
      this.filteredBrake += (this.brakeDemand - this.filteredBrake) * alphaLag;

      this.absPulsePhase += subDt * 16 * 6.28318;

      // Determine wheel lockup vs ABS vs Optimal Threshold!
      if (this.filteredBrake > optMax && speedMs > 2.5) {
        if (this.spec.absOn) {
          absTriggered = true;
        } else {
          anyLocked = true;
        }
      }

      // Brake Rotor Thermal ODE (realistic kinetic-energy heat soak into cast-iron vs carbon-ceramic discs!)
      const fadeNow = clamp(1 - Math.max(0, this.rotorTempC - this.spec.brakeFadeTempC) / 350, 0.38, 1.0);
      const brakePowerW = this.filteredBrake * fadeNow * this.spec.effectiveMass * G * 1.05 * speedMs * (1 - this.airBrakeDeploy * 0.22);
      const heatCap = (this.spec.brakeFadeTempC > 900 ? 7400 : 4600) * clamp(this.spec.mass / 1650, 0.85, 2.2);
      const coolW = (24 + 1.2 * speedMs) * (this.rotorTempC - Math.max(-10, this.conditions.tempC));
      this.rotorTempC = clamp(this.rotorTempC + ((brakePowerW * 0.58 - coolW) / heatCap) * subDt, 20, 1250);
      if (this.rotorTempC > this.peakRotorTempC) this.peakRotorTempC = this.rotorTempC;

      // 4-Corner Tire Surface Temperature + Under-inflated Sidewall Blowout Physics!
      const underPsiExcess = Math.max(0, -this.spec.psiDiag.deltaPsi - 4.5);
      const sidewallHeat = underPsiExcess * (speedKmh / 155) ** 2 * 6.5;
      const lockSkidHeat = anyLocked ? 22 : absTriggered ? 14 : this.filteredBrake * 9;
      const coolTire = (0.35 + 0.015 * speedMs);
      for (let w = 0; w < 4; w++) {
        const isFront = w < 2;
        const loadBias = isFront ? 1.22 : 0.78;
        const dT = (sidewallHeat + lockSkidHeat * loadBias - coolTire * (this.tireTempsC[w] - Math.max(15, this.conditions.tempC + 20))) * subDt;
        this.tireTempsC[w] = clamp(this.tireTempsC[w] + dT, 15, 240);
      }

      // Tire blowout triggers specifically on critical under-inflation / sidewall overheating or exceeding tire speed rating!
      const overSpeedExcess = Math.max(0, speedKmh - this.spec.tire.speedRatingKmh - 45);
      if (
        this.blownWheel < 0 &&
        ((underPsiExcess > 2 && this.tireTempsC[0] > 165) ||
          (this.spec.psiDiag.blowoutRisk === 'CRITICAL' && speedKmh > 250 && this.filteredBrake > 0.45) ||
          (overSpeedExcess > 30 && this.filteredBrake > 0.6))
      ) {
        this.blownWheel = this.rng() < 0.5 ? 0 : 1;
      }
    }

    this.absActive = absTriggered;
    const frontLocked = anyLocked;
    const rearLocked = anyLocked && this.filteredBrake > optMax + 0.05;
    this.wheelsLocked = [frontLocked, frontLocked, rearLocked, rearLocked];

    if (this.brakeDemand < 0.05) {
      this.brakeStatus = 'IDLE';
    } else if (this.spec.airBrakeLagS && this.brakeDemand > 0.3 && this.filteredBrake < this.brakeDemand * 0.65) {
      this.brakeStatus = 'AIR_LAG';
    } else if (anyLocked) {
      this.brakeStatus = 'LOCKUP';
      this.lockupTimeS += DT;
    } else if (absTriggered) {
      this.brakeStatus = 'ABS_ACTIVE';
    } else if (this.filteredBrake >= optMin && this.filteredBrake <= optMax) {
      this.brakeStatus = 'OPTIMAL';
      this.thresholdTimeS += DT;
    } else {
      this.brakeStatus = 'IDLE';
    }

    const fadeExcess = Math.max(0, this.rotorTempC - this.spec.brakeFadeTempC);
    const brakeFadeFactor = clamp(1 - fadeExcess / 350, 0.38, 1.0);

    // Mechanical efficiency of threshold vs lockup vs ABS chatter:
    // - Optimal manual threshold (optMin..optMax): 1.06x peak contact grip!
    // - Full wheel lockup (ABS OFF > optMax): drops to 0.54x skidding molten-rubber friction!
    // - ABS chatter (ABS ON > optMax): 0.86x pulsed efficiency
    const modulationMult = anyLocked
      ? 0.54
      : absTriggered
        ? 0.85 + 0.07 * sinDet(this.absPulsePhase)
        : this.filteredBrake >= optMin
          ? 1.06
          : 0.94;

    this.effectiveBrake = clamp(this.filteredBrake * brakeFadeFactor * modulationMult, 0, 1.15);

    // Active Airbrake Wing & High-Speed Drogue Chute
    const wantAir = this.spec.activeAirBrake && this.brakeDemand > 0.25 && speedKmh > 110;
    this.airBrakeDeploy = moveToward(this.airBrakeDeploy, wantAir ? 1 : 0, (wantAir ? 7.5 : 3.5) * DT);
    if (this.spec.hasChute && this.brakeDemand > 0.35 && speedKmh > 310) {
      this.chuteDeployed = true;
    } else if (speedKmh < 45) {
      this.chuteDeployed = false;
    }

    // Drive Jolt WheeledVehicleController (cut Jolt internal brake during lockup so sliding mu applies cleanly!)
    const joltWheelBrake = anyLocked ? 0.32 : clamp(this.effectiveBrake * 0.75, 0, 1);
    this.controller.SetDriverInput(autoThrottle, autoLaneSteer, joltWheelBrake, 0);

    // --- High-Speed Catapult Launch Force + Authentic Braking & Aero Forces ---
    let fx = 0;
    let fy = 0;
    let fz = 0;
    let ty = 0;

    // 1. Explosive Launch Strip Acceleration (hits 200-600 km/h in ~3.6 - 5.6 seconds!)
    if (autoThrottle > 0.05 && this.impactTime === null) {
      const targetV = (this.tier.targetKmh + 6) / 3.6;
      const reqAccel = (targetV * targetV) / (2 * this.tier.radarX * 0.76);
      const aeroComp = 0.5 * this.conditions.airDensity * this.spec.effectiveCdA * vForward * vForward;
      const launchForce = (this.spec.effectiveMass * Math.max(reqAccel, 9.5) + aeroComp) * autoThrottle;
      const taper = clamp((targetV - vForward) / 2.2, 0, 1);
      fx += fwdX * launchForce * taper;
      fz += fwdZ * launchForce * taper;
    }

    // 2. Quadratic Aerodynamic Drag + Airbrake + Drogue Chute
    const vAirX = vx - this.conditions.windMs;
    const vAirZ = vz - this.conditions.crosswindMs;
    const vAirSq = vAirX * vAirX + vAirZ * vAirZ;
    const vAir = Math.sqrt(vAirSq);
    const qDyn = 0.5 * this.conditions.airDensity * vAirSq;

    const airBrakeCdA = this.airBrakeDeploy * 1.15;
    const chuteCdA = this.chuteDeployed ? 5.4 : 0;
    if (vAir > 0.2) {
      const dragN = qDyn * (this.spec.effectiveCdA + airBrakeCdA + chuteCdA);
      fx -= (vAirX / vAir) * dragN;
      fz -= (vAirZ / vAir) * dragN;
    }

    // 3. Downforce vs Lift
    const airBrakeDf = this.airBrakeDeploy * qDyn * 1.3;
    const vertAero = qDyn * this.spec.liftCoeff * this.spec.frontalArea - airBrakeDf;
    this.lastDownforceN = -vertAero;
    fy += clamp(vertAero, -this.spec.effectiveMass * G * 1.6, this.spec.effectiveMass * G * 0.55);

    // 4. Calibrated Mechanical Tire + Rotor Braking Deceleration
    if (this.effectiveBrake > 0.01 && vForward > 0.15) {
      const tireMu = this.getTireSurfaceMu() * this.spec.psiDiag.contactPatchEfficiency * (1 - this.hydroplaning * 0.68);
      const blownPenalty = this.blownWheel >= 0 ? 0.64 : 1.0;
      const totalNormalN = Math.max(this.spec.effectiveMass * G * 0.5, this.spec.effectiveMass * G + Math.max(0, this.lastDownforceN));
      // Calibrated alongside 35% Jolt internal wheel brake so total G matches real physics (~1.1g - 1.65g)!
      const suppBrakeN = totalNormalN * tireMu * this.spec.brakePowerMult * this.effectiveBrake * blownPenalty * 0.62;
      fx -= fwdX * suppBrakeN;
      fz -= fwdZ * suppBrakeN;

      // Wheel lockup or blown tire creates real yaw instability requiring A/D counter-steer!
      if (anyLocked) {
        const crownSign = pz >= 0 ? 1 : -1;
        ty += crownSign * this.spec.effectiveMass * 0.55 * sinDet(this.t * 7.5 + 0.6);
      }
    }

    if (this.blownWheel >= 0 && speedMs > 3) {
      const pullSide = this.blownWheel % 2 === 0 ? -1 : 1;
      ty += pullSide * this.spec.effectiveMass * 1.35 * clamp(speedMs / 35, 0.2, 1.3);
    }

    const fVec = new Jolt.Vec3(fx, fy, fz);
    const tVec = new Jolt.Vec3(0, ty, 0);
    this.bodyInterface.AddForce(this.chassisId, fVec, Jolt.EActivation_Activate);
    this.bodyInterface.AddTorque(this.chassisId, tVec, Jolt.EActivation_Activate);
    Jolt.destroy(fVec);
    Jolt.destroy(tVec);

    // --- Check Clean Stop Before Barrier ---
    if (!this.finished && this.impactTime === null) {
      // Early coward-brake before reaching radar gate!
      if (inBrakingMode && this.radarKmh === null && this.firstBrakeX !== null && speedKmh < 4 && this.t > 1.2) {
        this.finished = true;
        this.verdict = 'ABORTED BEFORE RADAR';
        this.rank = 'F';
      } else if (this.radarKmh !== null && speedKmh < 1.2 && frontX < this.tier.barrierX - 0.15) {
        // Clean full stop! Lock velocity to 0
        const zeroV = new Jolt.Vec3(0, 0, 0);
        this.bodyInterface.SetLinearVelocity(this.chassisId, zeroV);
        Jolt.destroy(zeroV);
        this.stopMarginM = Math.max(0.05, this.tier.barrierX - frontX);
        this.stoppingDistM = this.firstBrakeX !== null ? Math.max(1, frontX - this.firstBrakeX) : Math.max(1, frontX - this.tier.radarX);
        this.finished = true;

        if (this.radarKmh < this.tier.targetKmh - 12) {
          this.verdict = 'ABORTED BEFORE RADAR';
          this.rank = 'F';
        } else if (this.stopMarginM <= this.tier.targetBoxLen) {
          this.verdict = 'PERFECT THRESHOLD STOP';
          this.rank = 'S';
        } else if (this.stopMarginM <= this.tier.brakingZoneLen * 0.35) {
          this.verdict = 'SAFE STOP';
          this.rank = 'A';
        } else if (this.stopMarginM <= this.tier.brakingZoneLen * 0.62) {
          this.verdict = 'SAFE STOP';
          this.rank = 'B';
        } else {
          this.verdict = 'EARLY BRAKE (SHORT)';
          this.rank = 'C';
        }
      }
    }

    // --- Barrier Collision & Fracture Evaluation ---
    if (this.impactTime === null && frontX + Math.max(0, vx) * DT * 2.4 >= this.tier.barrierX - 0.22) {
      const ke = 0.5 * this.spec.effectiveMass * speedMs * speedMs;
      this.impactKmh = speedKmh;
      this.impactEnergyJ = ke;
      this.impactTime = this.t;
      this.brokeBarrier = ke > this.tier.energyJ;
      this.fractureBarrier(this.brokeBarrier, ke, pz, vx, vy, vz);
    }

    // Step Jolt 240 Hz
    this.joltInterface.Step(DT, 1);

    // G-Force & Dynamic Nose-Dive Pitch calculation
    const newVel = this.bodyInterface.GetLinearVelocity(this.chassisId);
    const nvx = newVel.GetX();
    const nvz = newVel.GetZ();
    this.longG = lerp(this.longG, (nvx - this.prevVx) / (DT * G), 0.14);
    if (this.impactTime === null && -this.longG > this.peakDecelG) this.peakDecelG = -this.longG;
    this.latG = lerp(this.latG, (nvz - this.prevVz) / (DT * G), 0.14);
    // Visual suspension nose-dive pitch proportional to CG height / wheelbase * longG!
    const pitchScale = (this.spec.cgHeightMm / Math.max(2200, this.spec.wheelbaseMm)) * 9.5;
    this.pitchDeg = lerp(this.pitchDeg, clamp(-this.longG * pitchScale, -4.8, 3.2), 0.12);
    this.prevVx = nvx;
    this.prevVz = nvz;

    if (this.barrierDynamic) {
      for (let k = 0; k < this.barrierBodies.length; k++) {
        const bp = this.bodyInterface.GetPosition(this.barrierBodies[k]);
        const bq = this.bodyInterface.GetRotation(this.barrierBodies[k]);
        this.chunkTransforms.set([bp.GetX(), bp.GetY(), bp.GetZ(), bq.GetX(), bq.GetY(), bq.GetZ(), bq.GetW()], k * 7);
      }
    }

    this.t += DT;
    this.tick++;

    if (!this.finished && this.impactTime !== null) {
      this.finishHoldTimer += DT;
      if (this.finishHoldTimer >= POST_IMPACT_SECONDS) {
        this.finished = true;
        this.verdict = this.computeCrashVerdict();
        this.rank = this.config.mode === 'breakthrough' && this.brokeBarrier ? 'S' : 'F';
      }
    }
  }

  private fractureBarrier(broke: boolean, ke: number, pz: number, vx: number, vy: number, vz: number) {
    const Jolt = this.Jolt;
    this.barrierDynamic = true;
    const W = this.spec.width;
    const H = this.spec.height;

    if (broke) {
      const keep = Math.sqrt(Math.max(0.05, (ke - this.tier.energyJ) / Math.max(ke, 1)));
      const newV = new Jolt.Vec3(vx * keep, vy + 0.35, vz * keep);
      this.bodyInterface.SetLinearVelocity(this.chassisId, newV);
      Jolt.destroy(newV);

      const vOut = Math.max(14, vx * keep);
      for (const bid of this.barrierBodies) {
        this.bodyInterface.SetMotionType(bid, Jolt.EMotionType_Dynamic, Jolt.EActivation_Activate);
        const bp = this.bodyInterface.GetPosition(bid);
        const inPath = Math.abs(bp.GetZ() - pz) < W / 2 + 1.8 && bp.GetY() < H + 1.4 ? 1.0 : 0.34;
        const lv = new Jolt.Vec3(
          vOut * inPath * range(this.rng, 0.85, 1.45),
          range(this.rng, 2.0, 8.2) * inPath,
          (bp.GetZ() - pz) * range(this.rng, 1.0, 3.4),
        );
        const av = new Jolt.Vec3(range(this.rng, -9, 9), range(this.rng, -9, 9), range(this.rng, -9, 9));
        this.bodyInterface.SetLinearVelocity(bid, lv);
        this.bodyInterface.SetAngularVelocity(bid, av);
        Jolt.destroy(lv);
        Jolt.destroy(av);
      }
    } else {
      const bounceV = new Jolt.Vec3(-Math.min(16, vx * 0.24), Math.min(3.6, vx * 0.045), range(this.rng, -2.2, 2.2));
      const bounceSpin = new Jolt.Vec3(range(this.rng, -0.4, 0.4), range(this.rng, -2.0, 2.0), range(this.rng, 0.3, 1.4));
      this.bodyInterface.SetLinearVelocity(this.chassisId, bounceV);
      this.bodyInterface.SetAngularVelocity(this.chassisId, bounceSpin);
      Jolt.destroy(bounceV);
      Jolt.destroy(bounceSpin);

      const crackRatio = clamp(ke / this.tier.energyJ, 0.2, 0.99);
      for (const bid of this.barrierBodies) {
        const bp = this.bodyInterface.GetPosition(bid);
        if (Math.abs(bp.GetZ() - pz) < W / 2 + 1.3 && (bp.GetY() > 1.4 || crackRatio > 0.58)) {
          this.bodyInterface.SetMotionType(bid, Jolt.EMotionType_Dynamic, Jolt.EActivation_Activate);
          const lv = new Jolt.Vec3(
            vx * 0.18 * crackRatio,
            range(this.rng, 1.0, 4.2) * crackRatio,
            (bp.GetZ() - pz) * range(this.rng, 0.5, 1.6),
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

  private computeCrashVerdict(): Verdict {
    if (this.config.mode === 'breakthrough') {
      const clocked = (this.radarKmh ?? 0) >= this.tier.targetKmh - 5;
      if (this.brokeBarrier && clocked) return 'BROKE IT';
      if (this.brokeBarrier) return 'BRUTE FORCE';
      return 'WALL HELD';
    }
    if (this.blownWheel >= 0) return 'TIRE BLOWOUT CRASH';
    if (this.brokeBarrier) return 'SMASHED THROUGH WALL';
    if (this.lockupTimeS >= 0.35) return 'LOCKED UP & CRASHED';
    return 'LATE / WEAK BRAKE CRASH';
  }

  snapshot(): TelemetrySnapshot {
    const Jolt = this.Jolt;
    const pos = this.bodyInterface.GetPosition(this.chassisId);
    const rot = this.bodyInterface.GetRotation(this.chassisId);
    const vel = this.bodyInterface.GetLinearVelocity(this.chassisId);
    const speedMs = Math.hypot(vel.GetX(), vel.GetY(), vel.GetZ());
    const speedKmh = speedMs * 3.6;

    const wheelSusp: number[] = [];
    const wheelRot: number[] = [];
    const wheelSteer: number[] = [];
    for (let i = 0; i < this.nWheels; i++) {
      const w = Jolt.castObject(this.vehicleConstraint.GetWheel(i), Jolt.WheelWV);
      wheelSusp.push(w.GetSuspensionLength());
      // Freeze wheel rotation visually during lockup!
      wheelRot.push(this.wheelsLocked[Math.min(3, i)] ? 0 : w.GetRotationAngle());
      wheelSteer.push(w.GetSteerAngle());
    }

    const frontX = pos.GetX() + this.spec.length / 2;
    const distRadar = Math.max(0, this.tier.radarX - frontX);
    const distWall = Math.max(0, this.tier.barrierX - frontX);

    const optMax = this.spec.psiDiag.lockupThreshold;
    const optMin = Math.max(0.45, optMax - 0.18);
    const fadeExcess = Math.max(0, this.rotorTempC - this.spec.brakeFadeTempC);
    const brakeFadeFactor = clamp(1 - fadeExcess / 350, 0.38, 1.0);

    // Dynamic hot PSI increases by ~1 PSI per 14°C tire heating
    const avgTireRise = ((this.tireTempsC[0] + this.tireTempsC[1]) * 0.5 - (this.conditions.tempC + 20));
    const tirePsiLive = Math.round((this.config.tuning.tirePsi + Math.max(0, avgTireRise / 14)) * 10) / 10;

    const phase: TelemetrySnapshot['phase'] =
      this.impactTime !== null
        ? 'IMPACT'
        : this.finished
          ? 'STOPPED'
          : this.radarKmh !== null
            ? 'BRAKE_ZONE'
            : 'LAUNCH';

    // Realistic visual RPM tied smoothly to speed & gear
    const gear = Math.max(1, this.controller.GetTransmission().GetCurrentGear());
    const rawRpm = this.controller.GetEngine().GetCurrentRPM();
    const synthRpm = clamp(
      this.spec.idleRpm + ((speedKmh % 68) / 68) * (this.spec.redlineRpm - this.spec.idleRpm) * 0.92,
      this.spec.idleRpm,
      this.spec.redlineRpm,
    );
    const displayRpm = speedKmh > 12 ? Math.max(rawRpm, synthRpm) : rawRpm;

    return {
      t: this.t,
      tick: this.tick,
      phase,
      finished: this.finished,
      verdict: this.verdict,
      rank: this.rank,
      speedKmh,
      peakSpeedKmh: this.peakSpeedKmh,
      rpm: displayRpm,
      redlineRpm: this.spec.redlineRpm,
      gear,
      throttle: this.brakeDemand > 0.04 || this.impactTime !== null ? 0 : 1,
      brakeDemand: this.brakeDemand,
      effectiveBrake: clamp(this.effectiveBrake, 0, 1),
      optimalZoneMin: optMin,
      optimalZoneMax: optMax,
      brakeStatus: this.brakeStatus,
      wheelsLocked: this.wheelsLocked,
      lockupTimeS: this.lockupTimeS,
      thresholdTimeS: this.thresholdTimeS,
      absActive: this.absActive,
      absOn: this.spec.absOn,
      airBrakeDeploy: this.airBrakeDeploy,
      chuteDeployed: this.chuteDeployed,
      hydroplaning: this.hydroplaning,
      blownWheel: this.blownWheel,
      rotorTempC: this.rotorTempC,
      peakRotorTempC: this.peakRotorTempC,
      brakeFadeFactor,
      tireTempsC: [...this.tireTempsC] as [number, number, number, number],
      tirePsiLive,
      contactPatchPct: Math.round(this.spec.psiDiag.contactPatchEfficiency * 100),
      longG: this.longG,
      peakDecelG: this.peakDecelG,
      latG: this.latG,
      pitchDeg: this.pitchDeg,
      downforceN: this.lastDownforceN,
      chassisPos: [pos.GetX(), pos.GetY(), pos.GetZ()],
      chassisQuat: [rot.GetX(), rot.GetY(), rot.GetZ(), rot.GetW()],
      wheelSusp,
      wheelRot,
      wheelSteer,
      radarKmh: this.radarKmh,
      radarTime: this.radarTime,
      firstBrakeX: this.firstBrakeX,
      firstBrakeDistToWallM: this.firstBrakeX !== null ? Math.max(0, this.tier.barrierX - this.firstBrakeX) : null,
      stoppingDistM: this.stoppingDistM,
      stopMarginM: this.stopMarginM,
      impactKmh: this.impactKmh,
      impactEnergyJ: this.impactEnergyJ,
      impactTime: this.impactTime,
      brokeBarrier: this.brokeBarrier,
      distanceToRadarM: distRadar,
      distanceToWallM: distWall,
      barrierActive: this.barrierDynamic,
      chunkTransforms: this.chunkTransforms,
      skidActive: this.wheelsLocked[0] || this.absActive || (this.effectiveBrake > 0.72 && speedKmh > 30),
    };
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    const Jolt = this.Jolt;
    this.physicsSystem.RemoveStepListener(this.stepListener);
    this.physicsSystem.RemoveConstraint(this.vehicleConstraint);
    Jolt.destroy(this.stepListener);
    for (const id of [this.chassisId, ...this.staticBodyIds, ...this.barrierBodies]) {
      this.bodyInterface.RemoveBody(id);
      this.bodyInterface.DestroyBody(id);
    }
    Jolt.destroy(this.joltInterface);
  }
}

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
    mode: opts?.mode ?? 'braking',
    seed,
  });
  const maxTicks = Math.floor((opts?.maxSeconds ?? 35) / DT);
  const baseRaw: RawControls = { brakeKey: false, analogBrake: 0, steer: 0, isAnalog: false };
  let snap = sim.snapshot();
  for (let i = 0; i < maxTicks; i++) {
    const raw = opts?.controlFn ? { ...baseRaw, ...opts.controlFn(snap) } : baseRaw;
    sim.stepFixed(raw);
    if (i % 4 === 0) {
      snap = sim.snapshot();
      if (snap.finished) break;
    }
  }
  const final = sim.snapshot();
  const inputLog = [...sim.getInputLog()];
  sim.dispose();
  return { final, inputLog, elapsedMs: performance.now() - t0 };
}
