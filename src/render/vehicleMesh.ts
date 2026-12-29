// Real High-Poly 3D GLB Vehicle Loader, Auto-Normalizer & Dynamic Braking Rig:
// - Loads real automotive .glb assets (Draco & raw glTF 2.0) from jsDelivr CDN with an instant memory cache
// - Auto-normalizes every model's world Box3 (fixing 0.05m FBX cm exports & 34.5m oversized exports)
//   to match exact real-world spec.length (metres), centered on X/Z with tires planted flush on y=0 asphalt
// - Ground contact ambient-occlusion shadow decal underneath chassis
// - Dynamic nose-dive braking pitch (snap.pitchDeg) & lateral roll
// - HDR crimson rear brake-light emitters, 4 glowing thermal brake rotor discs (400-1000°C),
//   active aero airbrake wing, high-speed drogue parachute, and heavy-haul tandem cargo trailer!

import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { VEHICLES, type EffectiveVehicleSpec, type VehicleSpec } from '../sim/vehicles.ts';
import type { TelemetrySnapshot } from '../sim/joltSim.ts';
import { clamp } from '../sim/math.ts';

export interface VehicleVisual {
  root: THREE.Group;
  bodyTiltGroup: THREE.Group;
  update: (snap: TelemetrySnapshot, timeS: number) => void;
  setShowroomPose: (x: number, z: number, timeS: number, previewBrake?: boolean) => void;
  dispose: () => void;
}

// Singleton Draco + GLTF Loader & Master Normalized Template Cache
let gltfLoader: GLTFLoader | null = null;
const templateCache = new Map<string, Promise<THREE.Group>>();

function getGltfLoader(): GLTFLoader {
  if (!gltfLoader) {
    const draco = new DRACOLoader();
    draco.setDecoderPath('https://cdn.jsdelivr.net/npm/three@0.188.0/examples/jsm/libs/draco/gltf/');
    draco.preload();
    gltfLoader = new GLTFLoader();
    gltfLoader.setDRACOLoader(draco);
  }
  return gltfLoader;
}

let cachedAoShadowTex: THREE.CanvasTexture | null = null;
function getContactShadowTexture(): THREE.CanvasTexture {
  if (cachedAoShadowTex) return cachedAoShadowTex;
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 128;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(128, 64, 12, 128, 64, 120);
  grad.addColorStop(0, 'rgba(0, 0, 0, 0.88)');
  grad.addColorStop(0.58, 'rgba(0, 0, 0, 0.62)');
  grad.addColorStop(0.84, 'rgba(0, 0, 0, 0.22)');
  grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 256, 128);
  const tex = new THREE.CanvasTexture(c);
  cachedAoShadowTex = tex;
  return tex;
}

function loadNormalizedTemplate(spec: VehicleSpec): Promise<THREE.Group> {
  const existing = templateCache.get(spec.id);
  if (existing) return existing;

  const targetLength = spec.addTrailer ? 5.15 : spec.length;

  const p = new Promise<THREE.Group>((resolve, reject) => {
    getGltfLoader().load(
      spec.glbUrl,
      (gltf) => {
        const master = new THREE.Group();
        const rawScene = gltf.scene;

        const orient = new THREE.Group();
        orient.rotation.y = spec.glbYawRad;
        orient.add(rawScene);
        orient.updateMatrixWorld(true);

        // Measure raw oriented bounding box (catches 0.05m cm-scale & 34.5m oversized exports!)
        const box = new THREE.Box3().setFromObject(orient);
        const rawSize = box.getSize(new THREE.Vector3());
        const scale = targetLength / Math.max(0.0005, rawSize.x);
        orient.scale.setScalar(scale);
        orient.updateMatrixWorld(true);

        // Recompute normalized bounding box and center X/Z, plant bottom tires at y = 0!
        const normBox = new THREE.Box3().setFromObject(orient);
        const center = normBox.getCenter(new THREE.Vector3());
        const xOffset = spec.addTrailer ? spec.length / 2 - targetLength / 2 : 0;
        orient.position.set(-center.x + xOffset, -normBox.min.y, -center.z);
        orient.updateMatrixWorld(true);

        // Upgrade materials for AgX + PMREM highway reflections & shadows
        orient.traverse((obj) => {
          const mesh = obj as THREE.Mesh;
          if (!mesh.isMesh) return;
          mesh.castShadow = true;
          mesh.receiveShadow = true;
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          for (const mat of mats) {
            const std = mat as THREE.MeshStandardMaterial;
            if (std && 'envMapIntensity' in std) {
              std.envMapIntensity = 1.05;
              if (std.transparent && std.opacity < 0.85) {
                std.envMapIntensity = 1.45;
              }
            }
          }
        });

        master.add(orient);
        resolve(master);
      },
      undefined,
      (err) => reject(err),
    );
  });

  templateCache.set(spec.id, p);
  return p;
}

