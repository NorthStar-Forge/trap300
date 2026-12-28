// IP-Safe Canadian Fictional OEM Vehicle Catalog & Garage Build/Tuning Spec.
// Real-world Canadian physical dynamics (mass, torque curves, gearing, Cd, frontal area,
// lift/downforce, brake thermal mass, tire speed ratings, ON/QC 105 km/h commercial ECM limiters).

export type Drive = 'FWD' | 'RWD' | 'AWD';
export type PowertrainKind = 'ice' | 'diesel' | 'ev' | 'jet';
export type VehicleCategory = 'everyday' | 'pickup' | 'performance' | 'hyper' | 'commercial' | 'canadian';
export type BodyStyle =
  | 'sedan'
  | 'pickup'
  | 'rally'
  | 'police'
  | 'muscle'
  | 'ev_sedan'
  | 'supercar'
  | 'hypercar'
  | 'semi'
  | 'snowplow'
  | 'resurfacer'
  | 'jet_lsr';

export type TireCompoundId = 'allseason' | 'winter' | 'semislick' | 'proto530' | 'lsr_solid';
export type PowerStageId = 'stock' | 'stage1' | 'twinturbo' | 'hyperbuild' | 'jato';
export type BrakeKitId = 'steel' | 'carbon' | 'airbrake';
export type AeroKitId = 'stock' | 'vmax' | 'downforce';

export interface TuningConfig {
  powerStage: PowerStageId;
  ecmDelete: boolean;
  tireCompound: TireCompoundId;
  brakeKit: BrakeKitId;
  aeroKit: AeroKitId;
  ballastKg: number; // -200 to +600 (or +27500 B-train for semi)
  brakeBias: number; // 0.55..0.78 front brake proportion
  transmission: 'auto' | 'manual';
  bTrainLoad?: boolean; // Semi only: upgrades 36t rig -> 63.5t Canadian 8-axle B-Train!
}

export interface TireCompoundSpec {
  id: TireCompoundId;
  name: string;
  dryGrip: number;
  wetGrip: number;
  snowGrip: number;
  iceGrip: number;
  pressureKpa: number; // affects NASA Horne hydroplaning Vp = 6.34 * sqrt(kPa)
  speedRatingKmh: number;
  crr: number;
  blurb: string;
}

export const TIRE_COMPOUNDS: Record<TireCompoundId, TireCompoundSpec> = {
  allseason: {
    id: 'allseason',
    name: 'All-Season (H-Rated)',
    dryGrip: 1.0,
    wetGrip: 0.78,
    snowGrip: 0.44,
    iceGrip: 0.16,
    pressureKpa: 235,
    speedRatingKmh: 220,
    crr: 0.012,
    blurb: 'Balanced street rubber. Blows out if pushed past 255 km/h.',
  },
  winter: {
    id: 'winter',
    name: 'Studded Canadian Winter',
    dryGrip: 0.92,
    wetGrip: 0.84,
    snowGrip: 0.78,
    iceGrip: 0.52,
    pressureKpa: 245,
    speedRatingKmh: 210,
    crr: 0.015,
    blurb: 'Metal studs bite hard into Coquihalla snow & Arctic black ice.',
  },
  semislick: {
    id: 'semislick',
    name: 'Track Semi-Slick (Y)',
    dryGrip: 1.28,
    wetGrip: 0.64,
    snowGrip: 0.22,
    iceGrip: 0.08,
    pressureKpa: 260,
    speedRatingKmh: 360,
    crr: 0.013,
    blurb: 'Huge dry launch & braking bite; terrible on snow/ice.',
  },
  proto530: {
    id: 'proto530',
    name: 'Carbon-Belted Vmax (530)',
    dryGrip: 1.34,
    wetGrip: 0.68,
    snowGrip: 0.34,
    iceGrip: 0.24,
    pressureKpa: 320,
    speedRatingKmh: 540,
    crr: 0.011,
    blurb: 'Reinforced hypercar casing engineered for 500+ km/h standing waves.',
  },
  lsr_solid: {
    id: 'lsr_solid',
    name: 'Forged Aluminum LSR (650+)',
    dryGrip: 0.62,
    wetGrip: 0.42,
    snowGrip: 0.18,
    iceGrip: 0.12,
    pressureKpa: 900,
    speedRatingKmh: 780,
    crr: 0.008,
    blurb: 'Zero blowout risk past 600 km/h, but low cornering & braking grip!',
  },
};

