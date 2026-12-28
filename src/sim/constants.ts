// World layout & multi-speed trap constants (metres, SI units).
// Vehicles drive along +X, Y is up, +Z is right lane.

export const DT = 1 / 240; // 240 Hz fixed Jolt rigid-body step (0.69 m/tick at 600 km/h)
export const INNER_SUBSTEPS = 2; // 480 Hz inner wheel/brake/thermal ODE
export const G = 9.81;

export const START_X = 0;
export const ROAD_WIDTH = 14; // Wide 2-lane + painted lanes Canadian highway
export const SHOULDER_WIDTH = 3.2;

export type GameMode = 'breakthrough' | 'braking' | 'corridor' | 'classic';

export type TrapTierId = 200 | 300 | 400 | 500 | 600;

export interface TrapTier {
  id: TrapTierId;
  label: string;
  targetKmh: number;
  refMassKg: number;
  energyJ: number;
  barrierX: number;
  radarX: number;
  roadLength: number;
  barrierMaterial: 'timber' | 'concrete' | 'steel' | 'bunker' | 'titanium';
  barrierLabel: string;
  brakingZoneLen: number; // distance from radar to cliff/wall in Braking Zone mode
  freeTier: boolean;
}

const keFor = (massKg: number, kmh: number) => 0.5 * massKg * (kmh / 3.6) ** 2;