// Background prefetch of remaining fleet vehicles so showroom carousel switching is 0ms instant
let fleetPrefetchStarted = false;
export function prefetchFleetModels(priorityId?: string) {
  if (fleetPrefetchStarted) return;
  fleetPrefetchStarted = true;
  const queue = VEHICLES.filter((v) => v.id !== priorityId);
  let idx = 0;
  const next = () => {
    if (idx >= queue.length) return;
    const v = queue[idx++];
    loadNormalizedTemplate(v)
      .catch(() => {})
      .finally(() => setTimeout(next, 180));
  };
  setTimeout(next, 900);
}

function cloneTemplateWithUniqueMaterials(template: THREE.Group, spec: VehicleSpec): {
  model: THREE.Group;
  clonedMats: THREE.Material[];
} {
  const model = template.clone(true);
  const clonedMats: THREE.Material[] = [];
  const paintRegex = spec.paintableMatPattern ? new RegExp(spec.paintableMatPattern, 'i') : null;

  model.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh || !mesh.material) return;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    const cloneOne = (m: THREE.Material) => {
      const c = m.clone();
      const std = c as THREE.MeshPhysicalMaterial;
      if (paintRegex && paintRegex.test(c.name || '') && std.color && !std.map) {
        std.color.setHex(spec.color);
        if ('metalness' in std) std.metalness = Math.max(std.metalness ?? 0.4, 0.55);
        if ('roughness' in std) std.roughness = Math.min(std.roughness ?? 0.3, 0.24);
      }
      clonedMats.push(c);
      return c;
    };
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(cloneOne) : cloneOne(mesh.material);
  });

  return { model, clonedMats };
}

