// World layout (metres). Vehicles drive along +X.
export const DT = 1 / 120; // fixed physics step (120 Hz)
export const RECORD_EVERY = 2; // record at 60 Hz
export const G = 9.81;

export const START_X = 0;
export const BARRIER_X = 2500; // front face of The Trap barrier
export const RADAR_X = BARRIER_X - 40; // radar gantry
export const ROAD_WIDTH = 12;
export const ROAD_LENGTH = BARRIER_X + 1600;

// Barrier rating: kinetic energy of a 1,500 kg car at 300 km/h ≈ 5.21 MJ
export const TRAP_REF_MASS = 1500;
export const TRAP_REF_KMH = 300;
export const TRAP_ENERGY = 0.5 * TRAP_REF_MASS * (TRAP_REF_KMH / 3.6) ** 2;

// Barrier geometry
export const BARRIER = {
  width: 14,
  height: 3,
  thickness: 1,
  cols: 7,
  rows: 4,
  chunkMass: 150,
};

export const MAX_SIM_SECONDS = 240;
export const POST_IMPACT_SECONDS = 5;
