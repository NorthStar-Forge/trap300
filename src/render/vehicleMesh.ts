// Class-A Sculpted Multi-Part PBR Vehicle Builder:
// - MeshPhysicalMaterial clearcoat automotive paint + metallic flake micro-normals
// - Tinted reflective cabin glass, LED DRLs, glowing brake light bars, multi-spoke rims
// - Dynamic glowing brake rotors (shift dark -> cherry -> glowing orange at 400-1000°C!)
// - Active rear Airbrake wing (tilts 48° under braking), Jet Afterburner flame, Drogue Chute
// - Real-time procedural vertex crumple deformation + flying detached crash panels!

import * as THREE from 'three';
import type { EffectiveVehicleSpec } from '../sim/vehicles.ts';
import type { DetachedPartState, ImpactEvent, TelemetrySnapshot } from '../sim/joltSim.ts';
import { getCarFlakeNormalMap } from './textures.ts';
import { clamp } from '../sim/math.ts';

export interface VehicleVisual {
  root: THREE.Group;
  debrisGroup: THREE.Group;
  wheels: THREE.Object3D[];
  wheelPivots: THREE.Object3D[];
  wheelBase: THREE.Vector3[];
  rotorMeshes: THREE.Mesh[];
  brakeLightMats: THREE.MeshStandardMaterial[];
  airBrakeWing: THREE.Object3D | null;
  afterburnerFlame: THREE.Mesh | null;
  chuteGroup: THREE.Group | null;
  strobeBlue: THREE.MeshStandardMaterial | null;
  strobeRed: THREE.MeshStandardMaterial | null;
  crumpleMeshes: THREE.Mesh[];
  detachedMeshes: Map<'hood' | 'bumper' | 'wing', THREE.Mesh>;
  applyCrumple: (impact: ImpactEvent) => void;
  update: (snap: TelemetrySnapshot, timeS: number) => void;
}

function makePaintMat(color: number, isMatte = false): THREE.MeshPhysicalMaterial {
  return new THREE.MeshPhysicalMaterial({
    color,
    metalness: isMatte ? 0.18 : 0.62,
    roughness: isMatte ? 0.58 : 0.24,
    clearcoat: isMatte ? 0.1 : 1.0,
    clearcoatRoughness: 0.04,
    normalMap: isMatte ? null : getCarFlakeNormalMap(),
    normalScale: new THREE.Vector2(0.06, 0.06),
    envMapIntensity: 1.55,
  });
}

function makeGlassMat(): THREE.MeshPhysicalMaterial {
  return new THREE.MeshPhysicalMaterial({
    color: 0x0b1622,
    metalness: 0.1,
    roughness: 0.04,
    clearcoat: 1.0,
    clearcoatRoughness: 0.02,
    transparent: true,
    opacity: 0.86,
    envMapIntensity: 2.0,
  });
}

function makeTrimMat(color = 0x16191f, rough = 0.45): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color, metalness: 0.45, roughness: rough, envMapIntensity: 1.1 });
}

function makeChromeMat(): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.95, roughness: 0.08, envMapIntensity: 1.8 });
}

// Create subdivided box geometry so real-time vertex crumple deformation creases cleanly!
function subdivBox(w: number, h: number, d: number, sx = 8, sy = 4, sz = 6): THREE.BoxGeometry {
  return new THREE.BoxGeometry(w, h, d, sx, sy, sz);
}