export interface VehicleSpec {
  id: string;
  brand: string;
  name: string;
  category: VehicleCategory;
  blurb: string;
  canadianNote: string;
  style: BodyStyle;
  powertrain: PowertrainKind;
  freeTier: boolean;
  mass: number; // kg curb/loaded
  powerKW: number;
  peakTorqueNm: number;
  idleRpm: number;
  redlineRpm: number;
  shiftUpRpm: number;
  shiftDownRpm: number;
  gearRatios: number[];
  finalDrive: number;
  jetThrustN?: number; // direct axial thrust (N) for Jet LSR
  hasChute?: boolean; // drogue parachute for 600 km/h stops
  hasAirBrake?: boolean; // active rear wing airbrake
  hasJakeBrake?: boolean; // compression-release retarder
  airBrakeLagS?: number; // pneumatic delay for heavy semis (~0.42s)
  cd: number;
  frontalArea: number; // m^2
  sideArea: number; // m^2 (crosswind sensitivity)
  liftCoeff: number; // + positive lift (sedans!), - negative downforce (hypercars!)
  crr: number;
  drive: Drive;
  defaultTire: TireCompoundId;
  defaultBrake: BrakeKitId;
  governorKmh: number;
  ungovernedCapKmh: number;
  maxSteerDeg: number;
  maxBrakeTorqueNm: number; // per wheel baseline
  length: number;
  width: number;
  height: number;
  wheelRadius: number;
  wheelWidth: number;
  axles: number[]; // x offsets from chassis centre (front positive, rear negative)
  steeredAxles: number[];
  drivenAxles: number[];
  suspMin: number;
  suspMax: number;
  suspFreq: number; // Hz
  suspDamp: number; // damping ratio 0.3..0.8
  antiRollStiffness: number; // N/m
  comDrop: number; // metres below box centre
  color: number;
  accentColor: number;
}