export function buildVehicleVisual(spec: EffectiveVehicleSpec, onLoaded?: () => void): VehicleVisual {
  const root = new THREE.Group();
  const { length: L, width: W, height: H } = spec;
  const disposableGeos: THREE.BufferGeometry[] = [];
  const disposableMats: THREE.Material[] = [];

  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    disposableGeos.push(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    disposableMats.push(m);
    return m;
  };

  // 1. Ground Contact Ambient-Occlusion Shadow Plane (sits flush at y = 0.015)
  const aoPlane = new THREE.Mesh(
    trackGeo(new THREE.PlaneGeometry(L * 1.16, W * 1.24)),
    trackMat(
      new THREE.MeshBasicMaterial({
        map: getContactShadowTexture(),
        transparent: true,
        opacity: 0.88,
        depthWrite: false,
      }),
    ),
  );
  aoPlane.rotation.x = -Math.PI / 2;
  aoPlane.position.y = 0.016;
  root.add(aoPlane);

  // 2. Suspension Pitch & Roll Pivot Group (pivots around wheel axle height!)
  const pivotY = spec.wheelRadius;
  const bodyTiltGroup = new THREE.Group();
  bodyTiltGroup.position.y = pivotY;
  root.add(bodyTiltGroup);

  // Offset container inside bodyTiltGroup so y = 0 here corresponds to tire bottom on asphalt
  const groundAnchor = new THREE.Group();
  groundAnchor.position.y = -pivotY;
  bodyTiltGroup.add(groundAnchor);

  // 3. Sleek Translucent Wireframe Stream-Hull (only shown for <0.6s while .glb downloads)
  const holoMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: spec.color,
      emissive: spec.color,
      emissiveIntensity: 0.55,
      wireframe: true,
      transparent: true,
      opacity: 0.35,
    }),
  );
  const holoMesh = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(L * 0.94, H * 0.68, W * 0.9, 6, 3, 4)), holoMat);
  holoMesh.position.y = H * 0.42;
  groundAnchor.add(holoMesh);

  // 4. Load & Attach Real High-Poly 3D GLB Model
  let disposed = false;
  loadNormalizedTemplate(spec)
    .then((template) => {
      if (disposed) return;
      const { model, clonedMats } = cloneTemplateWithUniqueMaterials(template, spec);
      disposableMats.push(...clonedMats);
      holoMesh.visible = false;
      groundAnchor.add(model);
      onLoaded?.();
      prefetchFleetModels(spec.id);
    })
    .catch(() => {
      // Keep sculpted fallback visible if offline
      holoMat.wireframe = false;
      holoMat.opacity = 0.95;
    });

  // 5. Heavy Commercial Tandem Cargo Trailer (for Class-8 Heavy Haul Rig 18.5t-36.3t!)
  if (spec.addTrailer) {
    const trailerGroup = new THREE.Group();
    const trLen = 6.1;
    const trX = -L / 2 + trLen / 2 + 0.15;
    const boxMat = trackMat(
      new THREE.MeshPhysicalMaterial({
        color: 0xdbe2ea,
        metalness: 0.65,
        roughness: 0.28,
        clearcoat: 0.6,
        envMapIntensity: 1.5,
      }),
    );
    const frameMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x181c24, metalness: 0.6, roughness: 0.45 }));
    const stripeMat = trackMat(
      new THREE.MeshStandardMaterial({ color: 0xef4444, emissive: 0xb91c1c, emissiveIntensity: 0.8, roughness: 0.3 }),
    );

    const cargoBox = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(trLen, 2.32, W * 0.96)), boxMat);
    cargoBox.position.set(trX, 1.02 + 1.16, 0);
    cargoBox.castShadow = true;
    cargoBox.receiveShadow = true;
    trailerGroup.add(cargoBox);

    const chassisBeam = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(trLen + 0.7, 0.28, W * 0.62)), frameMat);
    chassisBeam.position.set(trX + 0.3, 0.88, 0);
    trailerGroup.add(chassisBeam);

    // DOT red/white reflective conspicuity tape along trailer sides
    for (const s of [-1, 1]) {
      const tape = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(trLen * 0.94, 0.09, 0.02)), stripeMat);
      tape.position.set(trX, 1.08, s * (W * 0.485));
      trailerGroup.add(tape);
    }

    // Dual-tandem rear trailer tires & rims
    const trWheelGeo = trackGeo(new THREE.CylinderGeometry(spec.wheelRadius, spec.wheelRadius, 0.34, 20));
    trWheelGeo.rotateX(Math.PI / 2);
    const trRimGeo = trackGeo(new THREE.CylinderGeometry(spec.wheelRadius * 0.58, spec.wheelRadius * 0.58, 0.36, 16));
    trRimGeo.rotateX(Math.PI / 2);
    const tireMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x12151a, roughness: 0.84 }));
    const rimMat = trackMat(new THREE.MeshStandardMaterial({ color: 0xcbd5e1, metalness: 0.88, roughness: 0.2 }));
    for (const ax of [-1.35, -3.45]) {
      for (const s of [-1, 1]) {
        const w = new THREE.Mesh(trWheelGeo, tireMat);
        w.position.set(ax, spec.wheelRadius, s * (W * 0.42));
        w.castShadow = true;
        const r = new THREE.Mesh(trRimGeo, rimMat);
        r.position.copy(w.position);
        trailerGroup.add(w, r);
      }
    }
    groundAnchor.add(trailerGroup);
  }

  // 6. Clean Recessed HDR Crimson Brake-Light Strip & Asphalt Glow (no protruding wheel/bumper geometry!)
  const brakeLightMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x550404,
      emissive: 0xff1212,
      emissiveIntensity: 0.4,
      roughness: 0.15,
    }),
  );
  const rearY = clamp(H * 0.46, 0.46, 0.98);
  for (const s of [-1, 1]) {
    const tailLamp = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.02, 0.04, W * 0.13)), brakeLightMat);
    tailLamp.position.set(-L * 0.478, rearY, s * (W * 0.22));
    groundAnchor.add(tailLamp);
  }

  // Rear red point light casting real crimson brake glow onto asphalt behind the car!
  const brakeRoadLight = new THREE.PointLight(0xff1414, 0.3, 8.5);
  brakeRoadLight.position.set(-L * 0.52, 0.52, 0);
  groundAnchor.add(brakeRoadLight);

  // 7. Recessed Thermal Rotor Point-Light Glow inside front wheel wells (zero protruding disc geometry!)
  const rotorLightL = new THREE.PointLight(0xff3b00, 0, 2.2);
  const rotorLightR = new THREE.PointLight(0xff3b00, 0, 2.2);
  const frontAx = spec.axles[0] ?? L * 0.3;
  rotorLightL.position.set(frontAx, spec.wheelRadius, -W * 0.36);
  rotorLightR.position.set(frontAx, spec.wheelRadius, W * 0.36);
  groundAnchor.add(rotorLightL, rotorLightR);

  // 8. Active Carbon Aero Airbrake Decklid Wing (tucked cleanly on rear deck!)
  let airBrakeWing: THREE.Group | null = null;
  if (spec.activeAirBrake) {
    airBrakeWing = new THREE.Group();
    airBrakeWing.position.set(-L * 0.43, H * 0.63, 0);
    const wingMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x11151c, metalness: 0.55, roughness: 0.25 }));
    const accentMat = trackMat(new THREE.MeshStandardMaterial({ color: spec.color, metalness: 0.6, roughness: 0.2 }));
    const blade = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.28, 0.032, W * 0.68)), wingMat);
    blade.position.set(-0.04, 0.08, 0);
    blade.castShadow = true;
    airBrakeWing.add(blade);
    for (const s of [-1, 1]) {
      const pylon = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.1, 0.1, 0.025)), wingMat);
      pylon.position.set(0, 0.04, s * (W * 0.2));
      const plate = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.32, 0.11, 0.02)), accentMat);
      plate.position.set(-0.04, 0.08, s * (W * 0.34));
      airBrakeWing.add(pylon, plate);
    }
    groundAnchor.add(airBrakeWing);
  }

  // 9. High-Speed Drogue Parachute (Northstar X-600 at 310+ km/h!)
  let chuteGroup: THREE.Group | null = null;
  if (spec.hasChute) {
    chuteGroup = new THREE.Group();
    const chuteMat = trackMat(new THREE.MeshStandardMaterial({ color: 0xf97316, side: THREE.DoubleSide, roughness: 0.65 }));
    const canopy = new THREE.Mesh(
      trackGeo(new THREE.SphereGeometry(1.35, 16, 12, 0, Math.PI * 2, 0, Math.PI * 0.56)),
      chuteMat,
    );
    canopy.rotation.z = -Math.PI / 2;
    canopy.position.set(-L * 0.5 - 4.4, 0.95, 0);
    const cordMat = trackMat(new THREE.LineBasicMaterial({ color: 0xe2e8f0 }));
    for (const [oy, oz] of [[0.85, 0.85], [0.85, -0.85], [-0.55, 0.85], [-0.55, -0.85]]) {
      const cGeo = trackGeo(
        new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(-L * 0.49, 0.65, 0),
          new THREE.Vector3(-L * 0.5 - 3.7, 0.95 + oy, oz),
        ]),
      );
      chuteGroup.add(new THREE.Line(cGeo, cordMat));
    }
    chuteGroup.add(canopy);
    chuteGroup.visible = false;
    groundAnchor.add(chuteGroup);
  }

  // Baseline rest height of Jolt chassis CoM so we can track vertical crash hops cleanly while keeping tires flush at y=0 on flat asphalt!
  let restChassisY: number | null = null;

  const update = (snap: TelemetrySnapshot, timeS: number) => {
    if (restChassisY === null && snap.tick > 2) {
      restChassisY = snap.chassisPos[1];
    }
    const baseH = restChassisY ?? (spec.wheelRadius + spec.suspMax * 0.45 + H / 2);
    const yDelta = snap.impactTime === null ? 0 : Math.max(0, snap.chassisPos[1] - baseH);

    root.position.set(snap.chassisPos[0], yDelta, snap.chassisPos[2]);
    root.quaternion.set(snap.chassisQuat[0], snap.chassisQuat[1], snap.chassisQuat[2], snap.chassisQuat[3]);

    // Dynamic mechanical nose-dive under SPACEBAR braking (-Z rotation pitches +X nose down!) + subtle lateral body roll
    const pitchRad = -THREE.MathUtils.degToRad(snap.pitchDeg);
    const rollRad = clamp(snap.latG * 0.045, -0.09, 0.09);
    // Add crisp ABS / lockup chassis judder when wheels lock!
    const judder = snap.wheelsLocked[0]
      ? Math.sin(timeS * 68) * 0.008
      : snap.absActive
        ? Math.sin(timeS * 95) * 0.004
        : 0;
    bodyTiltGroup.rotation.set(rollRad, 0, pitchRad + judder);

    // HDR crimson brake lights + road reflection glow!
    const braking = snap.brakeDemand > 0.04;
    brakeLightMat.emissiveIntensity = braking ? (snap.wheelsLocked[0] ? 6.5 : 4.8) : 0.4;
    brakeRoadLight.intensity = braking ? 4.6 : 0.25;

    // Thermal brake rotor glow inside front wheel wells (420°C -> 950°C!)
    const rotorHeat = clamp((snap.rotorTempC - 360) / 580, 0, 1);
    const rGlow = rotorHeat * rotorHeat * 3.8;
    rotorLightL.intensity = rGlow;
    rotorLightR.intensity = rGlow;

    // Active airbrake wing deployment
    if (airBrakeWing) {
      airBrakeWing.position.y = H * 0.63 + snap.airBrakeDeploy * 0.11;
      airBrakeWing.rotation.z = snap.airBrakeDeploy * 0.52;
    }

    // Drogue parachute billowing
    if (chuteGroup) {
      chuteGroup.visible = snap.chuteDeployed;
      if (snap.chuteDeployed) {
        const s = 0.88 + 0.09 * Math.sin(timeS * 18);
        chuteGroup.scale.set(1, s, s);
      }
    }

    if (holoMesh.visible) {
      holoMat.emissiveIntensity = 0.45 + 0.3 * Math.sin(timeS * 6);
    }
  };

  const setShowroomPose = (x: number, z: number, timeS: number, previewBrake = false) => {
    root.position.set(x, 0, z);
    root.rotation.set(0, 0, 0);
    bodyTiltGroup.rotation.set(0, 0, previewBrake ? -0.03 : 0);
    brakeLightMat.emissiveIntensity = previewBrake ? 5.8 : 1.15;
    brakeRoadLight.intensity = previewBrake ? 4.5 : 0.8;
    if (holoMesh.visible) {
      holoMat.emissiveIntensity = 0.45 + 0.3 * Math.sin(timeS * 6);
    }
  };

  const dispose = () => {
    disposed = true;
    for (const g of disposableGeos) g.dispose();
    for (const m of disposableMats) m.dispose();
  };

  return {
    root,
    bodyTiltGroup,
    update,
    setShowroomPose,
    dispose,
  };
}
