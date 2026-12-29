// Real Vehicles with Authentic Engineering Specs, Real High-Poly 3D GLB Models,
// Tire Pressure (PSI) Contact-Patch Physics, Brake Rotor Thermal Specs & Stopping Distance Math.

import { BIOMES, G, type BiomeId, type Surface } from './constants.ts';
import { clamp } from './math.ts';

export type Drive = 'FWD' | 'RWD' | 'AWD';
export type PowertrainKind = 'ice' | 'diesel' | 'ev' | 'jet';
export type VehicleCategory = 'all' | 'coupe' | 'ev' | 'suv' | 'supercar' | 'heavy';

export type TireCompoundId = 'oem_summer' | 'allweather' | 'studded_winter' | 'r_slick';
export type BrakeKitId = 'oem_iron' | 'slotted_track' | 'carbon_ceramic';

export interface TuningConfig {
  tirePsi: number; // Real tire inflation pressure (PSI)
  tireCompound: TireCompoundId;
  brakeKit: BrakeKitId;
  absOn: boolean; // ABS ON vs RAW PRO (ABS OFF -> manual Spacebar threshold modulation!)
  ballastKg: number; // Extra cargo / passenger / freight load (kg)
  brakeBias: number; // 0.54 .. 0.76 front brake balance
}

export interface TireCompoundSpec {
  id: TireCompoundId;
  name: string;
  dryGrip: number;
  wetGrip: number;
  snowGrip: number;
  iceGrip: number;
  speedRatingKmh: number;
  crr: number;
}

export const TIRE_COMPOUNDS: Record<TireCompoundId, TireCompoundSpec> = {
  oem_summer: {
    id: 'oem_summer',
    name: 'Michelin Pilot Sport 4S (Summer)',
    dryGrip: 1.14,
    wetGrip: 0.86,
    snowGrip: 0.34,
    iceGrip: 0.18,
    speedRatingKmh: 340,
    crr: 0.011,
  },
  allweather: {
    id: 'allweather',
    name: 'Canadian All-Weather Touring',
    dryGrip: 0.98,
    wetGrip: 0.88,
    snowGrip: 0.62,
    iceGrip: 0.34,
    speedRatingKmh: 260,
    crr: 0.012,
  },
  studded_winter: {
    id: 'studded_winter',
    name: 'Nokian Hakkapeliitta Studded',
    dryGrip: 0.90,
    wetGrip: 0.82,
    snowGrip: 0.88,
    iceGrip: 0.68,
    speedRatingKmh: 240,
    crr: 0.015,
  },
  r_slick: {
    id: 'r_slick',
    name: 'Pirelli Trofeo RS Track Slick',
    dryGrip: 1.36,
    wetGrip: 0.62,
    snowGrip: 0.20,
    iceGrip: 0.12,
    speedRatingKmh: 650,
    crr: 0.012,
  },
};

export interface VehicleSpec {
  id: string;
  make: string;
  name: string;
  year: number;
  category: Exclude<VehicleCategory, 'all'>;
  originNote: string;
  blurb: string;
  // Real 3D High-Poly GLB Asset (verified HTTP 200 on jsDelivr CDN!)
  glbUrl: string;
  glbYawRad: number; // Exact yaw rotation so vehicle faces +X down highway
  useDraco: boolean;
  paintableMatPattern?: string; // Regex matching body paint materials
  addTrailer?: boolean; // Heavy truck tandem cargo unit
  // Real Physical Dimensions & Mass
  mass: number; // Curb weight (kg)
  maxBallastKg: number;
  lengthMm: number;
  widthMm: number;
  heightMm: number;
  wheelbaseMm: number;
  frontWeightPct: number; // e.g. 42 for mid-engine, 54 for front-engine SUV
  cgHeightMm: number; // Center of gravity height above ground
  // Powertrain & Aero
  powertrain: PowertrainKind;
  powerKW: number;
  horsepower: number;
  peakTorqueNm: number;
  idleRpm: number;
  redlineRpm: number;
  gearRatios: number[];
  finalDrive: number;
  drive: Drive;
  cd: number;
  frontalArea: number;
  liftCoeff: number; // negative = downforce
  hasAirBrake?: boolean;
  hasChute?: boolean;
  airBrakeLagS?: number; // pneumatic delay on heavy commercial air brakes
  // Tires & Brakes Engineering Specs
  tireSizeSpec: string;
  factoryPsi: number;
  minPsi: number;
  maxPsi: number;
  defaultTire: TireCompoundId;
  rotorSpec: string;
  caliperSpec: string;
  defaultBrake: BrakeKitId;
  maxBrakeTorqueNm: number;
  // Jolt Geometry Helpers (derived in metres)
  length: number;
  width: number;
  height: number;
  wheelRadius: number;
  wheelWidth: number;
  axles: number[];
  steeredAxles: number[];
  drivenAxles: number[];
  suspMin: number;
  suspMax: number;
  suspFreq: number;
  suspDamp: number;
  antiRollStiffness: number;
  comDrop: number;
  color: number;
}