export const VEHICLES: VehicleSpec[] = [
  {
    id: 'kuroda-pulse',
    brand: 'Kuroda Auto',
    name: 'Pulse RS Sedan',
    category: 'everyday',
    blurb: 'Canada’s everyday commuter icon. Reliable, sensible, outgunned — unless tuned.',
    canadianNote: 'Civic / Corolla everyday benchmark · Stock Trap 200',
    style: 'sedan',
    powertrain: 'ice',
    freeTier: true,
    mass: 1390,
    powerKW: 155,
    peakTorqueNm: 255,
    idleRpm: 800,
    redlineRpm: 6800,
    shiftUpRpm: 6450,
    shiftDownRpm: 2600,
    gearRatios: [3.64, 2.08, 1.36, 1.02, 0.81, 0.66],
    finalDrive: 4.1,
    cd: 0.29,
    frontalArea: 2.22,
    sideArea: 4.9,
    liftCoeff: 0.22,
    crr: 0.012,
    drive: 'FWD',
    defaultTire: 'allseason',
    defaultBrake: 'steel',
    governorKmh: 215,
    ungovernedCapKmh: 380,
    maxSteerDeg: 32,
    maxBrakeTorqueNm: 2100,
    length: 4.68,
    width: 1.82,
    height: 1.15,
    wheelRadius: 0.33,
    wheelWidth: 0.225,
    axles: [1.38, -1.36],
    steeredAxles: [0],
    drivenAxles: [0],
    suspMin: 0.12,
    suspMax: 0.34,
    suspFreq: 2.1,
    suspDamp: 0.55,
    antiRollStiffness: 1800,
    comDrop: 0.22,
    color: 0x3b6fa0,
    accentColor: 0x161b22,
  },
  {
    id: 'boreal-b150',
    brand: 'Boreal Motors',
    name: 'B-150 4×4 Crew',
    category: 'pickup',
    blurb: 'Canada’s #1 half-ton pickup. 3.5L twin-turbo V6 torque with brick aerodynamics.',
    canadianNote: 'F-Series / Sierra / RAM class · Heavy momentum',
    style: 'pickup',
    powertrain: 'ice',
    freeTier: true,
    mass: 2380,
    powerKW: 320,
    peakTorqueNm: 690,
    idleRpm: 700,
    redlineRpm: 5800,
    shiftUpRpm: 5450,
    shiftDownRpm: 2000,
    gearRatios: [4.69, 2.98, 2.15, 1.77, 1.52, 1.27, 1.0, 0.85, 0.69],
    finalDrive: 3.55,
    cd: 0.42,
    frontalArea: 3.55,
    sideArea: 8.6,
    liftCoeff: 0.14,
    crr: 0.014,
    drive: 'AWD',
    defaultTire: 'allseason',
    defaultBrake: 'steel',
    governorKmh: 185,
    ungovernedCapKmh: 350,
    maxSteerDeg: 31,
    maxBrakeTorqueNm: 3400,
    length: 5.88,
    width: 2.04,
    height: 1.55,
    wheelRadius: 0.41,
    wheelWidth: 0.275,
    axles: [1.85, -1.85],
    steeredAxles: [0],
    drivenAxles: [0, 1],
    suspMin: 0.16,
    suspMax: 0.44,
    suspFreq: 1.75,
    suspDamp: 0.58,
    antiRollStiffness: 2600,
    comDrop: 0.28,
    color: 0xb92c27,
    accentColor: 0x1e2228,
  },
  {
    id: 'hokkaido-blizzard',
    brand: 'Hokkaido AWD',
    name: 'Blizzard ST Rally',
    category: 'performance',
    blurb: 'Symmetrical winter-stage weapon. Laughs at Coquihalla snow and black ice.',
    canadianNote: 'WRX / GR Corolla winter specialist · Studded AWD',
    style: 'rally',
    powertrain: 'ice',
    freeTier: true,
    mass: 1490,
    powerKW: 235,
    peakTorqueNm: 400,
    idleRpm: 850,
    redlineRpm: 7200,
    shiftUpRpm: 6800,
    shiftDownRpm: 3000,
    gearRatios: [3.45, 2.16, 1.48, 1.12, 0.88, 0.7],
    finalDrive: 4.11,
    cd: 0.33,
    frontalArea: 2.26,
    sideArea: 5.1,
    liftCoeff: -0.08,
    crr: 0.013,
    drive: 'AWD',
    defaultTire: 'winter',
    defaultBrake: 'steel',
    governorKmh: 255,
    ungovernedCapKmh: 390,
    maxSteerDeg: 33,
    maxBrakeTorqueNm: 2600,
    length: 4.55,
    width: 1.84,
    height: 1.18,
    wheelRadius: 0.33,
    wheelWidth: 0.245,
    axles: [1.34, -1.34],
    steeredAxles: [0],
    drivenAxles: [0, 1],
    suspMin: 0.12,
    suspMax: 0.36,
    suspFreq: 2.4,
    suspDamp: 0.62,
    antiRollStiffness: 2400,
    comDrop: 0.24,
    color: 0x1748a8,
    accentColor: 0xd4a62a,
  },
  {
    id: 'boreal-guardian',
    brand: 'Boreal Motors',
    name: 'Guardian NHP Pursuit',
    category: 'canadian',
    blurb: 'Northland Highway Patrol interceptor. Pursuit AWD, heavy-duty rotors & strobe bar.',
    canadianNote: 'Original NHP Highway Patrol Utility · 245 km/h',
    style: 'police',
    powertrain: 'ice',
    freeTier: true,
    mass: 2260,
    powerKW: 315,
    peakTorqueNm: 575,
    idleRpm: 750,
    redlineRpm: 6200,
    shiftUpRpm: 5850,
    shiftDownRpm: 2400,
    gearRatios: [4.69, 2.98, 2.14, 1.76, 1.52, 1.27, 1.0, 0.85, 0.69],
    finalDrive: 3.73,
    cd: 0.36,
    frontalArea: 2.95,
    sideArea: 7.4,
    liftCoeff: 0.1,
    crr: 0.013,
    drive: 'AWD',
    defaultTire: 'allseason',
    defaultBrake: 'carbon',
    governorKmh: 245,
    ungovernedCapKmh: 370,
    maxSteerDeg: 32,
    maxBrakeTorqueNm: 3600,
    length: 5.05,
    width: 2.0,
    height: 1.48,
    wheelRadius: 0.38,
    wheelWidth: 0.255,
    axles: [1.52, -1.52],
    steeredAxles: [0],
    drivenAxles: [0, 1],
    suspMin: 0.14,
    suspMax: 0.38,
    suspFreq: 2.2,
    suspDamp: 0.62,
    antiRollStiffness: 2900,
    comDrop: 0.28,
    color: 0x161c26,
    accentColor: 0xeef3f8,
  },
  {
    id: 'ironwood-hellhound',
    brand: 'Ironwood Motors',
    name: 'Hellhound 170',
    category: 'performance',
    blurb: '1,020 hp supercharged V8 on RWD rubber. Violent wheelspin, ferocious highway pull.',
    canadianNote: 'Supercharged drag muscle · Pure RWD throttle control',
    style: 'muscle',
    powertrain: 'ice',
    freeTier: false,
    mass: 1920,
    powerKW: 760,
    peakTorqueNm: 1280,
    idleRpm: 800,
    redlineRpm: 6600,
    shiftUpRpm: 6300,
    shiftDownRpm: 2500,
    gearRatios: [4.71, 3.14, 2.11, 1.67, 1.29, 1.0, 0.84, 0.67],
    finalDrive: 3.09,
    cd: 0.35,
    frontalArea: 2.38,
    sideArea: 5.5,
    liftCoeff: 0.12,
    crr: 0.013,
    drive: 'RWD',
    defaultTire: 'semislick',
    defaultBrake: 'carbon',
    governorKmh: 332,
    ungovernedCapKmh: 455,
    maxSteerDeg: 30,
    maxBrakeTorqueNm: 3500,
    length: 5.02,
    width: 1.98,
    height: 1.16,
    wheelRadius: 0.36,
    wheelWidth: 0.305,
    axles: [1.48, -1.48],
    steeredAxles: [0],
    drivenAxles: [1],
    suspMin: 0.11,
    suspMax: 0.32,
    suspFreq: 2.45,
    suspDamp: 0.64,
    antiRollStiffness: 3200,
    comDrop: 0.24,
    color: 0xd9480f,
    accentColor: 0x111317,
  },
  {
    id: 'voltaic-spulse',
    brand: 'Voltaic North',
    name: 'S-Pulse Tri-Motor',
    category: 'performance',
    blurb: 'Instant 1,400 Nm tri-motor electric launch. Crushes 0–300 km/h in silence.',
    canadianNote: 'Hyper-EV flagship · Cold-soak battery physics in Arctic',
    style: 'ev_sedan',
    powertrain: 'ev',
    freeTier: true,
    mass: 2180,
    powerKW: 770,
    peakTorqueNm: 1420,
    idleRpm: 0,
    redlineRpm: 18500,
    shiftUpRpm: 16200,
    shiftDownRpm: 6000,
    gearRatios: [12.5, 7.6], // 2-speed Taycan/Plaid hybrid gearbox for 330+ km/h!
    finalDrive: 1.0,
    cd: 0.21,
    frontalArea: 2.32,
    sideArea: 5.2,
    liftCoeff: -0.05,
    crr: 0.01,
    drive: 'AWD',
    defaultTire: 'semislick',
    defaultBrake: 'carbon',
    governorKmh: 330,
    ungovernedCapKmh: 450,
    maxSteerDeg: 31,
    maxBrakeTorqueNm: 3800,
    length: 4.98,
    width: 1.96,
    height: 1.12,
    wheelRadius: 0.35,
    wheelWidth: 0.275,
    axles: [1.48, -1.48],
    steeredAxles: [0],
    drivenAxles: [0, 1],
    suspMin: 0.1,
    suspMax: 0.3,
    suspFreq: 2.55,
    suspDamp: 0.68,
    antiRollStiffness: 3600,
    comDrop: 0.32, // heavy floor battery pack -> ultra-low CoM!
    color: 0xdbe3ec,
    accentColor: 0x0ea5e9,
  },
  {
    id: 'ironwood-apex',
    brand: 'Ironwood Motors',
    name: 'Apex ZR Supercar',
    category: 'performance',
    blurb: 'Mid-engine twin-turbo V8 track scalpel. Huge aero bite and razor-sharp braking.',
    canadianNote: '375 km/h supercar · Active aero & carbon rotors',
    style: 'supercar',
    powertrain: 'ice',
    freeTier: false,
    mass: 1620,
    powerKW: 795,
    peakTorqueNm: 1120,
    idleRpm: 950,
    redlineRpm: 8200,
    shiftUpRpm: 7900,
    shiftDownRpm: 3600,
    gearRatios: [3.2, 2.25, 1.68, 1.32, 1.05, 0.85, 0.71, 0.59],
    finalDrive: 3.42,
    hasAirBrake: true,
    cd: 0.32,
    frontalArea: 1.94,
    sideArea: 4.2,
    liftCoeff: -0.85,
    crr: 0.011,
    drive: 'RWD',
    defaultTire: 'semislick',
    defaultBrake: 'carbon',
    governorKmh: 378,
    ungovernedCapKmh: 470,
    maxSteerDeg: 28,
    maxBrakeTorqueNm: 3900,
    length: 4.68,
    width: 2.02,
    height: 0.92,
    wheelRadius: 0.34,
    wheelWidth: 0.315,
    axles: [1.38, -1.36],
    steeredAxles: [0],
    drivenAxles: [1],
    suspMin: 0.09,
    suspMax: 0.26,
    suspFreq: 3.0,
    suspDamp: 0.7,
    antiRollStiffness: 4600,
    comDrop: 0.2,
    color: 0xf59e0b,
    accentColor: 0x111317,
  },
  {
    id: 'nordik-valkyrie',
    brand: 'Nordik Engineering',
    name: 'Valkyrie Absolut',
    category: 'hyper',
    blurb: '1,600 hp carbon Vmax missile. Slippery 0.27 Cd, active airbrake, built for Trap 500.',
    canadianNote: '510+ km/h hypercar · Active 1.3g airbrake wing',
    style: 'hypercar',
    powertrain: 'ice',
    freeTier: true,
    mass: 1390,
    powerKW: 1195,
    peakTorqueNm: 1500,
    idleRpm: 1000,
    redlineRpm: 8600,
    shiftUpRpm: 8300,
    shiftDownRpm: 4000,
    gearRatios: [3.25, 2.32, 1.76, 1.38, 1.11, 0.91, 0.76, 0.64, 0.54],
    finalDrive: 3.15,
    hasAirBrake: true,
    cd: 0.275,
    frontalArea: 1.88,
    sideArea: 3.9,
    liftCoeff: -0.55,
    crr: 0.01,
    drive: 'AWD',
    defaultTire: 'proto530',
    defaultBrake: 'airbrake',
    governorKmh: 515,
    ungovernedCapKmh: 585,
    maxSteerDeg: 26,
    maxBrakeTorqueNm: 4500,
    length: 4.78,
    width: 2.06,
    height: 0.86,
    wheelRadius: 0.35,
    wheelWidth: 0.325,
    axles: [1.4, -1.38],
    steeredAxles: [0],
    drivenAxles: [0, 1],
    suspMin: 0.08,
    suspMax: 0.24,
    suspFreq: 3.3,
    suspDamp: 0.74,
    antiRollStiffness: 5600,
    comDrop: 0.18,
    color: 0xd92626,
    accentColor: 0x0f1218,
  },
  {
    id: 'timberline-w990',
    brand: 'Timberline Heavy',
    name: 'W990 Highway Semi',
    category: 'commercial',
    blurb: '36 tonnes of BC lumber (63.5t B-Train option!). Real air-brake lag, Jake brake & ON/QC 105 km/h ECM limiter.',
    canadianNote: 'Delete ECM limiter in Garage! Jake brake [J]',
    style: 'semi',
    powertrain: 'diesel',
    freeTier: true,
    mass: 36000,
    powerKW: 450,
    peakTorqueNm: 2780,
    idleRpm: 600,
    redlineRpm: 2150,
    shiftUpRpm: 1950,
    shiftDownRpm: 1150,
    gearRatios: [12.8, 9.25, 6.76, 4.9, 3.58, 2.61, 1.89, 1.38, 1.0, 0.73],
    finalDrive: 3.42,
    hasJakeBrake: true,
    airBrakeLagS: 0.44,
    cd: 0.66,
    frontalArea: 9.8,
    sideArea: 48.0,
    liftCoeff: 0.04,
    crr: 0.007,
    drive: 'RWD',
    defaultTire: 'allseason',
    defaultBrake: 'steel',
    governorKmh: 105, // Authentic Ontario/Quebec mandatory truck speed limiter!
    ungovernedCapKmh: 210,
    maxSteerDeg: 28,
    maxBrakeTorqueNm: 14500,
    length: 16.2,
    width: 2.58,
    height: 3.4,
    wheelRadius: 0.52,
    wheelWidth: 0.31,
    axles: [6.7, 2.7, 1.4, -5.6, -6.9],
    steeredAxles: [0],
    drivenAxles: [1, 2],
    suspMin: 0.18,
    suspMax: 0.48,
    suspFreq: 1.5,
    suspDamp: 0.65,
    antiRollStiffness: 18000,
    comDrop: 0.35,
    color: 0x1e5c42,
    accentColor: 0xcbd5e1,
  },
  {
    id: 'timberline-plow',
    brand: 'Timberline Heavy',
    name: 'WinterKing Wing Plow',
    category: 'canadian',
    blurb: '22-tonne municipal tandem snowplow with front steel blade, salt hopper & amber beacons.',
    canadianNote: 'Trans-Canada winter legend · Unstoppable momentum',
    style: 'snowplow',
    powertrain: 'diesel',
    freeTier: false,
    mass: 22500,
    powerKW: 415,
    peakTorqueNm: 2450,
    idleRpm: 650,
    redlineRpm: 2200,
    shiftUpRpm: 2000,
    shiftDownRpm: 1150,
    gearRatios: [11.2, 8.1, 5.9, 4.3, 3.1, 2.25, 1.62, 1.18, 0.86],
    finalDrive: 3.73,
    hasJakeBrake: true,
    airBrakeLagS: 0.38,
    cd: 0.92,
    frontalArea: 9.6,
    sideArea: 28.0,
    liftCoeff: 0.02,
    crr: 0.009,
    drive: 'AWD',
    defaultTire: 'winter',
    defaultBrake: 'steel',
    governorKmh: 105,
    ungovernedCapKmh: 195,
    maxSteerDeg: 29,
    maxBrakeTorqueNm: 12000,
    length: 9.4,
    width: 2.65,
    height: 3.1,
    wheelRadius: 0.52,
    wheelWidth: 0.32,
    axles: [3.2, -1.8, -3.1],
    steeredAxles: [0],
    drivenAxles: [0, 1, 2],
    suspMin: 0.16,
    suspMax: 0.44,
    suspFreq: 1.65,
    suspDamp: 0.65,
    antiRollStiffness: 15000,
    comDrop: 0.38,
    color: 0xeab308,
    accentColor: 0x1e293b,
  },
  {
    id: 'glacierpro-500',
    brand: 'Laurentian Utility',
    name: 'GlacierPro 500 Resurfacer',
    category: 'canadian',
    blurb: '3.8 tonnes of rink-polishing Canadian pride. 22 km/h stock — bolt on JATO rockets to break reality.',
    canadianNote: 'Arena Ice Resurfacer · Ultimate Garage Tuning Meme',
    style: 'resurfacer',
    powertrain: 'ice',
    freeTier: true,
    mass: 3800,
    powerKW: 75,
    peakTorqueNm: 210,
    idleRpm: 750,
    redlineRpm: 4200,
    shiftUpRpm: 3900,
    shiftDownRpm: 1600,
    gearRatios: [6.5, 4.0, 2.4, 1.5, 1.0],
    finalDrive: 4.88,
    cd: 0.95,
    frontalArea: 4.5,
    sideArea: 8.8,
    liftCoeff: 0.05,
    crr: 0.018,
    drive: 'AWD',
    defaultTire: 'winter',
    defaultBrake: 'steel',
    governorKmh: 24,
    ungovernedCapKmh: 360,
    maxSteerDeg: 35,
    maxBrakeTorqueNm: 4200,
    length: 4.15,
    width: 2.15,
    height: 1.95,
    wheelRadius: 0.36,
    wheelWidth: 0.25,
    axles: [1.3, -1.25],
    steeredAxles: [0],
    drivenAxles: [0, 1],
    suspMin: 0.1,
    suspMax: 0.28,
    suspFreq: 2.2,
    suspDamp: 0.68,
    antiRollStiffness: 4000,
    comDrop: 0.34,
    color: 0xf1f5f9,
    accentColor: 0xdc2626,
  },
  {
    id: 'northstar-j600',
    brand: 'Northstar Experimental',
    name: 'Afterburner J-600 LSR',
    category: 'hyper',
    blurb: 'Hybrid turbine + afterburning jet land-speed streamliner. Solid aluminum wheels & drogue chute for Trap 600.',
    canadianNote: '640+ km/h Tier 5 King · Press [Space] >250 for Drogue Chute',
    style: 'jet_lsr',
    powertrain: 'jet',
    freeTier: false,
    mass: 1420,
    powerKW: 1850,
    peakTorqueNm: 2200,
    idleRpm: 1500,
    redlineRpm: 12000,
    shiftUpRpm: 11400,
    shiftDownRpm: 5000,
    gearRatios: [2.8, 1.95, 1.45, 1.12, 0.88, 0.72, 0.58],
    finalDrive: 2.55,
    jetThrustN: 24500, // ~24.5 kN afterburner jet thrust!
    hasChute: true,
    hasAirBrake: true,
    cd: 0.16,
    frontalArea: 1.55,
    sideArea: 6.4,
    liftCoeff: -0.45,
    crr: 0.008,
    drive: 'AWD',
    defaultTire: 'lsr_solid',
    defaultBrake: 'airbrake',
    governorKmh: 660,
    ungovernedCapKmh: 740,
    maxSteerDeg: 18,
    maxBrakeTorqueNm: 5400,
    length: 7.4,
    width: 1.95,
    height: 0.84,
    wheelRadius: 0.36,
    wheelWidth: 0.24,
    axles: [2.45, -2.35],
    steeredAxles: [0],
    drivenAxles: [0, 1],
    suspMin: 0.07,
    suspMax: 0.2,
    suspFreq: 3.6,
    suspDamp: 0.78,
    antiRollStiffness: 7500,
    comDrop: 0.2,
    color: 0x0f172a,
    accentColor: 0x38bdf8,
  },
];

