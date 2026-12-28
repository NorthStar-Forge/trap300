// Vehicle specs. Top speed is NOT hard-coded: it emerges from power vs drag/rolling
// resistance, capped only by a gearing/governor limit like a real vehicle.
export type Drive = 'FWD' | 'RWD' | 'AWD';
export type BodyStyle = 'sedan' | 'hypercar' | 'semi';

export interface VehicleSpec {
  id: string;
  name: string;
  blurb: string;
  style: BodyStyle;
  mass: number; // kg
  powerKW: number; // peak power at the wheels' source
  peakForce: number; // N, low-speed tractive force cap (torque × gearing)
  cdA: number; // drag coefficient × frontal area (m²)
  crr: number; // rolling resistance coefficient
  drive: Drive;
  grip: number; // tyre friction coefficient on dry asphalt
  governorKmh: number; // rev limiter / speed governor
  length: number;
  width: number;
  height: number;
  wheelRadius: number;
  axles: number[]; // axle x-positions relative to chassis centre (front first)
  drivenAxles: number[]; // indices into axles
  comDrop: number; // how far below the box centre the centre of mass sits (m)
  color: number;
}

export const VEHICLES: VehicleSpec[] = [
  {
    id: 'sedan',
    name: 'Family Sedan',
    blurb: 'Reliable. Sensible. Doomed.',
    style: 'sedan',
    mass: 1500,
    powerKW: 150,
    peakForce: 7500,
    cdA: 0.65,
    crr: 0.012,
    drive: 'FWD',
    grip: 1.0,
    governorKmh: 215,
    length: 4.8,
    width: 1.85,
    height: 1.0,
    wheelRadius: 0.33,
    axles: [1.4, -1.4],
    drivenAxles: [0],
    comDrop: 0.2,
    color: 0x8a9bb0,
  },
  {
    id: 'hypercar',
    name: 'Hypercar',
    blurb: '1,100 kW. Carbon everything.',
    style: 'hypercar',
    mass: 1400,
    powerKW: 1100,
    peakForce: 16000,
    cdA: 0.75,
    crr: 0.011,
    drive: 'AWD',
    grip: 1.25,
    governorKmh: 440,
    length: 4.6,
    width: 2.05,
    height: 0.75,
    wheelRadius: 0.35,
    axles: [1.35, -1.35],
    drivenAxles: [0, 1],
    comDrop: 0.15,
    color: 0xd0402a,
  },
  {
    id: 'semi',
    name: 'Loaded Semi',
    blurb: '36 tonnes of lumber and momentum.',
    style: 'semi',
    mass: 36000,
    powerKW: 370,
    peakForce: 90000,
    cdA: 6.5,
    crr: 0.007,
    drive: 'RWD',
    grip: 0.9,
    governorKmh: 125,
    length: 16,
    width: 2.6,
    height: 3.2,
    wheelRadius: 0.52,
    axles: [6.6, 2.6, 1.3, -5.6, -6.9],
    drivenAxles: [1, 2],
    comDrop: 0.3,
    color: 0x2f6b4f,
  },
];

export const vehicleById = (id: string) => VEHICLES.find((v) => v.id === id);