export const VEHICLES: VehicleSpec[] = [
  {
    id: 'ferrari-458',
    make: 'Ferrari',
    name: '458 Italia Coupe',
    year: 2015,
    category: 'supercar',
    originNote: '4.5L NA V8 · Mid-Engine Benchmark',
    blurb: '1,485 kg mid-engine weight balance (42/58) with 398 mm Brembo carbon-ceramics. Laser-precise threshold feel.',
    glbUrl: 'https://cdn.jsdelivr.net/gh/mrdoob/three.js@r188/examples/models/gltf/ferrari.glb',
    glbYawRad: -Math.PI / 2,
    useDraco: true,
    paintableMatPattern: '^body$',
    mass: 1485,
    maxBallastKg: 300,
    lengthMm: 4527,
    widthMm: 1937,
    heightMm: 1213,
    wheelbaseMm: 2650,
    frontWeightPct: 42,
    cgHeightMm: 445,
    powertrain: 'ice',
    powerKW: 419,
    horsepower: 562,
    peakTorqueNm: 540,
    idleRpm: 1050,
    redlineRpm: 9000,
    gearRatios: [3.08, 2.18, 1.63, 1.29, 1.03, 0.84, 0.69],
    finalDrive: 4.18,
    drive: 'RWD',
    cd: 0.33,
    frontalArea: 1.98,
    liftCoeff: -0.42,
    hasAirBrake: false,
    tireSizeSpec: '235/35ZR20 F · 295/35ZR20 R',
    factoryPsi: 32,
    minPsi: 20,
    maxPsi: 48,
    defaultTire: 'oem_summer',
    rotorSpec: '398 mm F / 360 mm R Brembo CCM',
    caliperSpec: '6-Piston Aluminum Monobloc',
    defaultBrake: 'carbon_ceramic',
    maxBrakeTorqueNm: 4400,
    length: 4.53,
    width: 1.94,
    height: 1.21,
    wheelRadius: 0.34,
    wheelWidth: 0.285,
    axles: [1.33, -1.32],
    steeredAxles: [0],
    drivenAxles: [1],
    suspMin: 0.08,
    suspMax: 0.24,
    suspFreq: 3.0,
    suspDamp: 0.72,
    antiRollStiffness: 5200,
    comDrop: 0.22,
    color: 0xd91e18,
  },
  {
    id: 'bmw-m2-g87',
    make: 'BMW',
    name: 'M2 Coupe (G87)',
    year: 2024,
    category: 'coupe',
    originNote: '3.0L S58 Twin-Turbo I6 · Canadian Enthusiast Pick',
    blurb: '1,725 kg German muscle coupe on 275/285 rubber. Compound iron rotors bite hard cold, but watch fade past 580°C.',
    glbUrl: 'https://cdn.jsdelivr.net/gh/jiaxiantao/3d-car-viewing@main/public/models/market/sedan-mainstream.glb',
    glbYawRad: Math.PI / 2,
    useDraco: true,
    paintableMatPattern: 'Coloured_Material',
    mass: 1725,
    maxBallastKg: 400,
    lengthMm: 4580,
    widthMm: 1887,
    heightMm: 1403,
    wheelbaseMm: 2747,
    frontWeightPct: 52,
    cgHeightMm: 495,
    powertrain: 'ice',
    powerKW: 353,
    horsepower: 473,
    peakTorqueNm: 600,
    idleRpm: 800,
    redlineRpm: 7200,
    gearRatios: [5.0, 3.2, 2.14, 1.72, 1.31, 1.0, 0.82, 0.64],
    finalDrive: 3.15,
    drive: 'RWD',
    cd: 0.34,
    frontalArea: 2.24,
    liftCoeff: -0.1,
    tireSizeSpec: '275/35ZR19 F · 285/30ZR20 R',
    factoryPsi: 33,
    minPsi: 20,
    maxPsi: 50,
    defaultTire: 'oem_summer',
    rotorSpec: '380 mm F / 370 mm R M-Compound Iron',
    caliperSpec: '6-Piston Fixed M-Caliper',
    defaultBrake: 'slotted_track',
    maxBrakeTorqueNm: 4100,
    length: 4.58,
    width: 1.89,
    height: 1.4,
    wheelRadius: 0.34,
    wheelWidth: 0.275,
    axles: [1.37, -1.37],
    steeredAxles: [0],
    drivenAxles: [1],
    suspMin: 0.1,
    suspMax: 0.28,
    suspFreq: 2.6,
    suspDamp: 0.66,
    antiRollStiffness: 3800,
    comDrop: 0.24,
    color: 0x38bdf8,
  },
  {
    id: 'su7-max-ev',
    make: 'Xiaomi EV',
    name: 'SU7 Max Dual-Motor AWD',
    year: 2024,
    category: 'ev',
    originNote: '663 hp Dual-Motor Hyper-EV · 0.195 Cd',
    blurb: 'Ultra-slippery 0.195 Cd aero with 2,205 kg battery mass. Heavy kinetic energy tests Brembo rotors to their thermal limit.',
    glbUrl: 'https://cdn.jsdelivr.net/gh/jiaxiantao/3d-car-viewing@main/public/models/market/2024_xiaomi_su7_max.glb',
    glbYawRad: Math.PI / 2,
    useDraco: false,
    paintableMatPattern: 'CarPaint_SU7_Base',
    mass: 2205,
    maxBallastKg: 450,
    lengthMm: 4997,
    widthMm: 1963,
    heightMm: 1440,
    wheelbaseMm: 3000,
    frontWeightPct: 50,
    cgHeightMm: 440,
    powertrain: 'ev',
    powerKW: 495,
    horsepower: 663,
    peakTorqueNm: 838,
    idleRpm: 0,
    redlineRpm: 19000,
    gearRatios: [9.8, 6.2],
    finalDrive: 1.0,
    drive: 'AWD',
    cd: 0.195,
    frontalArea: 2.32,
    liftCoeff: -0.18,
    hasAirBrake: true,
    tireSizeSpec: '245/40ZR20 F · 265/40ZR20 R',
    factoryPsi: 38,
    minPsi: 24,
    maxPsi: 52,
    defaultTire: 'oem_summer',
    rotorSpec: '390 mm Ventilated Iron + 0.3g Motor Regen',
    caliperSpec: '4-Piston Brembo Fixed',
    defaultBrake: 'slotted_track',
    maxBrakeTorqueNm: 4500,
    length: 5.0,
    width: 1.96,
    height: 1.44,
    wheelRadius: 0.35,
    wheelWidth: 0.255,
    axles: [1.5, -1.5],
    steeredAxles: [0],
    drivenAxles: [0, 1],
    suspMin: 0.1,
    suspMax: 0.3,
    suspFreq: 2.5,
    suspDamp: 0.68,
    antiRollStiffness: 4000,
    comDrop: 0.32,
    color: 0x0ea5e9,
  },
  {
    id: 'rivian-r1s',
    make: 'Rivian',
    name: 'R1S Quad-Motor AWD',
    year: 2024,
    category: 'suv',
    originNote: '835 hp Electric 4×4 SUV · BC & Rockies Staple',
    blurb: '3,170 kg of electric mass! At 300 km/h it carries 11.0 MJ of kinetic energy — you MUST brake early and hold threshold.',
    glbUrl: 'https://cdn.jsdelivr.net/gh/vinayanand3/jeep-threejs-3d@main/rivian_r1s.glb',
    glbYawRad: Math.PI / 2,
    useDraco: false,
    paintableMatPattern: '^Body$',
    mass: 3170,
    maxBallastKg: 600,
    lengthMm: 5100,
    widthMm: 2078,
    heightMm: 1873,
    wheelbaseMm: 3075,
    frontWeightPct: 51,
    cgHeightMm: 640,
    powertrain: 'ev',
    powerKW: 623,
    horsepower: 835,
    peakTorqueNm: 1231,
    idleRpm: 0,
    redlineRpm: 18500,
    gearRatios: [10.5, 6.8],
    finalDrive: 1.0,
    drive: 'AWD',
    cd: 0.30,
    frontalArea: 3.35,
    liftCoeff: 0.08,
    tireSizeSpec: '275/50R22 Pirelli Scorpion All-Terrain',
    factoryPsi: 48,
    minPsi: 30,
    maxPsi: 62,
    defaultTire: 'allweather',
    rotorSpec: '395 mm Heavy-Duty Vented Iron + Regen',
    caliperSpec: '6-Piston Heavy EV Caliper',
    defaultBrake: 'oem_iron',
    maxBrakeTorqueNm: 5400,
    length: 5.1,
    width: 2.08,
    height: 1.87,
    wheelRadius: 0.41,
    wheelWidth: 0.275,
    axles: [1.54, -1.53],
    steeredAxles: [0],
    drivenAxles: [0, 1],
    suspMin: 0.14,
    suspMax: 0.42,
    suspFreq: 1.95,
    suspDamp: 0.62,
    antiRollStiffness: 3400,
    comDrop: 0.3,
    color: 0x2f6b4f,
  },
  {
    id: 'amg-g63',
    make: 'Mercedes-AMG',
    name: 'G 63 4MATIC V8',
    year: 2025,
    category: 'suv',
    originNote: '4.0L Biturbo V8 · Toronto & Vancouver Icon',
    blurb: '2,560 kg body-on-frame brick (0.54 Cd, 710 mm CG). Pitches dramatically under braking and boils factory iron discs fast.',
    glbUrl: 'https://cdn.jsdelivr.net/gh/jiaxiantao/3d-car-viewing@main/public/models/market/2025_mercedes-benz_g-class_amg_g_63.glb',
    glbYawRad: Math.PI / 2,
    useDraco: false,
    paintableMatPattern: 'MMAT_CarPaint',
    mass: 2560,
    maxBallastKg: 550,
    lengthMm: 4873,
    widthMm: 1984,
    heightMm: 1966,
    wheelbaseMm: 2890,
    frontWeightPct: 54,
    cgHeightMm: 710,
    powertrain: 'ice',
    powerKW: 430,
    horsepower: 577,
    peakTorqueNm: 850,
    idleRpm: 750,
    redlineRpm: 6800,
    gearRatios: [5.35, 3.24, 2.25, 1.64, 1.21, 1.0, 0.86, 0.72, 0.60],
    finalDrive: 3.45,
    drive: 'AWD',
    cd: 0.54,
    frontalArea: 3.28,
    liftCoeff: 0.16,
    tireSizeSpec: '295/40ZR22 Continental SportContact',
    factoryPsi: 39,
    minPsi: 24,
    maxPsi: 55,
    defaultTire: 'allweather',
    rotorSpec: '400 mm F / 370 mm R Cross-Drilled Iron',
    caliperSpec: '6-Piston AMG Red Fixed',
    defaultBrake: 'oem_iron',
    maxBrakeTorqueNm: 4900,
    length: 4.87,
    width: 1.98,
    height: 1.97,
    wheelRadius: 0.39,
    wheelWidth: 0.295,
    axles: [1.45, -1.44],
    steeredAxles: [0],
    drivenAxles: [0, 1],
    suspMin: 0.14,
    suspMax: 0.42,
    suspFreq: 1.9,
    suspDamp: 0.6,
    antiRollStiffness: 3200,
    comDrop: 0.28,
    color: 0x1e293b,
  },
  {
    id: 'brabus-g900',
    make: 'Brabus',
    name: '900 Rocket Edition 4×4',
    year: 2024,
    category: 'suv',
    originNote: '900 hp 4.5L Twin-Turbo V8 · Carbon Widebody',
    blurb: '900 hp / 1,250 Nm widebody monster on 305-section 23-inch rubber with upgraded carbon-ceramic stopping power.',
    glbUrl: 'https://cdn.jsdelivr.net/gh/jiaxiantao/3d-car-viewing@main/public/models/market/offroad-mainstream.glb',
    glbYawRad: Math.PI / 2,
    useDraco: true,
    mass: 2640,
    maxBallastKg: 550,
    lengthMm: 4890,
    widthMm: 2040,
    heightMm: 1960,
    wheelbaseMm: 2890,
    frontWeightPct: 54,
    cgHeightMm: 685,
    powertrain: 'ice',
    powerKW: 662,
    horsepower: 900,
    peakTorqueNm: 1250,
    idleRpm: 800,
    redlineRpm: 7000,
    gearRatios: [5.35, 3.24, 2.25, 1.64, 1.21, 1.0, 0.86, 0.72, 0.60],
    finalDrive: 3.3,
    drive: 'AWD',
    cd: 0.51,
    frontalArea: 3.36,
    liftCoeff: 0.05,
    tireSizeSpec: '305/35ZR23 Yokohama Advan Sport',
    factoryPsi: 41,
    minPsi: 26,
    maxPsi: 56,
    defaultTire: 'oem_summer',
    rotorSpec: '410 mm Carbon-Ceramic Vented Discs',
    caliperSpec: '6-Piston Brabus Monobloc',
    defaultBrake: 'carbon_ceramic',
    maxBrakeTorqueNm: 5600,
    length: 4.89,
    width: 2.04,
    height: 1.96,
    wheelRadius: 0.4,
    wheelWidth: 0.305,
    axles: [1.45, -1.44],
    steeredAxles: [0],
    drivenAxles: [0, 1],
    suspMin: 0.13,
    suspMax: 0.38,
    suspFreq: 2.15,
    suspDamp: 0.65,
    antiRollStiffness: 4100,
    comDrop: 0.28,
    color: 0x0f172a,
  },
  {
    id: 'lambo-aventador',
    make: 'Lamborghini',
    name: 'Aventador LP 780-4',
    year: 2022,
    category: 'supercar',
    originNote: '6.5L NA V12 AWD · Active Aero Airbrake',
    blurb: '780 hp screaming V12 with AWD traction, 355-width rear steamrollers, active aero rear wing & massive 400 mm CCM brakes.',
    glbUrl: 'https://cdn.jsdelivr.net/gh/moizahmad418/aventador-3d-configurator@main/src/static/assets/aventador/model.glb',
    glbYawRad: Math.PI,
    useDraco: false,
    paintableMatPattern: 'Mt_Body',
    mass: 1550,
    maxBallastKg: 250,
    lengthMm: 4868,
    widthMm: 2098,
    heightMm: 1136,
    wheelbaseMm: 2700,
    frontWeightPct: 43,
    cgHeightMm: 420,
    powertrain: 'ice',
    powerKW: 574,
    horsepower: 770,
    peakTorqueNm: 720,
    idleRpm: 1100,
    redlineRpm: 8700,
    gearRatios: [3.91, 2.44, 1.81, 1.46, 1.19, 0.97, 0.84],
    finalDrive: 2.86,
    drive: 'AWD',
    cd: 0.33,
    frontalArea: 1.95,
    liftCoeff: -0.78,
    hasAirBrake: true,
    tireSizeSpec: '255/30ZR20 F · 355/25ZR21 R Pirelli P Zero Corsa',
    factoryPsi: 33,
    minPsi: 22,
    maxPsi: 48,
    defaultTire: 'r_slick',
    rotorSpec: '400 mm F / 380 mm R CCM Carbon-Ceramic',
    caliperSpec: '6-Piston F / 4-Piston R Monobloc',
    defaultBrake: 'carbon_ceramic',
    maxBrakeTorqueNm: 5200,
    length: 4.87,
    width: 2.1,
    height: 1.14,
    wheelRadius: 0.35,
    wheelWidth: 0.335,
    axles: [1.35, -1.35],
    steeredAxles: [0],
    drivenAxles: [0, 1],
    suspMin: 0.08,
    suspMax: 0.22,
    suspFreq: 3.3,
    suspDamp: 0.74,
    antiRollStiffness: 6200,
    comDrop: 0.2,
    color: 0xf59e0b,
  },
  {
    id: 'northstar-x600',
    make: 'Khronos / Northstar',
    name: 'X-600 Aero Streamliner',
    year: 2026,
    category: 'supercar',
    originNote: '1,850 hp Hybrid Turbine · 500–600 km/h Vmax King',
    blurb: '1,360 kg ground-effect prototype with 1.4g active airbrake + automatic 450+ km/h drogue chute for surviving Trap 600.',
    glbUrl: 'https://cdn.jsdelivr.net/gh/KhronosGroup/glTF-Sample-Assets@main/Models/CarConcept/glTF-Binary/CarConcept.glb',
    glbYawRad: Math.PI / 2,
    useDraco: false,
    paintableMatPattern: 'Paint',
    mass: 1360,
    maxBallastKg: 250,
    lengthMm: 4620,
    widthMm: 2050,
    heightMm: 1120,
    wheelbaseMm: 2780,
    frontWeightPct: 44,
    cgHeightMm: 390,
    powertrain: 'jet',
    powerKW: 1380,
    horsepower: 1850,
    peakTorqueNm: 1650,
    idleRpm: 1400,
    redlineRpm: 11500,
    gearRatios: [2.9, 2.05, 1.52, 1.18, 0.94, 0.76, 0.62],
    finalDrive: 2.65,
    drive: 'AWD',
    cd: 0.21,
    frontalArea: 1.78,
    liftCoeff: -1.15,
    hasAirBrake: true,
    hasChute: true,
    tireSizeSpec: '325/25ZR21 Carbon-Belted 650 km/h LSR',
    factoryPsi: 44,
    minPsi: 28,
    maxPsi: 58,
    defaultTire: 'r_slick',
    rotorSpec: '420 mm F / 400 mm R Brembo CCM-R + Airbrake',
    caliperSpec: '8-Piston Titanium Endurance',
    defaultBrake: 'carbon_ceramic',
    maxBrakeTorqueNm: 5800,
    length: 4.62,
    width: 2.05,
    height: 1.12,
    wheelRadius: 0.35,
    wheelWidth: 0.325,
    axles: [1.39, -1.39],
    steeredAxles: [0],
    drivenAxles: [0, 1],
    suspMin: 0.07,
    suspMax: 0.2,
    suspFreq: 3.6,
    suspDamp: 0.78,
    antiRollStiffness: 7200,
    comDrop: 0.18,
    color: 0xb91c1c,
  },
  {
    id: 'freight-heavy-rig',
    make: 'Trans-Canada Freight',
    name: 'Class-8 Heavy Haul Rig',
    year: 2024,
    category: 'heavy',
    originNote: '18.5t Empty / 36.3t Loaded · 0.45s Air-Brake Lag!',
    blurb: '18,500 kg commercial hauler (loadable to 36,300 kg!). Pneumatic air brakes take 0.45s to build pressure — brake early or obliterate the wall!',
    glbUrl: 'https://cdn.jsdelivr.net/gh/KhronosGroup/glTF-Sample-Assets@main/Models/CesiumMilkTruck/glTF-Binary/CesiumMilkTruck.glb',
    glbYawRad: Math.PI / 2,
    useDraco: false,
    addTrailer: true,
    mass: 18500,
    maxBallastKg: 17800, // Full 36,300 kg Trans-Canada loaded weight!
    lengthMm: 10800,
    widthMm: 2550,
    heightMm: 3350,
    wheelbaseMm: 6200,
    frontWeightPct: 46,
    cgHeightMm: 1280,
    powertrain: 'diesel',
    powerKW: 451,
    horsepower: 605,
    peakTorqueNm: 2780,
    idleRpm: 600,
    redlineRpm: 2150,
    gearRatios: [11.5, 8.2, 5.9, 4.3, 3.1, 2.25, 1.62, 1.18, 0.86],
    finalDrive: 3.55,
    drive: 'RWD',
    cd: 0.64,
    frontalArea: 8.6,
    liftCoeff: 0.04,
    airBrakeLagS: 0.45,
    tireSizeSpec: '11R22.5 Michelin X Line Energy Dual-Axle',
    factoryPsi: 100,
    minPsi: 65,
    maxPsi: 125,
    defaultTire: 'allweather',
    rotorSpec: '430 mm Bendix Pneumatic Air Disc (0.45s Lag)',
    caliperSpec: 'Dual-Chamber Air Actuator',
    defaultBrake: 'oem_iron',
    maxBrakeTorqueNm: 24000,
    length: 10.8,
    width: 2.55,
    height: 3.35,
    wheelRadius: 0.51,
    wheelWidth: 0.31,
    axles: [3.8, -1.2, -3.4],
    steeredAxles: [0],
    drivenAxles: [1, 2],
    suspMin: 0.16,
    suspMax: 0.45,
    suspFreq: 1.55,
    suspDamp: 0.65,
    antiRollStiffness: 18000,
    comDrop: 0.35,
    color: 0xe2e8f0,
  },
];