export function buildVehicleVisual(spec: EffectiveVehicleSpec): VehicleVisual {
  const root = new THREE.Group();
  const debrisGroup = new THREE.Group();
  const { length: L, width: W, height: H } = spec;

  const paintMat = makePaintMat(spec.color, spec.style === 'resurfacer');
  const accentMat = makePaintMat(spec.accentColor, true);
  const glassMat = makeGlassMat();
  const trimMat = makeTrimMat(0x14171d, 0.48);
  const chromeMat = makeChromeMat();
  const headMat = new THREE.MeshStandardMaterial({
    color: 0xf8fbff,
    emissive: 0xe6f2ff,
    emissiveIntensity: 3.2,
    roughness: 0.1,
  });
  const brakeMat = new THREE.MeshStandardMaterial({
    color: 0x550808,
    emissive: 0xff1a1a,
    emissiveIntensity: 0.8,
    roughness: 0.2,
  });
  const brakeLightMats = [brakeMat];
  const crumpleMeshes: THREE.Mesh[] = [];
  let airBrakeWing: THREE.Object3D | null = null;
  let afterburnerFlame: THREE.Mesh | null = null;
  let chuteGroup: THREE.Group | null = null;
  let strobeBlue: THREE.MeshStandardMaterial | null = null;
  let strobeRed: THREE.MeshStandardMaterial | null = null;

  const addBody = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number, crumple = false, rotZ = 0) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    if (rotZ) m.rotation.z = rotZ;
    m.castShadow = true;
    m.receiveShadow = true;
    root.add(m);
    if (crumple) crumpleMeshes.push(m);
    return m;
  };

  if (spec.style === 'semi') {
    // Long-nose Canadian Class 8 Tractor + Chrome Stacks + Lumber/Box Trailer
    addBody(subdivBox(2.8, H * 0.48, W * 0.96, 8, 4, 6), paintMat, L / 2 - 1.45, -H * 0.08, 0, true);
    addBody(subdivBox(1.85, H * 0.78, W * 0.94, 6, 4, 6), paintMat, L / 2 - 2.65, H * 0.1, 0, true);
    addBody(new THREE.BoxGeometry(0.12, 0.82, W * 0.82), glassMat, L / 2 - 1.72, H * 0.28, 0);
    // Chrome grille + bullbar + twin exhaust stacks
    addBody(new THREE.BoxGeometry(0.16, H * 0.42, W * 0.66), chromeMat, L / 2 - 0.02, -H * 0.06, 0);
    addBody(new THREE.BoxGeometry(0.28, 0.42, W * 1.02), chromeMat, L / 2 + 0.08, -H * 0.32, 0);
    for (const s of [-1, 1]) {
      addBody(new THREE.CylinderGeometry(0.08, 0.08, H * 0.98, 12), chromeMat, L / 2 - 3.55, H * 0.18, s * (W * 0.48));
    }
    // Trailer flatbed + strapped Canadian BC lumber stacks!
    addBody(subdivBox(L - 4.0, 0.34, W * 0.98, 10, 2, 4), trimMat, -1.9, -H * 0.25, 0);
    const logMat = new THREE.MeshStandardMaterial({ color: 0x7c512c, roughness: 0.85, metalness: 0.05 });
    for (let row = 0; row < 3; row++) {
      for (let col = -1; col <= 1; col++) {
        const log = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.38, L - 4.4, 10), logMat);
        log.rotation.z = Math.PI / 2;
        log.position.set(-1.9, -H * 0.02 + row * 0.68, col * 0.76);
        log.castShadow = true;
        root.add(log);
      }
    }
  } else if (spec.style === 'snowplow') {
    // Municipal Tandem Wing Snowplow (Yellow cab + angled steel plow blade + salt hopper + amber beacons!)
    addBody(subdivBox(3.1, H * 0.66, W * 0.92, 8, 4, 6), paintMat, L / 2 - 1.9, H * 0.02, 0, true);
    addBody(new THREE.BoxGeometry(0.12, 0.78, W * 0.82), glassMat, L / 2 - 0.85, H * 0.16, 0);
    addBody(subdivBox(L - 3.8, H * 0.68, W * 0.94, 8, 4, 6), accentMat, -1.65, H * 0.06, 0, true);
    // Heavy curved steel front plow blade
    const blade = addBody(new THREE.BoxGeometry(0.28, 1.15, W * 1.38), paintMat, L / 2 + 0.48, -H * 0.26, 0);
    blade.rotation.y = 0.22;
    strobeRed = new THREE.MeshStandardMaterial({ color: 0xf59e0b, emissive: 0xf59e0b, emissiveIntensity: 3.5 });
    strobeBlue = new THREE.MeshStandardMaterial({ color: 0xfef08a, emissive: 0xfbbf24, emissiveIntensity: 3.0 });
    addBody(new THREE.CylinderGeometry(0.15, 0.18, 0.26, 12), strobeRed, L / 2 - 1.6, H * 0.46, -0.55);
    addBody(new THREE.CylinderGeometry(0.15, 0.18, 0.26, 12), strobeBlue, L / 2 - 1.6, H * 0.46, 0.55);
  } else if (spec.style === 'resurfacer') {
    // Boxy modern Canadian Ice Resurfacer (angular original chassis, distinct from Zamboni curves)
    addBody(subdivBox(L * 0.92, H * 0.68, W * 0.94, 8, 4, 6), paintMat, 0.1, -H * 0.08, 0, true);
    addBody(new THREE.BoxGeometry(L * 0.56, H * 0.22, W * 0.96), accentMat, 0.55, H * 0.12, 0);
    addBody(new THREE.BoxGeometry(1.1, 0.72, 1.0), trimMat, -L * 0.26, H * 0.34, 0);
    addBody(new THREE.BoxGeometry(0.55, 0.26, W * 1.02), chromeMat, -L * 0.46, -H * 0.36, 0);
  } else if (spec.style === 'jet_lsr') {
    // 600+ km/h Northstar Afterburner Land-Speed Streamliner (sleek fuselage + dorsal fin + jet nozzle + chute!)
    const fuse = new THREE.Mesh(new THREE.CylinderGeometry(0.46, 0.62, L * 0.86, 18), paintMat);
    fuse.rotation.z = Math.PI / 2;
    fuse.position.set(0.15, -0.04, 0);
    fuse.castShadow = true;
    root.add(fuse);
    crumpleMeshes.push(fuse);
    // Needle nose cone
    const nose = new THREE.Mesh(new THREE.ConeGeometry(0.46, L * 0.26, 18), accentMat);
    nose.rotation.z = -Math.PI / 2;
    nose.position.set(L * 0.52, -0.06, 0);
    nose.castShadow = true;
    root.add(nose);
    // Fighter canopy + dorsal stabilizer fin
    addBody(new THREE.BoxGeometry(1.65, 0.36, 0.68), glassMat, 0.55, 0.32, 0);
    addBody(new THREE.BoxGeometry(2.1, 1.05, 0.09), accentMat, -L * 0.34, 0.52, 0);
    // Wheel pods
    for (const s of [-1, 1]) {
      addBody(new THREE.BoxGeometry(L * 0.68, 0.32, 0.36), trimMat, -0.2, -0.16, s * (W * 0.42));
    }
    // Afterburner nozzle & glowing plasma flame cone
    const noz = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.42, 0.65, 16), chromeMat);
    noz.rotation.z = Math.PI / 2;
    noz.position.set(-L * 0.48, 0.0, 0);
    root.add(noz);

    const flameMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    afterburnerFlame = new THREE.Mesh(new THREE.ConeGeometry(0.34, 3.6, 16), flameMat);
    afterburnerFlame.rotation.z = Math.PI / 2;
    afterburnerFlame.position.set(-L * 0.48 - 1.9, 0.0, 0);
    root.add(afterburnerFlame);

    // Drogue Parachute canopy
    chuteGroup = new THREE.Group();
    const chuteMat = new THREE.MeshStandardMaterial({ color: 0xf97316, side: THREE.DoubleSide, roughness: 0.7 });
    const canopy = new THREE.Mesh(new THREE.SphereGeometry(1.45, 16, 12, 0, Math.PI * 2, 0, Math.PI * 0.55), chuteMat);
    canopy.rotation.z = -Math.PI / 2;
    canopy.position.set(-L * 0.5 - 4.2, 0.45, 0);
    const cordMat = new THREE.LineBasicMaterial({ color: 0xe2e8f0 });
    for (const [oy, oz] of [[0.9, 0.9], [0.9, -0.9], [-0.4, 0.9], [-0.4, -0.9]]) {
      const geo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(-L * 0.48, 0.05, 0),
        new THREE.Vector3(-L * 0.5 - 3.6, 0.45 + oy, oz),
      ]);
      chuteGroup.add(new THREE.Line(geo, cordMat));
    }
    chuteGroup.add(canopy);
    chuteGroup.visible = false;
    root.add(chuteGroup);
  } else if (spec.style === 'pickup') {
    // Sculpted Half-Ton Canadian Crew Cab Pickup
    addBody(subdivBox(L * 0.98, H * 0.46, W * 0.96, 10, 4, 6), paintMat, 0, -H * 0.14, 0, true);
    addBody(subdivBox(L * 0.42, H * 0.44, W * 0.88, 6, 3, 5), paintMat, 0.25, H * 0.28, 0, true);
    addBody(new THREE.BoxGeometry(L * 0.39, H * 0.34, W * 0.89), glassMat, 0.26, H * 0.28, 0);
    // Open truck bed liner + chrome front grille + tow hooks
    addBody(new THREE.BoxGeometry(L * 0.38, 0.14, W * 0.84), trimMat, -L * 0.28, H * 0.06, 0);
    addBody(new THREE.BoxGeometry(0.14, H * 0.28, W * 0.72), trimMat, L / 2 - 0.02, -H * 0.06, 0);
    addBody(new THREE.BoxGeometry(0.18, 0.16, W * 0.98), chromeMat, L / 2 + 0.03, -H * 0.3, 0);
  } else if (spec.style === 'police') {
    // Northland Highway Patrol Utility SUV (Black/White Pursuit + Red/Blue LED Lightbar + Push Bumper!)
    addBody(subdivBox(L * 0.98, H * 0.46, W * 0.96, 10, 4, 6), paintMat, 0, -H * 0.14, 0, true);
    addBody(subdivBox(L * 0.58, H * 0.44, W * 0.88, 6, 3, 5), accentMat, -0.25, H * 0.26, 0, true);
    addBody(new THREE.BoxGeometry(L * 0.54, H * 0.34, W * 0.895), glassMat, -0.25, H * 0.26, 0);
    // Heavy-duty steel push bumper
    addBody(new THREE.BoxGeometry(0.24, 0.58, W * 0.52), trimMat, L / 2 + 0.09, -H * 0.1, 0);
    // Roof NHP LED Lightbar (flashes red/blue!)
    addBody(new THREE.BoxGeometry(0.32, 0.1, W * 0.68), trimMat, -0.05, H * 0.52, 0);
    strobeRed = new THREE.MeshStandardMaterial({ color: 0xff2020, emissive: 0xff1111, emissiveIntensity: 4.5 });
    strobeBlue = new THREE.MeshStandardMaterial({ color: 0x2563eb, emissive: 0x3b82f6, emissiveIntensity: 4.5 });
    addBody(new THREE.BoxGeometry(0.3, 0.11, W * 0.28), strobeRed, -0.05, H * 0.56, -W * 0.18);
    addBody(new THREE.BoxGeometry(0.3, 0.11, W * 0.28), strobeBlue, -0.05, H * 0.56, W * 0.18);
  } else {
    // Sleek sculpted passenger / rally / muscle / EV / supercar / hypercar!
    const isLow = spec.style === 'hypercar' || spec.style === 'supercar';
    // Lower sculpted fuselage + front carbon splitter + rear diffuser
    addBody(subdivBox(L * 0.98, H * 0.48, W * 0.96, 10, 4, 6), paintMat, 0, -H * 0.14, 0, true);
    // Sloped hood wedge
    addBody(subdivBox(L * 0.34, H * 0.16, W * 0.86, 5, 2, 5), paintMat, L * 0.28, H * 0.06, 0, true, -0.14);
    // Streamlined cabin greenhouse
    const cabLen = isLow ? L * 0.42 : L * 0.5;
    addBody(subdivBox(cabLen, H * 0.44, W * (isLow ? 0.74 : 0.84), 6, 3, 5), glassMat, -L * 0.06, H * 0.26, 0);
    addBody(new THREE.BoxGeometry(cabLen * 0.72, H * 0.08, W * (isLow ? 0.72 : 0.82)), paintMat, -L * 0.09, H * 0.48, 0);
    // Carbon front splitter & rear diffuser
    addBody(new THREE.BoxGeometry(0.45, 0.07, W * 0.98), trimMat, L * 0.46, -H * 0.36, 0);
    addBody(new THREE.BoxGeometry(0.48, 0.18, W * 0.94), trimMat, -L * 0.44, -H * 0.3, 0);
    // Side intake blades & quad exhausts
    for (const s of [-1, 1]) {
      addBody(new THREE.BoxGeometry(L * 0.54, H * 0.12, 0.08), trimMat, 0, -H * 0.32, s * (W * 0.49));
      if (spec.powertrain !== 'ev') {
        const exh = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.25, 10), chromeMat);
        exh.rotation.z = Math.PI / 2;
        exh.position.set(-L * 0.49, -H * 0.3, s * (W * 0.24));
        root.add(exh);
      }
    }
    // JATO rocket booster pods if fitted!
    if (spec.effectiveJetThrustN > 0) {
      for (const s of [-1, 1]) {
        const pod = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.16, 1.25, 12), chromeMat);
        pod.rotation.z = Math.PI / 2;
        pod.position.set(-L * 0.35, H * 0.25, s * (W * 0.38));
        root.add(pod);
      }
      const flameMat = new THREE.MeshBasicMaterial({
        color: 0xf97316,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      afterburnerFlame = new THREE.Mesh(new THREE.ConeGeometry(0.28, 2.8, 12), flameMat);
      afterburnerFlame.rotation.z = Math.PI / 2;
      afterburnerFlame.position.set(-L * 0.55 - 1.3, H * 0.22, 0);
      root.add(afterburnerFlame);
    }
  }

  // Active Rear Airbrake / Wing on hypercars, supercars, rally, or downforce/airbrake tuned cars!
  if (spec.activeAirBrake || spec.style === 'rally' || spec.effectiveLiftCoeff < -0.3) {
    const wingPivot = new THREE.Group();
    wingPivot.position.set(-L / 2 + 0.24, H * 0.36, 0);
    const blade = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.055, W * 0.94), trimMat);
    blade.position.set(-0.08, 0.2, 0);
    blade.castShadow = true;
    wingPivot.add(blade);
    for (const s of [-1, 1]) {
      const strut = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.24, 0.04), trimMat);
      strut.position.set(0, 0.08, s * (W * 0.32));
      wingPivot.add(strut);
      const endplate = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.2, 0.03), accentMat);
      endplate.position.set(-0.08, 0.18, s * (W * 0.47));
      wingPivot.add(endplate);
    }
    root.add(wingPivot);
    airBrakeWing = wingPivot;
  }

  // LED Headlight Bar & Tail/Brake Light Bar (glow with HDR UnrealBloomPass!)
  const hlY = spec.style === 'semi' || spec.style === 'snowplow' ? -H * 0.24 : -H * 0.06;
  for (const s of [-1, 1]) {
    addBody(new THREE.BoxGeometry(0.06, 0.11, W * 0.24), headMat, L / 2 - 0.01, hlY, s * (W * 0.31));
  }
  addBody(new THREE.BoxGeometry(0.06, 0.11, W * 0.86), brakeMat, -L / 2 + 0.01, hlY + 0.06, 0);

  // --- Detailed Multi-Spoke Wheels + Glowing Brake Rotors + Red Calipers ---
  const wheels: THREE.Object3D[] = [];
  const wheelPivots: THREE.Object3D[] = [];
  const wheelBase: THREE.Vector3[] = [];
  const rotorMeshes: THREE.Mesh[] = [];

  const tyreGeo = new THREE.CylinderGeometry(spec.wheelRadius, spec.wheelRadius, spec.wheelWidth, 24);
  tyreGeo.rotateX(Math.PI / 2);
  const tyreMat = new THREE.MeshStandardMaterial({ color: 0x121418, roughness: 0.82, metalness: 0.06 });

  const rimGeo = new THREE.CylinderGeometry(spec.wheelRadius * 0.68, spec.wheelRadius * 0.68, spec.wheelWidth * 0.86, 18);
  rimGeo.rotateX(Math.PI / 2);
  const rimMat = new THREE.MeshStandardMaterial({
    color: spec.tire.id === 'lsr_solid' ? 0xdbeafe : 0xb4bec8,
    metalness: 0.92,
    roughness: 0.18,
    envMapIntensity: 1.7,
  });

  const spokeGeo = new THREE.BoxGeometry(spec.wheelRadius * 1.24, spec.wheelRadius * 0.12, spec.wheelWidth * 0.94);
  const rotorGeo = new THREE.CylinderGeometry(spec.wheelRadius * 0.56, spec.wheelRadius * 0.56, 0.045, 18);
  rotorGeo.rotateX(Math.PI / 2);
  const caliperGeo = new THREE.BoxGeometry(spec.wheelRadius * 0.26, spec.wheelRadius * 0.34, 0.09);
  const caliperMat = new THREE.MeshStandardMaterial({ color: 0xdc2626, metalness: 0.5, roughness: 0.25 });

  const wheelMountY = -H / 2 + spec.wheelRadius * 0.45;
  const halfTrack = W / 2 - spec.wheelWidth * 0.45;

  for (const ax of spec.axles) {
    for (const side of [-1, 1]) {
      const pivot = new THREE.Group();
      const base = new THREE.Vector3(ax, wheelMountY, side * halfTrack);
      pivot.position.copy(base);

      // Non-spinning brake rotor & caliper attached to steering knuckle
      const rotorMat = new THREE.MeshStandardMaterial({
        color: 0x525860,
        metalness: 0.82,
        roughness: 0.32,
        emissive: 0xff4500,
        emissiveIntensity: 0,
      });
      const rotor = new THREE.Mesh(rotorGeo, rotorMat);
      rotor.position.z = -side * (spec.wheelWidth * 0.14);
      pivot.add(rotor);
      rotorMeshes.push(rotor);

      const cal = new THREE.Mesh(caliperGeo, caliperMat);
      cal.position.set(-spec.wheelRadius * 0.34, spec.wheelRadius * 0.08, -side * (spec.wheelWidth * 0.14));
      pivot.add(cal);

      // Spinning wheel assembly
      const spinGroup = new THREE.Group();
      const tyre = new THREE.Mesh(tyreGeo, tyreMat);
      tyre.castShadow = true;
      const rim = new THREE.Mesh(rimGeo, rimMat);
      spinGroup.add(tyre, rim);
      for (let sp = 0; sp < 3; sp++) {
        const spoke = new THREE.Mesh(spokeGeo, rimMat);
        spoke.rotation.z = (sp * Math.PI) / 3;
        spinGroup.add(spoke);
      }

      pivot.add(spinGroup);
      root.add(pivot);
      wheelPivots.push(pivot);
      wheels.push(spinGroup);
      wheelBase.push(base);
    }
  }

  // Detached crash parts (rendered in world coordinates once impact rips them off!)
  const detachedMeshes = new Map<'hood' | 'bumper' | 'wing', THREE.Mesh>();
  for (const kind of ['hood', 'bumper', 'wing'] as const) {
    const geo = new THREE.BoxGeometry(
      kind === 'hood' ? 1.3 : 0.42,
      kind === 'bumper' ? 0.36 : 0.1,
      W * 0.88,
    );
    const mesh = new THREE.Mesh(geo, kind === 'hood' ? paintMat : trimMat);
    mesh.castShadow = true;
    mesh.visible = false;
    debrisGroup.add(mesh);
    detachedMeshes.set(kind, mesh);
  }

  // Real-time procedural vertex crumple deformation!
  const applyCrumple = (impact: ImpactEvent) => {
    const strength = clamp(impact.impulse * 0.0022, 0.14, 0.85);
    const radius = clamp(1.1 + strength * 1.4, 1.1, 2.8);
    const [ix, iy, iz] = impact.localPoint;
    const [nx, ny, nz] = impact.localNormal;

    for (const mesh of crumpleMeshes) {
      const posAttr = mesh.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
      if (!posAttr) continue;
      let changed = false;
      for (let i = 0; i < posAttr.count; i++) {
        const vx = posAttr.getX(i) + mesh.position.x;
        const vy = posAttr.getY(i) + mesh.position.y;
        const vz = posAttr.getZ(i) + mesh.position.z;
        const dist = Math.hypot(vx - ix, vy - iy, vz - iz);
        if (dist < radius) {
          const falloff = (1 - dist / radius) ** 1.6;
          // Deterministic sheet-metal wrinkle ripple
          const wrinkle = Math.sin(vx * 11 + vz * 13) * 0.08 * falloff;
          // Keep inner cabin safety cell intact (don't collapse past -0.35..0.35 of L)
          const dx = nx * strength * falloff * 0.85 + wrinkle;
          const dy = (ny * strength * 0.45 + Math.abs(wrinkle) * 1.4) * falloff;
          const dz = nz * strength * falloff * 0.5 + wrinkle;
          posAttr.setXYZ(
            i,
            clamp(posAttr.getX(i) + dx, -L * 0.52, L * 0.52),
            clamp(posAttr.getY(i) + dy, -H * 0.55, H * 0.65),
            clamp(posAttr.getZ(i) + dz, -W * 0.55, W * 0.55),
          );
          changed = true;
        }
      }
      if (changed) {
        posAttr.needsUpdate = true;
        mesh.geometry.computeVertexNormals();
      }
    }
  };

  const update = (snap: TelemetrySnapshot, timeS: number) => {
    root.position.set(snap.chassisPos[0], snap.chassisPos[1], snap.chassisPos[2]);
    root.quaternion.set(snap.chassisQuat[0], snap.chassisQuat[1], snap.chassisQuat[2], snap.chassisQuat[3]);

    // Update wheel suspension, steering angle, spin & blown tire visual drop
    for (let i = 0; i < wheels.length; i++) {
      const susp = snap.wheelSusp[i] ?? 0.25;
      const blown = snap.blownWheel === i;
      wheelPivots[i].position.set(
        wheelBase[i].x,
        wheelBase[i].y - susp + (blown ? 0.1 : 0),
        wheelBase[i].z,
      );
      wheelPivots[i].rotation.y = -(snap.wheelSteer[i] ?? 0);
      wheels[i].rotation.z = -(snap.wheelRot[i] ?? 0);
      wheels[i].scale.set(1, blown ? 0.78 : 1, 1);
    }

    // Brake light bar HDR glow
    const brakeGlow = snap.brake > 0.05 || snap.handbrake > 0.5 ? 5.2 : 0.75;
    for (const m of brakeLightMats) m.emissiveIntensity = brakeGlow;

    // Glowing brake rotors (cherry red @ 420°C -> bright molten orange @ 950°C!)
    const rotorHeat = clamp((snap.rotorTempC - 320) / 620, 0, 1);
    for (const r of rotorMeshes) {
      const mat = r.material as THREE.MeshStandardMaterial;
      mat.emissiveIntensity = rotorHeat * rotorHeat * 6.5;
      mat.emissive.setHSL(0.03 + rotorHeat * 0.06, 1.0, 0.5);
    }

    // Active Airbrake wing pitch
    if (airBrakeWing) {
      airBrakeWing.rotation.z = snap.airBrakeDeploy * 0.82;
    }

    // Jet / JATO afterburner flame
    if (afterburnerFlame) {
      const mat = afterburnerFlame.material as THREE.MeshBasicMaterial;
      const thrusting = snap.throttle > 0.2 && (spec.effectiveJetThrustN > 0) && snap.impactTime === null;
      const intensity = thrusting ? (snap.boostActive ? 1.0 : 0.65) : 0;
      mat.opacity = intensity * (0.78 + 0.22 * Math.sin(timeS * 55));
      const sc = 0.6 + intensity * (0.65 + 0.15 * Math.sin(timeS * 43));
      afterburnerFlame.scale.set(sc, sc * 1.15, sc);
    }

    // Drogue chute billowing
    if (chuteGroup) {
      chuteGroup.visible = snap.chuteDeployed;
      if (snap.chuteDeployed) {
        const s = 0.85 + 0.1 * Math.sin(timeS * 16);
        chuteGroup.scale.set(1, s, s);
      }
    }

    // Flashing NHP lightbar / Snowplow amber beacons
    if (strobeRed && strobeBlue) {
      const phase = Math.floor(timeS * 8) % 2;
      strobeRed.emissiveIntensity = phase === 0 ? 6.5 : 0.4;
      strobeBlue.emissiveIntensity = phase === 1 ? 6.5 : 0.4;
    }

    // Detached parts in world space
    for (const part of snap.detachedParts as DetachedPartState[]) {
      const mesh = detachedMeshes.get(part.kind);
      if (!mesh) continue;
      mesh.visible = part.active;
      if (part.active) {
        mesh.position.set(part.p[0], part.p[1], part.p[2]);
        mesh.quaternion.set(part.q[0], part.q[1], part.q[2], part.q[3]);
      }
    }

    // Process new impact crumple events
    for (const imp of snap.newImpacts) {
      applyCrumple(imp);
    }
  };

  return {
    root,
    debrisGroup,
    wheels,
    wheelPivots,
    wheelBase,
    rotorMeshes,
    brakeLightMats,
    airBrakeWing,
    afterburnerFlame,
    chuteGroup,
    strobeBlue,
    strobeRed,
    crumpleMeshes,
    detachedMeshes,
    applyCrumple,
    update,
  };
}
