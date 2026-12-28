// Photorealistic Canadian Highway World Builder & Dynamic Particle/Weather Engine:
// - Physically based Sky + PMREM environment map reflections per Canadian biome
// - Animated Arctic Aurora Borealis shader ribbons
// - Multi-km PBR Canadian highway (wet puddles, milled rumble strips, W-beam steel guardrails)
// - Layered boreal spruce/fir forest (instanced), granite Shield outcrops, Rockies silhouettes
// - Authentic Canadian TAC signage, Radar Gantry LED matrix, 28-chunk Fracture Barrier
// - Live Corridor Traffic, Moose Crossing, Black Ice sheen patches, Sparks/Smoke/Spray/Weather

import * as THREE from 'three';
import { Sky } from 'three/examples/jsm/objects/Sky.js';
import {
  BARRIER, BIOMES, ROAD_WIDTH, SHOULDER_WIDTH, TRAP_TIERS,
  type BiomeId, type GameMode, type TrapTierId,
} from '../sim/constants.ts';
import type { BlackIcePatch, TelemetrySnapshot, TrafficAgentState } from '../sim/joltSim.ts';
import { makeRng, range } from '../sim/rng.ts';
import {
  createAsphaltPBR, createBarrierTexture, createBrakingApronTexture,
  createRadarMatrixTexture, createSignTexture,
} from './textures.ts';
import { disposeObject3D } from './dispose.ts';

interface Particle {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  life: number;
  size: number;
  r: number;
  g: number;
  b: number;
}

export interface WorldController {
  root: THREE.Group;
  sun: THREE.DirectionalLight;
  radarLight: THREE.PointLight;
  chunkMeshes: THREE.Mesh[];
  setRadarDisplay: (top: string, reading: string, colorHex?: string) => void;
  resetBarrier: (chunkStart: Float32Array) => void;
  syncFromSnapshot: (snap: TelemetrySnapshot, dt: number, timeS: number, cameraPos: THREE.Vector3) => void;
  dispose: () => void;
}