export const vehicleById = (id: string) => VEHICLES.find((v) => v.id === id);

export function defaultTuningFor(spec: VehicleSpec): TuningConfig {
  return {
    tirePsi: spec.factoryPsi,
    tireCompound: spec.defaultTire,
    brakeKit: spec.defaultBrake,
    absOn: false, // Signature mechanical gameplay: Manual [SPACEBAR] threshold braking by default (1-click ABS toggle in HUD!)
    ballastKg: 0,
    brakeBias: spec.frontWeightPct >= 50 ? 0.66 : 0.61,
  };
}

export interface TirePressureDiagnosis {
  optimalPsi: number;
  deltaPsi: number;
  contactPatchEfficiency: number; // 0.68 .. 1.00
  lockupThreshold: number; // 0.58 .. 0.94 brake demand before wheel lockup
  hydroplaneSpeedKmh: number; // Vp = 16.65 * sqrt(PSI)
  blowoutRisk: 'LOW' | 'MODERATE' | 'CRITICAL';
  statusLabel: 'OPTIMAL' | 'UNDER-INFLATED' | 'OVER-INFLATED';
}

export function diagnoseTirePressure(
  spec: VehicleSpec,
  tuning: TuningConfig,
  biomeId: BiomeId,
  surfaceOverride?: Surface,
): TirePressureDiagnosis {
  const biome = BIOMES[biomeId];
  const surface = surfaceOverride ?? biome.defaultSurface;
  // Cold ambient pressure compensation (+1 PSI per 6°C below 18°C)
  const coldOffset = clamp((18 - biome.tempC) / 6, -1.5, 6.5);
  // Wet wants +2 PSI to evacuate standing water; snow/ice wants -3.5 PSI for wider footprint
  const surfaceOffset = surface === 'wet' ? 2.0 : surface === 'snow' ? -3.0 : surface === 'ice' ? -4.0 : 0;
  // Load offset (+1 PSI per 8% mass added)
  const loadRatio = tuning.ballastKg / Math.max(1000, spec.mass);
  const loadOffset = loadRatio * (spec.factoryPsi * 0.25);

  const optimalPsi = Math.round((spec.factoryPsi + coldOffset + surfaceOffset + loadOffset) * 2) / 2;
  const deltaPsi = tuning.tirePsi - optimalPsi;
  const span = spec.factoryPsi > 70 ? 22 : 11; // commercial truck vs passenger tire tolerance
  const normErr = Math.abs(deltaPsi) / span;

  // Bell-curve contact patch grip efficiency
  const contactPatchEfficiency = clamp(1 - normErr * normErr * 0.24, 0.70, 1.0);

  // Over-inflated tires shrink contact center and lock up MUCH easier under Spacebar!
  const overPenalty = deltaPsi > 0 ? clamp(deltaPsi / (span * 1.4), 0, 0.24) : clamp(-deltaPsi / (span * 2.5), 0, 0.10);
  const lockupThreshold = clamp(0.90 - overPenalty, 0.58, 0.93);

  // NASA Horne hydroplaning onset: Vp (km/h) ≈ 16.65 * sqrt(PSI)
  const hydroplaneSpeedKmh = Math.round(16.65 * Math.sqrt(Math.max(12, tuning.tirePsi)));

  const blowoutRisk: 'LOW' | 'MODERATE' | 'CRITICAL' =
    deltaPsi < -span * 0.75 ? 'CRITICAL' : deltaPsi < -span * 0.4 ? 'MODERATE' : 'LOW';

  const statusLabel: 'OPTIMAL' | 'UNDER-INFLATED' | 'OVER-INFLATED' =
    Math.abs(deltaPsi) <= (spec.factoryPsi > 70 ? 4 : 1.5)
      ? 'OPTIMAL'
      : deltaPsi < 0
        ? 'UNDER-INFLATED'
        : 'OVER-INFLATED';

  return {
    optimalPsi,
    deltaPsi,
    contactPatchEfficiency,
    lockupThreshold,
    hydroplaneSpeedKmh,
    blowoutRisk,
    statusLabel,
  };
}