export const TRAP_TIERS: Record<TrapTierId, TrapTier> = {
  200: {
    id: 200,
    label: 'TRAP 200',
    targetKmh: 200,
    refMassKg: 1500,
    energyJ: keFor(1500, 200), // ~2.31 MJ
    barrierX: 1650,
    radarX: 1610,
    roadLength: 2600,
    barrierMaterial: 'timber',
    barrierLabel: 'Reinforced Timber Barricade',
    brakingZoneLen: 210,
    freeTier: true,
  },
  300: {
    id: 300,
    label: 'TRAP 300',
    targetKmh: 300,
    refMassKg: 1500,
    energyJ: keFor(1500, 300), // ~5.21 MJ
    barrierX: 2500,
    radarX: 2460,
    roadLength: 3800,
    barrierMaterial: 'concrete',
    barrierLabel: 'Concrete Jersey Wall',
    brakingZoneLen: 380,
    freeTier: true,
  },
  400: {
    id: 400,
    label: 'TRAP 400',
    targetKmh: 400,
    refMassKg: 1500,
    energyJ: keFor(1500, 400), // ~9.26 MJ
    barrierX: 3800,
    radarX: 3750,
    roadLength: 5400,
    barrierMaterial: 'steel',
    barrierLabel: 'Steel Blast Barrier',
    brakingZoneLen: 620,
    freeTier: false,
  },
  500: {
    id: 500,
    label: 'TRAP 500',
    targetKmh: 500,
    refMassKg: 1500,
    energyJ: keFor(1500, 500), // ~14.47 MJ
    barrierX: 5400,
    radarX: 5340,
    roadLength: 7200,
    barrierMaterial: 'bunker',
    barrierLabel: 'Composite Bunker Wall',
    brakingZoneLen: 920,
    freeTier: false,
  },
  600: {
    id: 600,
    label: 'TRAP 600',
    targetKmh: 600,
    refMassKg: 1500,
    energyJ: keFor(1500, 600), // ~20.83 MJ
    barrierX: 7200,
    radarX: 7130,
    roadLength: 9400,
    barrierMaterial: 'titanium',
    barrierLabel: 'Titanium Vault Gate',
    brakingZoneLen: 1320,
    freeTier: false,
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
export type WeatherKind = 'clear' | 'overcast' | 'rain' | 'snow' | 'aurora';

export interface BiomeSpec {
  id: BiomeId;
  name: string;
  highway: string;
  region: string;
  blurb: string;
  speedLimitSign: number; // TAC MAXIMUM sign (100, 110, 120)
  elevationM: number; // affects barometric pressure / air density
  tempRangeC: [number, number];
  windRangeMs: [number, number]; // longitudinal + crosswind intensity
  crosswindScale: number;
  defaultSurface: Surface;
  weather: WeatherKind;
  sunElevation: number; // degrees
  sunAzimuth: number; // degrees
  fogColor: number;
  fogNear: number;
  fogFar: number;
  groundColor: number;
  treeDensity: number;
  mountainHeight: number;
  wetness: number; // 0..1 visual wet asphalt sheen
  hasAurora?: boolean;
  freeTier: boolean;
}

export const BIOMES: Record<BiomeId, BiomeSpec> = {
  shield: {
    id: 'shield',
    name: 'Northern Shield',
    highway: 'Trans-Canada Hwy 17',
    region: 'Northern Ontario',
    blurb: 'Boreal spruce, blasted granite rock cuts, crisp golden dawn & moose territory.',
    speedLimitSign: 100,
    elevationM: 320,
    tempRangeC: [-6, 14],
    windRangeMs: [-6, 6],
    crosswindScale: 0.45,
    defaultSurface: 'dry',
    weather: 'clear',
    sunElevation: 11,
    sunAzimuth: 52,
    fogColor: 0xc9b8a8,
    fogNear: 180,
    fogFar: 1350,
    groundColor: 0x384234,
    treeDensity: 1.0,
    mountainHeight: 55,
    wetness: 0.18,
    freeTier: true,
  },
  seatosky: {
    id: 'seatosky',
    name: 'Sea-to-Sky Coastal',
    highway: 'Highway 99',
    region: 'British Columbia',
    blurb: 'Rain-slicked reflective asphalt, Pacific coastal fog, hydroplaning risk & towering firs.',
    speedLimitSign: 100,
    elevationM: 40,
    tempRangeC: [4, 15],
    windRangeMs: [-8, 8],
    crosswindScale: 0.65,
    defaultSurface: 'wet',
    weather: 'rain',
    sunElevation: 19,
    sunAzimuth: 22,
    fogColor: 0x7b8a96,
    fogNear: 110,
    fogFar: 920,
    groundColor: 0x26322b,
    treeDensity: 0.9,
    mountainHeight: 175,
    wetness: 0.92,
    freeTier: true,
  },
  coquihalla: {
    id: 'coquihalla',
    name: 'Coquihalla Summit',
    highway: 'Highway 5',
    region: 'BC Cascade Pass',
    blurb: 'Alpine whiteout snow, brake-check pass, heavy crosswinds & black-ice patches.',
    speedLimitSign: 120,
    elevationM: 1244,
    tempRangeC: [-16, -2],
    windRangeMs: [-11, 11],
    crosswindScale: 0.95,
    defaultSurface: 'snow',
    weather: 'snow',
    sunElevation: 16,
    sunAzimuth: -30,
    fogColor: 0xbac7d4,
    fogNear: 90,
    fogFar: 740,
    groundColor: 0xd8e1e8,
    treeDensity: 0.72,
    mountainHeight: 240,
    wetness: 0.35,
    freeTier: false,
  },
  prairie: {
    id: 'prairie',
    name: 'Prairie Straightaway',
    highway: 'Highway 33',
    region: 'Saskatchewan',
    blurb: '141 km dead-straight Vmax arena built for 400–600 km/h runs with fierce prairie crosswinds.',
    speedLimitSign: 110,
    elevationM: 575,
    tempRangeC: [8, 26],
    windRangeMs: [-14, 14],
    crosswindScale: 1.35,
    defaultSurface: 'dry',
    weather: 'clear',
    sunElevation: 7,
    sunAzimuth: 72,
    fogColor: 0xd9a87c,
    fogNear: 260,
    fogFar: 1900,
    groundColor: 0x7c6f46,
    treeDensity: 0.14,
    mountainHeight: 12,
    wetness: 0.08,
    freeTier: false,
  },
  arctic: {
    id: 'arctic',
    name: 'Arctic Ice Road',
    highway: 'Dempster / Winter Rd',
    region: 'Yukon & NWT',
    blurb: '-38°C dense Arctic air (+23% drag & NA boost), black ice & vivid Aurora Borealis twilight.',
    speedLimitSign: 100,
    elevationM: 180,
    tempRangeC: [-40, -24],
    windRangeMs: [-9, 9],
    crosswindScale: 0.8,
    defaultSurface: 'ice',
    weather: 'aurora',
    sunElevation: -6,
    sunAzimuth: 15,
    fogColor: 0x101c2a,
    fogNear: 120,
    fogFar: 1100,
    groundColor: 0xa9bac9,
    treeDensity: 0.32,
    mountainHeight: 95,
    wetness: 0.55,
    hasAurora: true,
    freeTier: false,
  },
};

export const BIOME_LIST: BiomeSpec[] = [
  BIOMES.shield,
  BIOMES.seatosky,
  BIOMES.coquihalla,
  BIOMES.prairie,
  BIOMES.arctic,
];

// Barrier block grid
export const BARRIER = {
  width: 15,
  height: 3.2,
  thickness: 1.2,
  cols: 7,
  rows: 4,
  chunkMass: 175,
};

export const SIM_VERSION = '2.0.0-jolt';
export const POST_IMPACT_SECONDS = 4.2;