export const vehicleById = (id: string) => VEHICLES.find((v) => v.id === id);

export function defaultTuningFor(spec: VehicleSpec): TuningConfig {
  return {
    powerStage: 'stock',
    ecmDelete: false,
    tireCompound: spec.defaultTire,
    brakeKit: spec.defaultBrake,
    aeroKit: 'stock',
    ballastKg: 0,
    brakeBias: 0.66,
    transmission: 'auto',
    bTrainLoad: false,
  };
}

export interface EffectiveVehicleSpec extends VehicleSpec {
  effectiveMass: number;
  effectivePowerKW: number;
  effectiveTorqueNm: number;
  effectiveCdA: number;
  effectiveLiftCoeff: number;
  effectiveGovernorKmh: number;
  effectiveJetThrustN: number;
  tire: TireCompoundSpec;
  brakeFadeTempC: number;
  brakeMaxMult: number;
  activeAirBrake: boolean;
  brakeBias: number;
  transmission: 'auto' | 'manual';
  estimatedTopSpeedKmh: number;
}

export function resolveVehicleSpec(base: VehicleSpec, tuning: TuningConfig): EffectiveVehicleSpec {
  const powerMult =
    tuning.powerStage === 'stock'
      ? 1.0
      : tuning.powerStage === 'stage1'
        ? 1.18
        : tuning.powerStage === 'twinturbo'
          ? 1.5
          : tuning.powerStage === 'hyperbuild'
            ? 2.15
            : 2.35; // jato also adds direct rocket thrust

  const jatoThrust = tuning.powerStage === 'jato' ? 18500 : 0;
  const bTrainExtra = base.style === 'semi' && tuning.bTrainLoad ? 27500 : 0;
  const effectiveMass = Math.max(700, base.mass + tuning.ballastKg + bTrainExtra);
  const effectivePowerKW = base.powerKW * powerMult;
  const effectiveTorqueNm = base.peakTorqueNm * powerMult;

  const cdMult = tuning.aeroKit === 'vmax' ? 0.82 : tuning.aeroKit === 'downforce' ? 1.14 : 1.0;
  const liftDelta = tuning.aeroKit === 'downforce' ? -0.85 : tuning.aeroKit === 'vmax' ? 0.12 : 0;
  const effectiveCdA = base.cd * base.frontalArea * cdMult;
  const effectiveLiftCoeff = base.liftCoeff + liftDelta;

  const effectiveGovernorKmh =
    tuning.ecmDelete || tuning.powerStage === 'hyperbuild' || tuning.powerStage === 'jato'
      ? Math.max(base.ungovernedCapKmh, tuning.powerStage === 'jato' ? 680 : base.ungovernedCapKmh)
      : base.governorKmh;

  const tire = TIRE_COMPOUNDS[tuning.tireCompound];
  const brakeFadeTempC = tuning.brakeKit === 'steel' ? 540 : 1020;
  const brakeMaxMult = tuning.brakeKit === 'steel' ? 1.0 : tuning.brakeKit === 'carbon' ? 1.24 : 1.32;
  const activeAirBrake = Boolean(base.hasAirBrake || tuning.brakeKit === 'airbrake');
  const effectiveJetThrustN = (base.jetThrustN ?? 0) + jatoThrust;

  // Physics-based theoretical Vmax estimate (balancing power + thrust against aero drag + crr at sea level)
  let estV = 10;
  for (let v = 10; v <= 220; v += 2) {
    const fDrive = (effectivePowerKW * 1000 * 0.86) / Math.max(v, 5) + effectiveJetThrustN;
    const fResist = 0.5 * 1.225 * effectiveCdA * v * v + tire.crr * effectiveMass * 9.81;
    if (fDrive >= fResist) estV = v;
    else break;
  }
  const estimatedTopSpeedKmh = Math.round(Math.min(effectiveGovernorKmh, estV * 3.6));

  return {
    ...base,
    effectiveMass,
    effectivePowerKW,
    effectiveTorqueNm,
    effectiveCdA,
    effectiveLiftCoeff,
    effectiveGovernorKmh,
    effectiveJetThrustN,
    tire,
    brakeFadeTempC,
    brakeMaxMult,
    activeAirBrake,
    brakeBias: tuning.brakeBias,
    transmission: tuning.transmission,
    estimatedTopSpeedKmh,
  };
}
