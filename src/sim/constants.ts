// TRAP 300 — High-Speed Auto-Launch & Mechanical Braking Constants (SI units, metres).
// Core Loop: Press START -> Car launches automatically at full fury to target Trap Speed
// (200 / 300 / 400 / 500 / 600 km/h) in ~4-6 seconds -> Crosses Radar Gate ->
// Player modulates [SPACEBAR] to threshold-brake to 0 km/h inside the Target Stop Box before the Barrier!

export const DT = 1 / 240; // 240 Hz Jolt rigid-body step
export const INNER_SUBSTEPS = 2; // 480 Hz inner brake/rotor/tire-slip ODE
export const G = 9.81;

export const START_X = 0;
export const ROAD_WIDTH = 12.5; // Realistic tight 2-lane Canadian highway width (amplifies sense of speed!)
export const SHOULDER_WIDTH = 2.6;

export type GameMode = 'braking' | 'breakthrough';
export type TrapTierId = 200 | 300 | 400 | 500 | 600;

export interface TrapTier {
  id: TrapTierId;
  label: string;
  targetKmh: number;
  refMassKg: number;
  energyJ: number; // Barrier kinetic energy rating
  radarX: number; // Compact high-acceleration launch runway -> zero slow waiting!
  brakingZoneLen: number; // Distance from Radar Gate to Crash Barrier
  targetBoxLen: number; // Precision S-Rank stop zone right in front of the barrier (m)
  barrierX: number;
  roadLength: number;
  barrierMaterial: 'timber' | 'concrete' | 'steel' | 'bunker' | 'titanium';
  barrierLabel: string;
  freeTier: boolean;
}

const keFor = (massKg: number, kmh: number) => 0.5 * massKg * (kmh / 3.6) ** 2;

export const TRAP_TIERS: Record<TrapTierId, TrapTier> = {
  200: {
    id: 200,
    label: '200 KM/H',
    targetKmh: 200,
    refMassKg: 1600,
    energyJ: keFor(1600, 200), // ~2.47 MJ
    radarX: 150,
    brakingZoneLen: 180,
    targetBoxLen: 16,
    barrierX: 150 + 180,
    roadLength: 780,
    barrierMaterial: 'timber',
    barrierLabel: 'Timber Highway Barricade',
    freeTier: true,
  },
  300: {
    id: 300,
    label: '300 KM/H',
    targetKmh: 300,
    refMassKg: 1600,
    energyJ: keFor(1600, 300), // ~5.56 MJ
    radarX: 225,
    brakingZoneLen: 345,
    targetBoxLen: 22,
    barrierX: 225 + 345,
    roadLength: 1050,
    barrierMaterial: 'concrete',
    barrierLabel: 'Reinforced Jersey Wall',
    freeTier: true,
  },
  400: {
    id: 400,
    label: '400 KM/H',
    targetKmh: 400,
    refMassKg: 1600,
    energyJ: keFor(1600, 400), // ~9.88 MJ
    radarX: 315,
    brakingZoneLen: 555,
    targetBoxLen: 26,
    barrierX: 315 + 555,
    roadLength: 1420,
    barrierMaterial: 'steel',
    barrierLabel: 'Armored Steel Blast Gate',
    freeTier: true,
  },
  500: {
    id: 500,
    label: '500 KM/H',
    targetKmh: 500,
    refMassKg: 1600,
    energyJ: keFor(1600, 500), // ~15.43 MJ
    radarX: 415,
    brakingZoneLen: 810,
    targetBoxLen: 32,
    barrierX: 415 + 810,
    roadLength: 1850,
    barrierMaterial: 'bunker',
    barrierLabel: 'Composite Bunker Barrier',
    freeTier: true,
  },
  600: {
    id: 600,
    label: '600 KM/H',
    targetKmh: 600,
    refMassKg: 1600,
    energyJ: keFor(1600, 600), // ~22.22 MJ
    radarX: 525,
    brakingZoneLen: 1080,
    targetBoxLen: 38,
    barrierX: 525 + 1080,
    roadLength: 2300,
    barrierMaterial: 'titanium',
    barrierLabel: 'Titanium Vault Wall',
    freeTier: true,
  },
};

export const TRAP_TIER_LIST: TrapTier[] = [
  TRAP_TIERS[200],
  TRAP_TIERS[300],
  TRAP_TIERS[400],
  TRAP_TIERS[500],
  TRAP_TIERS[600],
];

export type BiomeId = 'shield' | 'seatosky' | 'coquihalla' | 'prairie' | 'arctic';
export type Surface = 'dry' | 'wet' | 'snow' | 'ice';
export type WeatherKind = 'clear' | 'rain' | 'snow' | 'aurora';

