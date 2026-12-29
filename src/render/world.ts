// High-Speed Photorealistic Canadian Highway World & Braking Zone Visual Engine:
// - Physically Based Sky + PMREM environment map reflections for real 3D GLB clearcoat paint
// - High-frequency speed cues: 9m asphalt repeats, 4m guardrail posts, 6m reflective road studs,
//   and overhead steel speed-light arches every 32m so 200-600 km/h feels blisteringly fast!
// - FIA/F1-style Braking Zone markers (350m..50m boards + painted asphalt lines + glowing S-Rank Target Stop Box)
// - Dual black tire skidmark trails on asphalt during wheel lockup / threshold scrub + thick tire smoke!

import * as THREE from 'three';
import { Sky } from 'three/examples/jsm/objects/Sky.js';
import {
  BARRIER, BIOMES, ROAD_WIDTH, SHOULDER_WIDTH, TRAP_TIERS,
  type BiomeId, type GameMode, type TrapTierId,
} from '../sim/constants.ts';
import type { TelemetrySnapshot } from '../sim/joltSim.ts';
import { makeRng, range } from '../sim/rng.ts';
import {
  createAsphaltPBR, createBarrierTexture, createBrakeBoardTexture,
  createBrakingApronTexture, createRadarMatrixTexture, createSignTexture,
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
  treeMultiplier: number,
  shadowsEnabled: boolean,
  shadowSize: number,
): WorldController {
  const biome = BIOMES[biomeId];
  const tier = TRAP_TIERS[tierId];
  const barrierX = tier.barrierX;
  const roadLength = tier.roadLength + 900;

  const root = new THREE.Group();
  scene.add(root);

  // --- Physically Based Sky + PMREM Environment Map for High-Poly GLB Clearcoat Reflections ---
  const sky = new Sky();
  sky.scale.setScalar(16000);
  const skyU = sky.material.uniforms;
  skyU['turbidity'].value = biome.weather === 'rain' ? 11 : biome.weather === 'snow' ? 8.5 : biome.hasAurora ? 1.2 : 3.8;
  skyU['rayleigh'].value = biome.hasAurora ? 0.35 : biome.weather === 'rain' ? 1.4 : 2.3;
  skyU['mieCoefficient'].value = biome.weather === 'clear' ? 0.004 : 0.014;
  skyU['mieDirectionalG'].value = 0.85;

  const phi = THREE.MathUtils.degToRad(90 - biome.sunElevation);
  const theta = THREE.MathUtils.degToRad(biome.sunAzimuth);
  const sunDir = new THREE.Vector3().setFromSphericalCoords(1, phi, theta);
  skyU['sunPosition'].value.copy(sunDir);
  root.add(sky);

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
  // Crisp high-visibility motorsport distance clarity (no thick white fog washout!)
  scene.fog = new THREE.FogExp2(
    biome.fogColor,
    biome.weather === 'snow' ? 0.00055 : biome.weather === 'rain' ? 0.00042 : 0.00014,
  );
  pmrem.dispose();

  // --- Atmospheric Lighting ---
  const isNight = Boolean(biome.hasAurora);
  const hemi = new THREE.HemisphereLight(
    isNight ? 0x38bdf8 : biome.weather === 'rain' ? 0x94a8b8 : 0xdbeafe,
    biome.groundColor,
    isNight ? 0.58 : 0.62,
  );
  root.add(hemi);

  const sun = new THREE.DirectionalLight(
    isNight ? 0x93c5fd : biome.sunElevation < 18 ? 0xffcfa0 : 0xfff5e8,
    isNight ? 0.95 : biome.weather === 'rain' ? 1.05 : 1.55,
  );
  sun.castShadow = shadowsEnabled;
  sun.shadow.mapSize.set(shadowSize, shadowSize);
  sun.shadow.bias = -0.00035;
  Object.assign(sun.shadow.camera, { left: -34, right: 34, top: 34, bottom: -34, near: 2, far: 210 });
  root.add(sun, sun.target);

  // --- Animated Aurora Borealis Curtain (Yukon Arctic Ice Road!) ---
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
          float alpha = band * rays * (0.45 + 0.35 * sin(vUv.x * 7.0 + uTime * 0.2)) * 0.58;
          gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.76));
        }
      `,
    });
    const aurora = new THREE.Mesh(new THREE.PlaneGeometry(roadLength * 1.5, 480, 48, 1), auroraMat);
    aurora.position.set(roadLength * 0.45, 310, -580);
    aurora.rotation.x = 0.28;
    root.add(aurora);
  }

  // --- Ground Terrain Floor ---
  const groundMat = new THREE.MeshStandardMaterial({
    color: biome.groundColor,
    roughness: biome.defaultSurface === 'snow' || biome.defaultSurface === 'ice' ? 0.62 : 0.94,
    metalness: 0.04,
  });
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(roadLength + 2800, 2600), groundMat);
  ground.rotation.x = -Math.PI / 2;
  ground.position.set(roadLength / 2 - 300, -0.05, 0);
  ground.receiveShadow = true;
  root.add(ground);

  // --- High-Frequency PBR Canadian Highway Asphalt (9m repeat -> intense optical velocity!) ---
  const asphalt = createAsphaltPBR(biome.wetness, biome.defaultSurface === 'snow');
  const repeatLen = (roadLength + 300) / 9;
  asphalt.map.repeat.set(1, repeatLen);
  asphalt.roughnessMap.repeat.set(1, repeatLen);
  asphalt.bumpMap.repeat.set(1, repeatLen);

  const roadMat = new THREE.MeshStandardMaterial({
    map: asphalt.map,
    roughnessMap: asphalt.roughnessMap,
    bumpMap: asphalt.bumpMap,
    bumpScale: 0.032,
    roughness: 1.0,
    metalness: biome.wetness > 0.5 ? 0.18 : 0.06,
    envMapIntensity: 0.55 + biome.wetness * 0.85,
  });
  const road = new THREE.Mesh(new THREE.PlaneGeometry(ROAD_WIDTH, roadLength + 300), roadMat);
  road.rotation.x = -Math.PI / 2;
  road.rotation.z = -Math.PI / 2;
  road.position.set(roadLength / 2 - 150, 0.0, 0);
  road.receiveShadow = true;
  root.add(road);

  // Gravel / Snow Shoulders
  const shMat = new THREE.MeshStandardMaterial({
    color: biome.defaultSurface === 'snow' || biome.defaultSurface === 'ice' ? 0xcbd5e1 : 0x5c5a54,
    roughness: 0.94,
  });
  for (const side of [-1, 1]) {
    const sh = new THREE.Mesh(new THREE.PlaneGeometry(roadLength + 300, SHOULDER_WIDTH), shMat);
    sh.rotation.x = -Math.PI / 2;
    sh.position.set(roadLength / 2 - 150, -0.012, side * (ROAD_WIDTH / 2 + SHOULDER_WIDTH / 2));
    sh.receiveShadow = true;
    root.add(sh);
  }

  // --- Reflective Cat's-Eye Road Studs every 6m (huge low-camera peripheral speed cue!) ---
  const m4 = new THREE.Matrix4();
  const qId = new THREE.Quaternion();
  const nStuds = Math.min(900, Math.floor((barrierX + 120) / 6));
  const studMat = new THREE.MeshStandardMaterial({
    color: 0xfef08a,
    emissive: 0xf59e0b,
    emissiveIntensity: 2.2,
    roughness: 0.2,
  });
  const studs = new THREE.InstancedMesh(new THREE.BoxGeometry(0.14, 0.035, 0.12), studMat, nStuds * 3);
  let sIdx = 0;
  for (let i = 0; i < nStuds; i++) {
    const x = -20 + i * 6;
    // Centerline + both outer edge reflectors
    for (const zPos of [0, -(ROAD_WIDTH / 2 - 0.55), ROAD_WIDTH / 2 - 0.55]) {
      m4.compose(new THREE.Vector3(x, 0.018, zPos), qId, new THREE.Vector3(1, 1, 1));
      studs.setMatrixAt(sIdx++, m4);
    }
  }
  root.add(studs);

  // --- Galvanized W-Beam Steel Guardrails + Dense 4m Posts ---
  const railMat = new THREE.MeshStandardMaterial({ color: 0x9ca3af, metalness: 0.8, roughness: 0.3 });
  const railZ = ROAD_WIDTH / 2 + SHOULDER_WIDTH + 0.32;
  for (const side of [-1, 1]) {
    const beam = new THREE.Mesh(new THREE.BoxGeometry(roadLength + 240, 0.34, 0.14), railMat);
    beam.position.set(roadLength / 2 - 120, 0.72, side * railZ);
    beam.receiveShadow = true;
    root.add(beam);
  }
  const nPosts = Math.min(1800, Math.floor(roadLength / 4));
  const postMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(0.12, 0.95, 0.12), railMat, nPosts * 2);
  const delinMat = new THREE.MeshStandardMaterial({
    color: 0xf97316,
    emissive: 0xea580c,
    emissiveIntensity: 1.6,
    roughness: 0.3,
  });
  const delinMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(0.05, 0.22, 0.08), delinMat, Math.floor(nPosts / 2) * 2);
  let pIdx = 0;
  let dIdx = 0;
  for (let i = 0; i < nPosts; i++) {
    const x = -60 + i * 4;
    for (const side of [-1, 1]) {
      m4.compose(new THREE.Vector3(x, 0.48, side * (railZ + 0.12)), qId, new THREE.Vector3(1, 1, 1));
      postMesh.setMatrixAt(pIdx++, m4);
      if (i % 2 === 0 && dIdx < delinMesh.count) {
        m4.compose(new THREE.Vector3(x, 1.02, side * (railZ + 0.02)), qId, new THREE.Vector3(1, 1, 1));
        delinMesh.setMatrixAt(dIdx++, m4);
      }
    }
  }
  root.add(postMesh, delinMesh);

  // --- Overhead Proving-Ground Highway Light Arches every 32m (whip overhead for F1 tunnel-speed sensation!) ---
  const archSpacing = 32;
  const nArches = Math.min(80, Math.floor((barrierX + 40) / archSpacing));
  const archSteelMat = new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.82, roughness: 0.32 });
  const archLedLaunchMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });
  const archLedBrakeMat = new THREE.MeshBasicMaterial({ color: 0xef4444 });
  const archSpanZ = ROAD_WIDTH + SHOULDER_WIDTH * 2 + 1.2;

  for (let i = 0; i < nArches; i++) {
    const ax = 24 + i * archSpacing;
    if (Math.abs(ax - tier.radarX) < 14 || Math.abs(ax - barrierX) < 10) continue;
    const inBrakeZone = ax > tier.radarX;
    for (const side of [-1, 1]) {
      const col = new THREE.Mesh(new THREE.BoxGeometry(0.26, 6.6, 0.26), archSteelMat);
      col.position.set(ax, 3.3, side * (archSpanZ / 2));
      root.add(col);
    }
    const header = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.32, archSpanZ + 0.4), archSteelMat);
    header.position.set(ax, 6.6, 0);
    const ledBar = new THREE.Mesh(
      new THREE.BoxGeometry(0.18, 0.1, ROAD_WIDTH * 0.82),
      inBrakeZone ? archLedBrakeMat : archLedLaunchMat,
    );
    ledBar.position.set(ax, 6.38, 0);
    root.add(header, ledBar);
  }

  // --- Start Launch Grid Paint & Lights at X = 0 ---
  const startLine = new THREE.Mesh(
    new THREE.PlaneGeometry(2.4, ROAD_WIDTH),
    new THREE.MeshStandardMaterial({ map: createBarrierTexture('concrete'), roughness: 0.65 }),
  );
  startLine.rotation.x = -Math.PI / 2;
  startLine.position.set(3.2, 0.015, 0);
  root.add(startLine);

  // --- FIA / F1 Braking Zone Countdown Boards (350m..50m) + Painted Road Threshold Lines + S-Rank Stop Box! ---
  const addSign = (tex: THREE.CanvasTexture, x: number, w: number, h: number, side = 1, yBase = 1.5) => {
    const g = new THREE.Group();
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.065, yBase + 1.2, 8), railMat);
    pole.position.y = (yBase + 1.2) / 2;
    const plate = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h),
      new THREE.MeshStandardMaterial({ map: tex, roughness: 0.3, metalness: 0.08 }),
    );
    plate.position.set(-0.08, yBase + h / 2, 0);
    plate.rotation.y = -Math.PI / 2;
    g.add(pole, plate);
    g.position.set(x, 0, side * (ROAD_WIDTH / 2 + SHOULDER_WIDTH + 1.35));
    root.add(g);
  };

  addSign(
    createSignTexture(
      'transcanada',
      biomeId === 'shield' ? '17' : biomeId === 'seatosky' ? '99' : biomeId === 'coquihalla' ? '5' : biomeId === 'prairie' ? '33' : '1',
      biome.region.toUpperCase(),
    ),
    35,
    1.5,
    1.5,
    1,
  );
  addSign(createSignTexture('max', String(biome.speedLimitSign)), 85, 1.25, 1.56, 1);

  if (mode === 'braking') {
    const stripeWhite = new THREE.MeshBasicMaterial({ color: 0xf8fafc, transparent: true, opacity: 0.72 });
    const stripeRed = new THREE.MeshBasicMaterial({ color: 0xef4444, transparent: true, opacity: 0.85 });
    for (const d of [800, 600, 500, 400, 350, 300, 250, 200, 150, 100, 50]) {
      if (d < tier.brakingZoneLen - 12) {
        const bx = barrierX - d;
        const bTex = createBrakeBoardTexture(d);
        addSign(bTex, bx, 2.35, 1.48, 1, 1.35);
        addSign(bTex, bx, 2.35, 1.48, -1, 1.35);
        // Transverse white/red braking line painted directly across the asphalt!
        const line = new THREE.Mesh(
          new THREE.PlaneGeometry(0.45, ROAD_WIDTH - 0.8),
          d <= 150 ? stripeRed : stripeWhite,
        );
        line.rotation.x = -Math.PI / 2;
        line.position.set(bx, 0.014, 0);
        root.add(line);
      }
    }

    // Glowing Emerald S-Rank Target Stop Box right in front of the Crash Barrier!
    const boxLen = tier.targetBoxLen;
    const stopBox = new THREE.Mesh(
      new THREE.PlaneGeometry(boxLen, ROAD_WIDTH - 0.6),
      new THREE.MeshBasicMaterial({
        map: createBrakingApronTexture(),
        transparent: true,
        opacity: 0.92,
      }),
    );
    stopBox.rotation.x = -Math.PI / 2;
    stopBox.position.set(barrierX - boxLen / 2 - 0.25, 0.018, 0);
    root.add(stopBox);
  }

  // --- Steel Overhead Radar Speed Gantry + Live LED Matrix ---
  const gantryMat = new THREE.MeshStandardMaterial({ color: 0x64748b, metalness: 0.78, roughness: 0.32 });
  for (const side of [-1, 1]) {
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.55, 7.8, 0.55), gantryMat);
    leg.position.set(tier.radarX, 3.9, side * (ROAD_WIDTH / 2 + 1.4));
    leg.castShadow = shadowsEnabled;
    root.add(leg);
  }
  const crossBeam = new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.85, ROAD_WIDTH + 3.6), gantryMat);
  crossBeam.position.set(tier.radarX, 7.8, 0);
  root.add(crossBeam);

  let radarTex = createRadarMatrixTexture(`TRAP ${tier.targetKmh} GATE`, `${tier.targetKmh}`, '#38bdf8');
  const radarDisplayMat = new THREE.MeshBasicMaterial({ map: radarTex });
  const radarDisplay = new THREE.Mesh(new THREE.PlaneGeometry(5.8, 2.9), radarDisplayMat);
  radarDisplay.position.set(tier.radarX - 0.44, 8.3, 0);
  radarDisplay.rotation.y = -Math.PI / 2;
  root.add(radarDisplay);

  const radarLight = new THREE.PointLight(0xef4444, 0, 95);
  radarLight.position.set(tier.radarX - 1.5, 6.4, 0);
  root.add(radarLight);

  const setRadarDisplay = (top: string, reading: string, colorHex = '#38bdf8') => {
    radarTex.dispose();
    radarTex = createRadarMatrixTexture(top, reading, colorHex);
    radarDisplayMat.map = radarTex;
    radarDisplayMat.needsUpdate = true;
  };

  // --- Layered Boreal Spruce / Fir Forest & Rockies Silhouettes ---
  const rng = makeRng(2026 + biomeId.charCodeAt(0) * 97);
  const treeCount = Math.round(2400 * biome.treeDensity * treeMultiplier);
  if (treeCount > 0) {
    const crownColor = biome.defaultSurface === 'snow' || biome.defaultSurface === 'ice' ? 0x1e382e : 0x193826;
    const crownLow = new THREE.InstancedMesh(
      new THREE.ConeGeometry(1.0, 1.0, 7),
      new THREE.MeshStandardMaterial({ color: crownColor, roughness: 0.92 }),
      treeCount,
    );
    const crownTop = new THREE.InstancedMesh(
      new THREE.ConeGeometry(0.72, 0.85, 7),
      new THREE.MeshStandardMaterial({
        color: biome.defaultSurface === 'snow' ? 0xcbd5e1 : 0x234c35,
        roughness: 0.88,
      }),
      treeCount,
    );
    const trunks = new THREE.InstancedMesh(
      new THREE.CylinderGeometry(0.14, 0.24, 1.0, 6),
      new THREE.MeshStandardMaterial({ color: 0x3b2c20, roughness: 0.95 }),
      treeCount,
    );
    for (let i = 0; i < treeCount; i++) {
      const x = range(rng, -160, roadLength + 180);
      const side = rng() < 0.5 ? -1 : 1;
      const z = side * (ROAD_WIDTH / 2 + SHOULDER_WIDTH + 5.5 + Math.pow(rng(), 1.6) * 240);
      if (Math.abs(x - barrierX) < 48 && Math.abs(z) < 32) {
        m4.makeScale(0, 0, 0);
        crownLow.setMatrixAt(i, m4);
        crownTop.setMatrixAt(i, m4);
        trunks.setMatrixAt(i, m4);
        continue;
      }
      const h = range(rng, 9, 23);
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

  if (biome.mountainHeight > 15) {
    const nRocks = Math.round(200 * treeMultiplier);
    const rockMat = new THREE.MeshStandardMaterial({
      color: biome.defaultSurface === 'snow' ? 0x6b7885 : 0x474e56,
      roughness: 0.92,
      flatShading: true,
    });
    const rocks = new THREE.InstancedMesh(new THREE.DodecahedronGeometry(1, 1), rockMat, nRocks);
    for (let i = 0; i < nRocks; i++) {
      const x = range(rng, -180, roadLength + 500);
      const side = rng() < 0.5 ? -1 : 1;
      const far = rng() < 0.6;
      const z = side * (far ? range(rng, 190, 680) : range(rng, 16, 48));
      const h = far ? range(rng, biome.mountainHeight * 0.65, biome.mountainHeight * 1.45) : range(rng, 4, 13);
      const sx = far ? range(rng, 100, 240) : range(rng, 7, 20);
      const sz = far ? range(rng, 85, 200) : range(rng, 6, 15);
      m4.compose(new THREE.Vector3(x, h * 0.32, z), qId, new THREE.Vector3(sx, h, sz));
      rocks.setMatrixAt(i, m4);
    }
    root.add(rocks);
  }

  // --- 28-Chunk Physics-Driven Fracture Barrier ---
  const cw = BARRIER.width / BARRIER.cols;
  const ch = BARRIER.height / BARRIER.rows;
  const chunkGeo = new THREE.BoxGeometry(BARRIER.thickness, ch * 0.97, cw * 0.97);
  const barrierTex = createBarrierTexture(tier.barrierMaterial);
  const chunkMat = new THREE.MeshStandardMaterial({
    map: barrierTex,
    roughness: tier.barrierMaterial === 'titanium' || tier.barrierMaterial === 'steel' ? 0.28 : 0.76,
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

  // --- Dual Tire Black Asphalt Skidmark Pool (continuous feathered rubber ribbons!) ---
  const MAX_SKIDS = 420;
  const skidCanvas = document.createElement('canvas');
  skidCanvas.width = 64;
  skidCanvas.height = 32;
  const sg = skidCanvas.getContext('2d')!;
  const sGrad = sg.createLinearGradient(0, 0, 0, 32);
  sGrad.addColorStop(0, 'rgba(8,9,12,0)');
  sGrad.addColorStop(0.22, 'rgba(8,9,12,0.85)');
  sGrad.addColorStop(0.78, 'rgba(8,9,12,0.85)');
  sGrad.addColorStop(1, 'rgba(8,9,12,0)');
  sg.fillStyle = sGrad;
  sg.fillRect(0, 0, 64, 32);
  const skidTex = new THREE.CanvasTexture(skidCanvas);

  const skidGeo = new THREE.PlaneGeometry(2.6, 0.3);
  skidGeo.rotateX(-Math.PI / 2);
  const skidMat = new THREE.MeshBasicMaterial({
    map: skidTex,
    transparent: true,
    opacity: 0.48,
    depthWrite: false,
  });
  const skidInst = new THREE.InstancedMesh(skidGeo, skidMat, MAX_SKIDS);
  skidInst.frustumCulled = false;
  const zeroScale = new THREE.Matrix4().makeScale(0, 0, 0);
  for (let i = 0; i < MAX_SKIDS; i++) skidInst.setMatrixAt(i, zeroScale);
  root.add(skidInst);
  let skidCursor = 0;
  let lastSkidX = -999;

  // --- Dynamic Particle System (Soft Radial Gaussian Smoke Puffs, Wet Spray, Sparks, Barrier Dust) ---
  const puffCanvas = document.createElement('canvas');
  puffCanvas.width = 64;
  puffCanvas.height = 64;
  const pg = puffCanvas.getContext('2d')!;
  const pGrad = pg.createRadialGradient(32, 32, 2, 32, 32, 31);
  pGrad.addColorStop(0, 'rgba(255,255,255,0.92)');
  pGrad.addColorStop(0.42, 'rgba(255,255,255,0.48)');
  pGrad.addColorStop(0.78, 'rgba(255,255,255,0.12)');
  pGrad.addColorStop(1, 'rgba(255,255,255,0)');
  pg.fillStyle = pGrad;
  pg.fillRect(0, 0, 64, 64);
  const puffTex = new THREE.CanvasTexture(puffCanvas);

  const MAX_PARTICLES = 460;
  const pPool: Particle[] = Array.from({ length: MAX_PARTICLES }, () => ({
    active: false, x: 0, y: -100, z: 0, vx: 0, vy: 0, vz: 0, age: 0, life: 1, r: 1, g: 1, b: 1,
  }));
  let pCursor = 0;
  const pPosArr = new Float32Array(MAX_PARTICLES * 3);
  const pColArr = new Float32Array(MAX_PARTICLES * 3);
  const pGeo = new THREE.BufferGeometry();
  pGeo.setAttribute('position', new THREE.BufferAttribute(pPosArr, 3));
  pGeo.setAttribute('color', new THREE.BufferAttribute(pColArr, 3));
  const pMat = new THREE.PointsMaterial({
    size: 1.35,
    map: puffTex,
    vertexColors: true,
    transparent: true,
    opacity: 0.58,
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
      wPos[i * 3 + 1] = Math.random() * 26;
      wPos[i * 3 + 2] = (Math.random() - 0.5) * 70;
    }
    const wGeo = new THREE.BufferGeometry();
    wGeo.setAttribute('position', new THREE.BufferAttribute(wPos, 3));
    const wMat = new THREE.PointsMaterial({
      color: biome.weather === 'snow' ? 0xf1f5f9 : 0xcbd5e1,
      size: biome.weather === 'snow' ? 0.24 : 0.14,
      transparent: true,
      opacity: biome.weather === 'snow' ? 0.82 : 0.48,
      depthWrite: false,
    });
    weatherPoints = new THREE.Points(wGeo, wMat);
    weatherPoints.frustumCulled = false;
    root.add(weatherPoints);
  }

  let barrierBurstDone = false;

  const resetBarrier = (chunkStart: Float32Array) => {
    barrierBurstDone = false;
    lastSkidX = -999;
    skidCursor = 0;
    for (let i = 0; i < MAX_SKIDS; i++) skidInst.setMatrixAt(i, zeroScale);
    skidInst.instanceMatrix.needsUpdate = true;
    for (let k = 0; k < chunkMeshes.length; k++) {
      const o = k * 7;
      chunkMeshes[k].position.set(chunkStart[o], chunkStart[o + 1], chunkStart[o + 2]);
      chunkMeshes[k].quaternion.set(0, 0, 0, 1);
    }
  };

  const syncFromSnapshot = (snap: TelemetrySnapshot, dt: number, timeS: number, cameraPos: THREE.Vector3) => {
    if (auroraMat) auroraMat.uniforms.uTime.value = timeS;

    // Sync fractured barrier chunks
    if (snap.barrierActive) {
      const arr = snap.chunkTransforms;
      for (let k = 0; k < chunkMeshes.length; k++) {
        const o = k * 7;
        chunkMeshes[k].position.set(arr[o], arr[o + 1], arr[o + 2]);
        chunkMeshes[k].quaternion.set(arr[o + 3], arr[o + 4], arr[o + 5], arr[o + 6]);
      }
      if (!barrierBurstDone) {
        barrierBurstDone = true;
        for (let i = 0; i < 75; i++) {
          const isSpark = i % 3 === 0;
          spawnParticle(
            snap.chassisPos[0] + 1.8,
            1.2 + Math.random() * 1.8,
            snap.chassisPos[2] + (Math.random() - 0.5) * 4.2,
            (Math.random() - 0.15) * 34,
            2 + Math.random() * 12,
            (Math.random() - 0.5) * 22,
            isSpark ? 0.68 : 1.8,
            isSpark ? 1.0 : 0.78,
            isSpark ? 0.52 : 0.76,
            isSpark ? 0.12 : 0.72,
          );
        }
      }
    }

    const [px, py, pz] = snap.chassisPos;
    const speedMs = snap.speedKmh / 3.6;

    // Stamp dual black rubber skidmarks on asphalt & emit thick tire lockup smoke!
    if (snap.skidActive && speedMs > 6 && snap.impactTime === null) {
      if (Math.abs(px - lastSkidX) >= 0.95) {
        lastSkidX = px;
        for (const side of [-1, 1]) {
          m4.compose(
            new THREE.Vector3(px - 1.1, 0.019, pz + side * 0.82),
            qId,
            new THREE.Vector3(1, 1, snap.wheelsLocked[0] ? 1.25 : 0.75),
          );
          skidInst.setMatrixAt(skidCursor, m4);
          skidCursor = (skidCursor + 1) % MAX_SKIDS;
        }
        skidInst.instanceMatrix.needsUpdate = true;
      }

      // Billowing white/grey tire smoke (extra dense during full wheel lockup!)
      const smokeDensity = snap.wheelsLocked[0] ? 2 : 1;
      for (let c = 0; c < smokeDensity; c++) {
        for (const side of [-1, 1]) {
          spawnParticle(
            px - 1.35 + (Math.random() - 0.5) * 0.5,
            0.22,
            pz + side * 0.86,
            speedMs * 0.22,
            0.85 + Math.random() * 1.6,
            side * 0.6 + (Math.random() - 0.5) * 2.2,
            snap.wheelsLocked[0] ? 1.05 : 0.65,
            0.9,
            0.92,
            0.95,
          );
        }
      }
    }

    if (speedMs > 18 && biome.wetness > 0.45 && snap.impactTime === null) {
      for (const side of [-1, 1]) {
        spawnParticle(
          px - 2.1,
          0.32,
          pz + side * 0.88,
          speedMs * 0.35,
          1.3 + Math.random() * 2.1,
          side * 1.2 + (Math.random() - 0.5),
          0.52,
          0.74,
          0.82,
          0.9,
        );
      }
    }

    if (snap.blownWheel >= 0 && speedMs > 8) {
      const side = snap.blownWheel % 2 === 0 ? -1 : 1;
      for (let k = 0; k < 2; k++) {
        spawnParticle(
          px + 1.1,
          0.18,
          pz + side * 0.88,
          speedMs * 0.38,
          1.6 + Math.random() * 3.8,
          (Math.random() - 0.5) * 4.5,
          0.42,
          1.0,
          0.58,
          0.12,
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
      p.vy -= 4.8 * dt;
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

    // Step ambient falling rain/snow around camera
    if (weatherPoints) {
      const fallSpeed = biome.weather === 'snow' ? 6.5 : 28.0;
      const posAttr = weatherPoints.geometry.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < weatherCount; i++) {
        let wy = posAttr.getY(i) - fallSpeed * dt;
        let wx = posAttr.getX(i) - speedMs * 0.45 * dt;
        if (wy < 0) wy += 26;
        if (wx < cameraPos.x - 35) wx += 90;
        if (wx > cameraPos.x + 55) wx -= 90;
        let wz = posAttr.getZ(i);
        if (wz < cameraPos.z - 35) wz += 70;
        if (wz > cameraPos.z + 35) wz -= 70;
        posAttr.setXYZ(i, wx, wy, wz);
      }
      posAttr.needsUpdate = true;
    }

    // Track sun shadow frustum tightly around vehicle for razor-sharp car shadows
    sun.position.set(px + sunDir.x * 65, Math.max(20, py + sunDir.y * 65), pz + sunDir.z * 65);
    sun.target.position.set(px + 8, py, pz);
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