export interface EffectiveVehicleSpec extends VehicleSpec {
  effectiveMass: number;
  effectiveCdA: number;
  tire: TireCompoundSpec;
  psiDiag: TirePressureDiagnosis;
  brakeFadeTempC: number;
  brakePowerMult: number;
  activeAirBrake: boolean;
  absOn: boolean;
  brakeBias: number;
  predictedStopDistM: number;
}

export function resolveVehicleSpec(
  base: VehicleSpec,
  tuning: TuningConfig,
  biomeId: BiomeId = 'shield',
  targetKmh = 300,
  surfaceOverride?: Surface,
): EffectiveVehicleSpec {
  const biome = BIOMES[biomeId];
  const surface = surfaceOverride ?? biome.defaultSurface;
  const effectiveMass = Math.max(900, base.mass + tuning.ballastKg);
  const effectiveCdA = base.cd * base.frontalArea;
  const tire = TIRE_COMPOUNDS[tuning.tireCompound];
  const psiDiag = diagnoseTirePressure(base, tuning, biomeId, surfaceOverride);

  const brakeFadeTempC =
    tuning.brakeKit === 'oem_iron' ? 540 : tuning.brakeKit === 'slotted_track' ? 690 : 1040;
  const brakePowerMult =
    tuning.brakeKit === 'oem_iron' ? 1.0 : tuning.brakeKit === 'slotted_track' ? 1.12 : 1.26;
  const activeAirBrake = Boolean(base.hasAirBrake);

  // Analytical 0-Stop Braking Distance Estimate from targetKmh (matches Jolt + 480 Hz brake model)
  const tireMu =
    surface === 'dry' ? tire.dryGrip : surface === 'wet' ? tire.wetGrip : surface === 'snow' ? tire.snowGrip : tire.iceGrip;
  const effMu = tireMu * psiDiag.contactPatchEfficiency * brakePowerMult * 0.94;

  let v = targetKmh / 3.6;
  let dist = v * ((base.airBrakeLagS ?? 0.04) + 0.14); // pneumatic/hydraulic ramp-up distance
  const dt = 0.05;
  let rotorT = Math.max(35, biome.tempC + 25);
  const heatCap = (brakeFadeTempC > 900 ? 7400 : 4600) * clamp(effectiveMass / 1650, 0.85, 2.2);
  while (v > 0.5 && dist < 2500) {
    const q = 0.5 * 1.225 * v * v;
    const drag = q * (effectiveCdA + (activeAirBrake ? 1.05 : 0) + (base.hasChute && v > 85 ? 4.8 : 0));
    const downforce = q * (-base.liftCoeff * base.frontalArea + (activeAirBrake ? 1.15 : 0));
    const fade = clamp(1 - Math.max(0, rotorT - brakeFadeTempC) / 350, 0.38, 1.0);
    const hydro = surface === 'wet' && v * 3.6 > psiDiag.hydroplaneSpeedKmh
      ? clamp((v * 3.6 - psiDiag.hydroplaneSpeedKmh) / 140, 0, 0.55)
      : 0;
    const normalN = Math.max(effectiveMass * G * 0.4, effectiveMass * G + Math.max(0, downforce));
    const decel = (drag + normalN * effMu * fade * (1 - hydro)) / effectiveMass;
    rotorT += (normalN * effMu * v * 0.58 * dt) / heatCap;
    v = Math.max(0, v - decel * dt);
    dist += v * dt;
  }

  return {
    ...base,
    effectiveMass,
    effectiveCdA,
    tire,
    psiDiag,
    brakeFadeTempC,
    brakePowerMult,
    activeAirBrake,
    absOn: tuning.absOn,
    brakeBias: tuning.brakeBias,
    predictedStopDistM: Math.round(dist),
  };
}