export interface BiomeSpec {
  id: BiomeId;
  name: string;
  highway: string;
  region: string;
  blurb: string;
  speedLimitSign: number;
  elevationM: number;
  tempC: number; // Canonical road ambient temperature
  windMs: number;
  crosswindMs: number;
  defaultSurface: Surface;
  surfaceMu: number; // Baseline road friction coefficient
  weather: WeatherKind;
  sunElevation: number;
  sunAzimuth: number;
  fogColor: number;
  groundColor: number;
  treeDensity: number;
  mountainHeight: number;
  wetness: number;
  hasAurora?: boolean;
  freeTier: boolean;
}

export const BIOMES: Record<BiomeId, BiomeSpec> = {
  shield: {
    id: 'shield',
    name: 'Ontario Boreal',
    highway: 'Trans-Canada Hwy 17',
    region: 'Northern Ontario',
    blurb: 'Crisp dry granite-shield asphalt, dense spruce walls & maximum braking grip.',
    speedLimitSign: 100,
    elevationM: 320,
    tempC: 14,
    windMs: 1.5,
    crosswindMs: 2.0,
    defaultSurface: 'dry',
    surfaceMu: 1.0,
    weather: 'clear',
    sunElevation: 28,
    sunAzimuth: 145,
    fogColor: 0x162436,
    groundColor: 0x17261a,
    treeDensity: 1.15,
    mountainHeight: 65,
    wetness: 0.18,
    freeTier: true,
  },
  seatosky: {
    id: 'seatosky',
    name: 'Sea-to-Sky Rain',
    highway: 'BC Highway 99',
    region: 'British Columbia',
    blurb: 'Soaked coastal asphalt. Standing puddles trigger hydroplaning if tire PSI is too low.',
    speedLimitSign: 100,
    elevationM: 40,
    tempC: 8,
    windMs: -3.0,
    crosswindMs: 4.5,
    defaultSurface: 'wet',
    surfaceMu: 0.76,
    weather: 'rain',
    sunElevation: 22,
    sunAzimuth: -140,
    fogColor: 0x1d2b3a,
    groundColor: 0x15221c,
    treeDensity: 1.0,
    mountainHeight: 185,
    wetness: 0.94,
    freeTier: true,
  },
  coquihalla: {
    id: 'coquihalla',
    name: 'Coquihalla Pass',
    highway: 'BC Highway 5',
    region: 'Cascade Summit',
    blurb: 'Packed mountain snow (-9°C). Demands winter rubber, lower PSI & feather-touch Spacebar modulation.',
    speedLimitSign: 120,
    elevationM: 1244,
    tempC: -9,
    windMs: -4.2,
    crosswindMs: 6.5,
    defaultSurface: 'snow',
    surfaceMu: 0.46,
    weather: 'snow',
    sunElevation: 24,
    sunAzimuth: 138,
    fogColor: 0x354658,
    groundColor: 0xbac8d6,
    treeDensity: 0.85,
    mountainHeight: 245,
    wetness: 0.35,
    freeTier: true,
  },
  prairie: {
    id: 'prairie',
    name: 'Saskatchewan Vmax',
    highway: 'Highway 33 Straight',
    region: 'Saskatchewan',
    blurb: 'Golden dusk over Canada’s 141 km dead-straight highway with heavy prairie crosswinds.',
    speedLimitSign: 110,
    elevationM: 575,
    tempC: 19,
    windMs: 4.0,
    crosswindMs: 8.5,
    defaultSurface: 'dry',
    surfaceMu: 1.02,
    weather: 'clear',
    sunElevation: 16,
    sunAzimuth: -132,
    fogColor: 0x241d29,
    groundColor: 0x3d361f,
    treeDensity: 0.18,
    mountainHeight: 14,
    wetness: 0.12,
    freeTier: true,
  },
  arctic: {
    id: 'arctic',
    name: 'Yukon Ice Road',
    highway: 'Dempster Winter Rd',
    region: 'Yukon / NWT',
    blurb: '-32°C Arctic black ice under Aurora Borealis. Brutal stopping distances — pure threshold skill.',
    speedLimitSign: 100,
    elevationM: 180,
    tempC: -32,
    windMs: -2.5,
    crosswindMs: 5.0,
    defaultSurface: 'ice',
    surfaceMu: 0.28,
    weather: 'aurora',
    sunElevation: -5,
    sunAzimuth: 15,
    fogColor: 0x091322,
    groundColor: 0x8ea4b8,
    treeDensity: 0.38,
    mountainHeight: 105,
    wetness: 0.62,
    hasAurora: true,
    freeTier: true,
  },
};

export const BIOME_LIST: BiomeSpec[] = [
  BIOMES.shield,
  BIOMES.seatosky,
  BIOMES.coquihalla,
  BIOMES.prairie,
  BIOMES.arctic,
];

export const BARRIER = {
  width: 13.5,
  height: 3.0,
  thickness: 1.2,
  cols: 7,
  rows: 4,
  chunkMass: 175,
};

export const SIM_VERSION = '3.0.0-braking';
export const POST_IMPACT_SECONDS = 3.2;