export function buildCanadianWorld(
  scene: THREE.Scene,
  renderer: THREE.WebGLRenderer,
  biomeId: BiomeId,
  tierId: TrapTierId,
  mode: GameMode,
  blackIcePatches: BlackIcePatch[],
  treeMultiplier: number,
  shadowsEnabled: boolean,
  shadowSize: number,
): WorldController {
  const biome = BIOMES[biomeId];
  const tier = TRAP_TIERS[tierId];
  const barrierX = mode === 'braking' ? tier.radarX + tier.brakingZoneLen : tier.barrierX;
  const roadLength = tier.roadLength + 2000;

  const root = new THREE.Group();
  scene.add(root);

  // --- Physically Based Sky + PMREM Environment Map for Class-A Car Clearcoat Reflections ---
  const sky = new Sky();
  sky.scale.setScalar(18000);
  const skyU = sky.material.uniforms;
  skyU['turbidity'].value = biome.weather === 'rain' ? 12 : biome.weather === 'snow' ? 9 : biome.hasAurora ? 1.2 : 4.2;
  skyU['rayleigh'].value = biome.hasAurora ? 0.35 : biome.weather === 'rain' ? 1.4 : 2.2;
  skyU['mieCoefficient'].value = biome.weather === 'clear' ? 0.004 : 0.015;
  skyU['mieDirectionalG'].value = 0.84;

  const phi = THREE.MathUtils.degToRad(90 - biome.sunElevation);
  const theta = THREE.MathUtils.degToRad(biome.sunAzimuth);
  const sunDir = new THREE.Vector3().setFromSphericalCoords(1, phi, theta);
  skyU['sunPosition'].value.copy(sunDir);
  root.add(sky);

  // Bake Sky into PMREM cube environment map so car paint & wet asphalt reflect real sky!
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  const envSky = new Sky();
  envSky.scale.setScalar(100);
  envSky.material.uniforms['turbidity'].value = skyU['turbidity'].value;
  envSky.material.uniforms['rayleigh'].value = skyU['rayleigh'].value;
  envSky.material.uniforms['mieCoefficient'].value = skyU['mieCoefficient'].value;
  envSky.material.uniforms['mieDirectionalG'].value = skyU['mieDirectionalG'].value;
  envSky.material.uniforms['sunPosition'].value.copy(sunDir);
  envScene.add(envSky);
  const envRT = pmrem.fromScene(envScene, 0.02);
  scene.environment = envRT.texture;
  scene.background = new THREE.Color(biome.fogColor);
  scene.fog = new THREE.FogExp2(biome.fogColor, biome.weather === 'snow' ? 0.0016 : biome.weather === 'rain' ? 0.00125 : 0.00058);
  pmrem.dispose();

  // --- Atmospheric Lighting ---
  const isNight = Boolean(biome.hasAurora);
  const hemi = new THREE.HemisphereLight(
    isNight ? 0x38bdf8 : biome.weather === 'rain' ? 0x9fb2c2 : 0xffe8d2,
    biome.groundColor,
    isNight ? 0.72 : 1.05,
  );
  root.add(hemi);

  const sun = new THREE.DirectionalLight(
    isNight ? 0x93c5fd : biome.sunElevation < 12 ? 0xffcf9e : 0xfff7ed,
    isNight ? 0.9 : biome.weather === 'rain' ? 1.25 : 2.35,
  );
  sun.castShadow = shadowsEnabled;
  sun.shadow.mapSize.set(shadowSize, shadowSize);
  sun.shadow.bias = -0.0004;
  Object.assign(sun.shadow.camera, { left: -45, right: 45, top: 45, bottom: -45, near: 2, far: 240 });
  root.add(sun, sun.target);

  // --- Animated Aurora Borealis Curtain (Arctic Ice Road biome!) ---
  let auroraMat: THREE.ShaderMaterial | null = null;
  if (biome.hasAurora) {
    auroraMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 } },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        varying vec2 vUv;
        void main() {
          float wave = sin(vUv.x * 16.0 + uTime * 0.45) * 0.5 + sin(vUv.x * 31.0 - uTime * 0.3) * 0.3;
          float band = smoothstep(0.0, 0.25, vUv.y) * smoothstep(1.0, 0.2, vUv.y);
          float rays = 0.55 + 0.45 * sin(vUv.x * 95.0 + wave * 4.0 + uTime * 0.8);
          vec3 col = mix(vec3(0.08, 0.95, 0.52), vec3(0.42, 0.28, 0.96), vUv.y);
          float alpha = band * rays * (0.45 + 0.35 * sin(vUv.x * 7.0 + uTime * 0.2)) * 0.55;
          gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.72));
        }
      `,
    });
    const aurora = new THREE.Mesh(new THREE.PlaneGeometry(roadLength * 1.4, 520, 48, 1), auroraMat);
    aurora.position.set(roadLength * 0.42, 340, -680);
    aurora.rotation.x = 0.28;
    root.add(aurora);
  }

  // --- Ground Terrain Floor ---
  const groundMat = new THREE.MeshStandardMaterial({
    color: biome.groundColor,
    roughness: biome.defaultSurface === 'snow' || biome.defaultSurface === 'ice' ? 0.65 : 0.94,
    metalness: 0.04,
  });
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(roadLength + 3600, 3200), groundMat);
  ground.rotation.x = -Math.PI / 2;
  ground.position.set(roadLength / 2 - 400, -0.05, 0);
  ground.receiveShadow = true;
  root.add(ground);

  // --- PBR Canadian Highway Asphalt with Wet Specular Puddles ---
  const asphalt = createAsphaltPBR(biome.wetness, biome.defaultSurface === 'snow');
  const repeatLen = (roadLength + 400) / 18;
  asphalt.map.repeat.set(1, repeatLen);
  asphalt.roughnessMap.repeat.set(1, repeatLen);
  asphalt.bumpMap.repeat.set(1, repeatLen);

  const roadMat = new THREE.MeshStandardMaterial({
    map: asphalt.map,
    roughnessMap: asphalt.roughnessMap,
    bumpMap: asphalt.bumpMap,
    bumpScale: 0.035,
    roughness: 1.0,
    metalness: biome.wetness > 0.5 ? 0.22 : 0.08,
    envMapIntensity: 0.9 + biome.wetness * 1.35,
  });
  const road = new THREE.Mesh(new THREE.PlaneGeometry(ROAD_WIDTH, roadLength + 400), roadMat);
  road.rotation.x = -Math.PI / 2;
  road.rotation.z = -Math.PI / 2;
  road.position.set(roadLength / 2 - 200, 0.0, 0);
  road.receiveShadow = true;
  root.add(road);

  // Gravel / Snow Shoulders
  const shMat = new THREE.MeshStandardMaterial({
    color: biome.defaultSurface === 'snow' || biome.defaultSurface === 'ice' ? 0xcbd5e1 : 0x6f6c64,
    roughness: 0.95,
  });
  for (const side of [-1, 1]) {
    const sh = new THREE.Mesh(new THREE.PlaneGeometry(roadLength + 400, SHOULDER_WIDTH), shMat);
    sh.rotation.x = -Math.PI / 2;
    sh.position.set(roadLength / 2 - 200, -0.012, side * (ROAD_WIDTH / 2 + SHOULDER_WIDTH / 2));
    sh.receiveShadow = true;
    root.add(sh);
  }

  // Glossy Black Ice Patches on asphalt
  if (blackIcePatches.length > 0) {
    const iceMat = new THREE.MeshPhysicalMaterial({
      color: 0x1e293b,
      roughness: 0.03,
      metalness: 0.2,
      clearcoat: 1.0,
      clearcoatRoughness: 0.02,
      transparent: true,
      opacity: 0.72,
      envMapIntensity: 2.2,
    });
    for (const p of blackIcePatches) {
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(p.xEnd - p.xStart, p.halfWidth * 2), iceMat);
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.set((p.xStart + p.xEnd) / 2, 0.014, p.zCenter);
      root.add(mesh);
    }
  }

  // Galvanized W-Beam Steel Highway Guardrails + Reflective Posts
  const railMat = new THREE.MeshStandardMaterial({ color: 0x9ca3af, metalness: 0.78, roughness: 0.32 });
  const railZ = ROAD_WIDTH / 2 + SHOULDER_WIDTH + 0.35;
  for (const side of [-1, 1]) {
    const beam = new THREE.Mesh(new THREE.BoxGeometry(roadLength + 300, 0.34, 0.14), railMat);
    beam.position.set(roadLength / 2 - 150, 0.72, side * railZ);
    beam.castShadow = false;
    beam.receiveShadow = true;
    root.add(beam);
  }
  const nPosts = Math.min(2600, Math.floor(roadLength / 8));
  const postMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(0.12, 0.95, 0.12), railMat, nPosts * 2);
  const orangeMarkerMat = new THREE.MeshStandardMaterial({ color: 0xf97316, emissive: 0x7c2d12, emissiveIntensity: 0.4, roughness: 0.4 });
  const snowMarkers = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.035, 0.035, 1.85, 6), orangeMarkerMat, Math.floor(nPosts / 3) * 2);
  const m4 = new THREE.Matrix4();
  const qId = new THREE.Quaternion();
  let pIdx = 0;
  let mIdx = 0;
  for (let i = 0; i < nPosts; i++) {
    const x = -100 + i * 8;
    for (const side of [-1, 1]) {
      m4.compose(new THREE.Vector3(x, 0.48, side * (railZ + 0.12)), qId, new THREE.Vector3(1, 1, 1));
      postMesh.setMatrixAt(pIdx++, m4);
      if (i % 3 === 0 && mIdx < snowMarkers.count) {
        m4.compose(new THREE.Vector3(x, 0.92, side * (railZ + 0.45)), qId, new THREE.Vector3(1, 1, 1));
        snowMarkers.setMatrixAt(mIdx++, m4);
      }
    }
  }
  root.add(postMesh, snowMarkers);

  // --- Layered Boreal Spruce / Fir Forest (2-Tier Crowns + Trunks, Instanced) ---
  const rng = makeRng(2026 + biomeId.charCodeAt(0) * 97);
  const treeCount = Math.round(3200 * biome.treeDensity * treeMultiplier);
  if (treeCount > 0) {
    const crownColor = biome.defaultSurface === 'snow' || biome.defaultSurface === 'ice' ? 0x1e382e : 0x1b3a28;
    const crownLow = new THREE.InstancedMesh(
      new THREE.ConeGeometry(1.0, 1.0, 7),
      new THREE.MeshStandardMaterial({ color: crownColor, roughness: 0.92 }),
      treeCount,
    );
    const crownTop = new THREE.InstancedMesh(
      new THREE.ConeGeometry(0.72, 0.85, 7),
      new THREE.MeshStandardMaterial({ color: biome.defaultSurface === 'snow' ? 0xcad8e2 : 0x224833, roughness: 0.88 }),
      treeCount,
    );
    const trunks = new THREE.InstancedMesh(
      new THREE.CylinderGeometry(0.14, 0.24, 1.0, 6),
      new THREE.MeshStandardMaterial({ color: 0x3b2c20, roughness: 0.95 }),
      treeCount,
    );
    for (let i = 0; i < treeCount; i++) {
      const x = range(rng, -240, roadLength + 200);
      const side = rng() < 0.5 ? -1 : 1;
      const z = side * (ROAD_WIDTH / 2 + SHOULDER_WIDTH + 6.5 + Math.pow(rng(), 1.55) * 280);
      if (Math.abs(x - barrierX) < 55 && Math.abs(z) < 35) {
        m4.makeScale(0, 0, 0);
        crownLow.setMatrixAt(i, m4);
        crownTop.setMatrixAt(i, m4);
        trunks.setMatrixAt(i, m4);
        continue;
      }
      const h = range(rng, 9, 24);
      const r = h * range(rng, 0.17, 0.25);
      m4.compose(new THREE.Vector3(x, h * 0.44, z), qId, new THREE.Vector3(r, h * 0.56, r));
      crownLow.setMatrixAt(i, m4);
      m4.compose(new THREE.Vector3(x, h * 0.78, z), qId, new THREE.Vector3(r * 0.92, h * 0.46, r * 0.92));
      crownTop.setMatrixAt(i, m4);
      m4.compose(new THREE.Vector3(x, h * 0.14, z), qId, new THREE.Vector3(1, h * 0.28, 1));
      trunks.setMatrixAt(i, m4);
    }
    crownLow.castShadow = shadowsEnabled;
    root.add(crownLow, crownTop, trunks);
  }

  // --- Canadian Shield Granite Rock Cuts & Distant Mountain Peaks ---
  if (biome.mountainHeight > 15) {
    const nRocks = Math.round(240 * treeMultiplier);
    const rockGeo = new THREE.DodecahedronGeometry(1, 1);
    const rockMat = new THREE.MeshStandardMaterial({
      color: biome.defaultSurface === 'snow' ? 0x6b7885 : 0x4b5157,
      roughness: 0.92,
      flatShading: true,
    });
    const rocks = new THREE.InstancedMesh(rockGeo, rockMat, nRocks);
    for (let i = 0; i < nRocks; i++) {
      const x = range(rng, -200, roadLength + 600);
      const side = rng() < 0.5 ? -1 : 1;
      const far = rng() < 0.55;
      const z = side * (far ? range(rng, 220, 720) : range(rng, 18, 55));
      const h = far ? range(rng, biome.mountainHeight * 0.65, biome.mountainHeight * 1.45) : range(rng, 4, 14);
      const sx = far ? range(rng, 110, 260) : range(rng, 7, 22);
      const sz = far ? range(rng, 90, 220) : range(rng, 6, 16);
      m4.compose(new THREE.Vector3(x, h * 0.32, z), qId, new THREE.Vector3(sx, h, sz));
      rocks.setMatrixAt(i, m4);
    }
    root.add(rocks);
  }

  // --- Authentic Canadian TAC MUTCDC Road Signage ---
  const addSign = (tex: THREE.CanvasTexture, x: number, w: number, h: number, side = 1) => {
    const g = new THREE.Group();
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 3.1, 8), railMat);
    pole.position.y = 1.55;
    const plate = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h),
      new THREE.MeshStandardMaterial({ map: tex, roughness: 0.35, metalness: 0.08 }),
    );
    plate.position.set(-0.08, 3.0 + h / 2 - 0.3, 0);
    plate.rotation.y = -Math.PI / 2;
    g.add(pole, plate);
    g.position.set(x, 0, side * (ROAD_WIDTH / 2 + SHOULDER_WIDTH + 1.6));
    root.add(g);
  };

  addSign(createSignTexture('transcanada', biomeId === 'shield' ? '17' : biomeId === 'seatosky' ? '99' : biomeId === 'coquihalla' ? '5' : biomeId === 'prairie' ? '33' : '1', biome.region.toUpperCase()), 55, 1.5, 1.5, 1);
  addSign(createSignTexture('max', String(biome.speedLimitSign)), 135, 1.25, 1.56, 1);
  addSign(createSignTexture('moose', 'NEXT 30 KM'), 420, 1.5, 1.5, 1);
  if (biomeId === 'coquihalla') {
    addSign(createSignTexture('runaway', 'BRAKE CHECK', '8% GRADE'), 760, 1.8, 1.4, 1);
  } else if (biomeId === 'arctic' || biomeId === 'seatosky') {
    addSign(createSignTexture('warning', 'BRIDGE ICES', 'BEFORE ROAD'), 760, 1.65, 1.65, 1);
  }
  addSign(createSignTexture('radar', `${tier.label}`, `${tier.targetKmh} KM/H`), tier.radarX - 420, 1.7, 1.7, 1);

  // Braking Zone distance boards (300m / 200m / 100m / 50m) & Checkered Stop Apron!
  if (mode === 'braking') {
    for (const d of [300, 200, 100, 50]) {
      if (d < tier.brakingZoneLen) {
        addSign(createSignTexture('runaway', `${d} M`, 'TO WALL'), barrierX - d, 1.5, 1.5, 1);
        addSign(createSignTexture('runaway', `${d} M`, 'TO WALL'), barrierX - d, 1.5, 1.5, -1);
      }
    }
    const apron = new THREE.Mesh(
      new THREE.PlaneGeometry(6.0, ROAD_WIDTH),
      new THREE.MeshStandardMaterial({ map: createBrakingApronTexture(), roughness: 0.7 }),
    );
    apron.rotation.x = -Math.PI / 2;
    apron.position.set(barrierX - 3.2, 0.02, 0);
    root.add(apron);
  }

  // --- Steel Overhead Radar Gantry + Live LED Matrix ---
  const gantryMat = new THREE.MeshStandardMaterial({ color: 0x64748b, metalness: 0.75, roughness: 0.35 });
  for (const side of [-1, 1]) {
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.55, 8.2, 0.55), gantryMat);
    leg.position.set(tier.radarX, 4.1, side * (ROAD_WIDTH / 2 + 1.4));
    leg.castShadow = shadowsEnabled;
    root.add(leg);
  }
  const crossBeam = new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.85, ROAD_WIDTH + 3.6), gantryMat);
  crossBeam.position.set(tier.radarX, 8.2, 0);
  root.add(crossBeam);

  let radarTex = createRadarMatrixTexture(tier.label, `${tier.targetKmh}`, '#ffb000');
  const radarDisplayMat = new THREE.MeshBasicMaterial({ map: radarTex });
  const radarDisplay = new THREE.Mesh(new THREE.PlaneGeometry(5.6, 2.8), radarDisplayMat);
  radarDisplay.position.set(tier.radarX - 0.42, 8.8, 0);
  radarDisplay.rotation.y = -Math.PI / 2;
  root.add(radarDisplay);

  const radarLight = new THREE.PointLight(0xff2a2a, 0, 95);
  radarLight.position.set(tier.radarX - 1.5, 6.8, 0);
  root.add(radarLight);

  const setRadarDisplay = (top: string, reading: string, colorHex = '#ffb000') => {
    radarTex.dispose();
    radarTex = createRadarMatrixTexture(top, reading, colorHex);
    radarDisplayMat.map = radarTex;
    radarDisplayMat.needsUpdate = true;
  };

  // --- 28-Chunk Physics-Driven Fracture Barrier ---
  const cw = BARRIER.width / BARRIER.cols;
  const ch = BARRIER.height / BARRIER.rows;
  const chunkGeo = new THREE.BoxGeometry(BARRIER.thickness, ch * 0.97, cw * 0.97);
  const barrierTex = createBarrierTexture(tier.barrierMaterial);
  const chunkMat = new THREE.MeshStandardMaterial({
    map: barrierTex,
    roughness: tier.barrierMaterial === 'titanium' || tier.barrierMaterial === 'steel' ? 0.3 : 0.78,
    metalness: tier.barrierMaterial === 'titanium' ? 0.85 : tier.barrierMaterial === 'steel' ? 0.65 : 0.1,
  });
  const chunkMeshes: THREE.Mesh[] = [];
  for (let i = 0; i < BARRIER.cols * BARRIER.rows; i++) {
    const mesh = new THREE.Mesh(chunkGeo, chunkMat);
    mesh.castShadow = shadowsEnabled;
    mesh.receiveShadow = true;
    root.add(mesh);
    chunkMeshes.push(mesh);
  }

  // --- Corridor AI Traffic Pool & Animated Crossing Moose ---
  const trafficMeshes = new Map<number, THREE.Group>();
  const ensureTrafficMesh = (agent: TrafficAgentState): THREE.Group => {
    let g = trafficMeshes.get(agent.id);
    if (g) return g;
    g = new THREE.Group();
    const bodyMat = new THREE.MeshPhysicalMaterial({
      color: agent.color,
      metalness: 0.45,
      roughness: 0.3,
      clearcoat: 0.7,
    });
    const body = new THREE.Mesh(new THREE.BoxGeometry(agent.length, agent.height * 0.65, agent.width), bodyMat);
    body.castShadow = shadowsEnabled;
    g.add(body);
    const tail = new THREE.Mesh(
      new THREE.BoxGeometry(0.08, 0.18, agent.width * 0.82),
      new THREE.MeshStandardMaterial({ color: 0xff1e1e, emissive: 0xff1e1e, emissiveIntensity: 3.0 }),
    );
    tail.position.set(-agent.length / 2 - 0.02, 0.08, 0);
    g.add(tail);
    root.add(g);
    trafficMeshes.set(agent.id, g);
    return g;
  };

  // Stylized Crossing Moose
  const mooseGroup = new THREE.Group();
  const mooseMat = new THREE.MeshStandardMaterial({ color: 0x3b2a1e, roughness: 0.92 });
  const mBody = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.95, 0.75), mooseMat);
  mBody.position.y = 1.45;
  const mHead = new THREE.Mesh(new THREE.BoxGeometry(0.65, 0.5, 0.42), mooseMat);
  mHead.position.set(1.15, 1.9, 0);
  mooseGroup.add(mBody, mHead);
  for (const [lx, lz] of [[0.7, 0.25], [0.7, -0.25], [-0.7, 0.25], [-0.7, -0.25]]) {
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.07, 1.2, 6), mooseMat);
    leg.position.set(lx, 0.6, lz);
    mooseGroup.add(leg);
  }
  mooseGroup.visible = false;
  root.add(mooseGroup);

  // --- Dynamic Particle System (Smoke, Water Spray, Sparks, Concrete Dust, Rain/Snow) ---
  const MAX_PARTICLES = 420;
  const pPool: Particle[] = Array.from({ length: MAX_PARTICLES }, () => ({
    active: false, x: 0, y: -100, z: 0, vx: 0, vy: 0, vz: 0, age: 0, life: 1, size: 1, r: 1, g: 1, b: 1,
  }));
  let pCursor = 0;
  const pPosArr = new Float32Array(MAX_PARTICLES * 3);
  const pColArr = new Float32Array(MAX_PARTICLES * 3);
  const pGeo = new THREE.BufferGeometry();
  pGeo.setAttribute('position', new THREE.BufferAttribute(pPosArr, 3));
  pGeo.setAttribute('color', new THREE.BufferAttribute(pColArr, 3));
  const pMat = new THREE.PointsMaterial({
    size: 0.72,
    vertexColors: true,
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
  });
  const pPoints = new THREE.Points(pGeo, pMat);
  pPoints.frustumCulled = false;
  root.add(pPoints);

  const spawnParticle = (
    x: number, y: number, z: number,
    vx: number, vy: number, vz: number,
    life: number, r: number, g: number, b: number,
  ) => {
    const p = pPool[pCursor];
    pCursor = (pCursor + 1) % MAX_PARTICLES;
    p.active = true;
    p.x = x; p.y = y; p.z = z;
    p.vx = vx; p.vy = vy; p.vz = vz;
    p.age = 0; p.life = life;
    p.r = r; p.g = g; p.b = b;
  };

  // Ambient falling rain or snow streaks around camera
  const weatherCount = biome.weather === 'rain' || biome.weather === 'snow' ? 650 : 0;
  const wPos = new Float32Array(weatherCount * 3);
  let weatherPoints: THREE.Points | null = null;
  if (weatherCount > 0) {
    for (let i = 0; i < weatherCount; i++) {
      wPos[i * 3] = (Math.random() - 0.5) * 90;
      wPos[i * 3 + 1] = Math.random() * 28;
      wPos[i * 3 + 2] = (Math.random() - 0.5) * 70;
    }
    const wGeo = new THREE.BufferGeometry();
    wGeo.setAttribute('position', new THREE.BufferAttribute(wPos, 3));
    const wMat = new THREE.PointsMaterial({
      color: biome.weather === 'snow' ? 0xf1f5f9 : 0xcbd5e1,
      size: biome.weather === 'snow' ? 0.24 : 0.14,
      transparent: true,
      opacity: biome.weather === 'snow' ? 0.8 : 0.45,
      depthWrite: false,
    });
    weatherPoints = new THREE.Points(wGeo, wMat);
    weatherPoints.frustumCulled = false;
    root.add(weatherPoints);
  }

  let barrierBurstDone = false;

  const resetBarrier = (chunkStart: Float32Array) => {
    barrierBurstDone = false;
    for (let k = 0; k < chunkMeshes.length; k++) {
      const o = k * 7;
      chunkMeshes[k].position.set(chunkStart[o], chunkStart[o + 1], chunkStart[o + 2]);
      chunkMeshes[k].quaternion.set(0, 0, 0, 1);
    }
  };

  const syncFromSnapshot = (snap: TelemetrySnapshot, dt: number, timeS: number, cameraPos: THREE.Vector3) => {
    if (auroraMat) auroraMat.uniforms.uTime.value = timeS;

    // Sync barrier chunks
    if (snap.barrierActive) {
      const arr = snap.chunkTransforms;
      for (let k = 0; k < chunkMeshes.length; k++) {
        const o = k * 7;
        chunkMeshes[k].position.set(arr[o], arr[o + 1], arr[o + 2]);
        chunkMeshes[k].quaternion.set(arr[o + 3], arr[o + 4], arr[o + 5], arr[o + 6]);
      }
      if (!barrierBurstDone) {
        barrierBurstDone = true;
        // Concrete dust + orange spark explosion!
        for (let i = 0; i < 65; i++) {
          const isSpark = i % 3 === 0;
          spawnParticle(
            snap.chassisPos[0] + 2,
            1.4 + Math.random() * 1.6,
            snap.chassisPos[2] + (Math.random() - 0.5) * 4,
            (Math.random() - 0.1) * 32,
            2 + Math.random() * 11,
            (Math.random() - 0.5) * 20,
            isSpark ? 0.65 : 1.7,
            isSpark ? 1.0 : 0.78,
            isSpark ? 0.55 : 0.76,
            isSpark ? 0.12 : 0.72,
          );
        }
      }
    }

    // Sync Corridor Traffic & Moose
    for (const agent of snap.traffic) {
      const g = ensureTrafficMesh(agent);
      g.position.set(agent.x, agent.y, agent.z);
    }
    if (snap.moose && snap.moose.active) {
      mooseGroup.visible = true;
      mooseGroup.position.set(snap.moose.x, 0, snap.moose.z);
      mooseGroup.rotation.y = snap.moose.vz > 0 ? -Math.PI / 2 : Math.PI / 2;
    } else {
      mooseGroup.visible = false;
    }

    // Emit tire smoke (braking/handbrake/drift), wet roostertail spray, or blown-wheel sparks!
    const [px, py, pz] = snap.chassisPos;
    const speedMs = snap.speedKmh / 3.6;
    if (speedMs > 12) {
      if (snap.brake > 0.55 || snap.handbrake > 0.5 || Math.abs(snap.latG) > 0.65) {
        for (let s = -1; s <= 1; s += 2) {
          spawnParticle(
            px - 1.5, 0.25, pz + s * 0.85,
            speedMs * 0.25, 0.9 + Math.random() * 1.4, (Math.random() - 0.5) * 2.5,
            0.85, 0.86, 0.88, 0.92,
          );
        }
      }
      if (biome.wetness > 0.45 && speedMs > 22) {
        for (let s = -1; s <= 1; s += 2) {
          spawnParticle(
            px - 2.2, 0.35, pz + s * 0.9,
            speedMs * 0.35, 1.4 + Math.random() * 2.2, s * 1.2 + (Math.random() - 0.5),
            0.55, 0.72, 0.8, 0.88,
          );
        }
      }
      if (snap.blownWheel >= 0 || snap.onShoulder) {
        const spark = snap.blownWheel >= 0;
        spawnParticle(
          px + 1.0, 0.2, pz + (Math.random() - 0.5) * 1.4,
          speedMs * 0.4, 1.5 + Math.random() * 3.5, (Math.random() - 0.5) * 4,
          spark ? 0.4 : 0.7,
          spark ? 1.0 : 0.62,
          spark ? 0.62 : 0.58,
          spark ? 0.15 : 0.5,
        );
      }
    }

    // Step particles
    for (let i = 0; i < MAX_PARTICLES; i++) {
      const p = pPool[i];
      if (!p.active) {
        pPosArr[i * 3 + 1] = -200;
        continue;
      }
      p.age += dt;
      if (p.age >= p.life) {
        p.active = false;
        pPosArr[i * 3 + 1] = -200;
        continue;
      }
      p.vy -= 5.2 * dt;
      p.x += p.vx * dt;
      p.y = Math.max(0.08, p.y + p.vy * dt);
      p.z += p.vz * dt;
      const fade = 1 - p.age / p.life;
      pPosArr[i * 3] = p.x;
      pPosArr[i * 3 + 1] = p.y;
      pPosArr[i * 3 + 2] = p.z;
      pColArr[i * 3] = p.r * fade;
      pColArr[i * 3 + 1] = p.g * fade;
      pColArr[i * 3 + 2] = p.b * fade;
    }
    pGeo.attributes.position.needsUpdate = true;
    pGeo.attributes.color.needsUpdate = true;

    // Step ambient falling weather around camera
    if (weatherPoints) {
      const fallSpeed = biome.weather === 'snow' ? 6.5 : 28.0;
      const posAttr = weatherPoints.geometry.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < weatherCount; i++) {
        let wy = posAttr.getY(i) - fallSpeed * dt;
        let wx = posAttr.getX(i) - speedMs * 0.45 * dt;
        if (wy < 0) wy += 28;
        if (wx < cameraPos.x - 35) wx += 90;
        if (wx > cameraPos.x + 55) wx -= 90;
        let wz = posAttr.getZ(i);
        if (wz < cameraPos.z - 35) wz += 70;
        if (wz > cameraPos.z + 35) wz -= 70;
        posAttr.setXYZ(i, wx, wy, wz);
      }
      posAttr.needsUpdate = true;
    }

    // Track sun shadow frustum smoothly around vehicle
    sun.position.set(px + sunDir.x * 75, Math.max(22, py + sunDir.y * 75), pz + sunDir.z * 75);
    sun.target.position.set(px + 12, py, pz);
  };

  const dispose = () => {
    scene.remove(root);
    disposeObject3D(root);
    envRT.dispose();
    if (scene.environment === envRT.texture) scene.environment = null;
  };

  return {
    root,
    sun,
    radarLight,
    chunkMeshes,
    setRadarDisplay,
    resetBarrier,
    syncFromSnapshot,
    dispose,
  };
}
