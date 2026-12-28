import * as THREE from 'three';
import { BARRIER, BARRIER_X, RADAR_X, ROAD_LENGTH, ROAD_WIDTH } from '../sim/constants.ts';
import { makeRng, range } from '../sim/rng.ts';

function laneTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 512;
  const g = c.getContext('2d')!;
  g.fillStyle = '#3a3d40';
  g.fillRect(0, 0, 256, 512);
  // asphalt speckle
  const rng = makeRng(7);
  for (let i = 0; i < 3000; i++) {
    const s = 40 + rng() * 40;
    g.fillStyle = `rgb(${s},${s + 2},${s + 4})`;
    g.fillRect(rng() * 256, rng() * 512, 2, 2);
  }
  // edge lines (solid white) + centre dashes (yellow → divided-highway style white dashes)
  g.fillStyle = '#e8e8e0';
  g.fillRect(10, 0, 6, 512);
  g.fillRect(240, 0, 6, 512);
  g.fillRect(125, 0, 6, 256);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export function textPanel(lines: string[], w = 512, h = 256, bg = '#0b3d1f', fg = '#ffffff'): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d')!;
  g.fillStyle = bg;
  g.fillRect(0, 0, w, h);
  g.fillStyle = fg;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  const lh = h / (lines.length + 0.5);
  lines.forEach((l, i) => {
    g.font = `bold ${Math.floor(lh * 0.7)}px system-ui, sans-serif`;
    g.fillText(l, w / 2, lh * (i + 0.75));
  });
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export interface WorldHandles {
  radarDisplay: THREE.Mesh;
  setRadarText: (text: string, color?: string) => void;
  radarLight: THREE.PointLight;
  chunkMeshes: THREE.Mesh[];
}

export function buildWorld(scene: THREE.Scene): WorldHandles {
  scene.background = new THREE.Color(0xb9c7cf);
  scene.fog = new THREE.Fog(0xb9c7cf, 150, 900);

  const hemi = new THREE.HemisphereLight(0xdfe8ef, 0x3b4a3a, 1.1);
  scene.add(hemi);

  // Ground (snowy boreal floor)
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(ROAD_LENGTH + 2000, 2000),
    new THREE.MeshLambertMaterial({ color: 0xdde3e6 }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.set(ROAD_LENGTH / 2, -0.02, 0);
  ground.receiveShadow = true;
  scene.add(ground);

  // Road
  const tex = laneTexture();
  tex.repeat.set(1, ROAD_LENGTH / 12);
  const road = new THREE.Mesh(new THREE.PlaneGeometry(ROAD_WIDTH, ROAD_LENGTH + 200), new THREE.MeshLambertMaterial({ map: tex }));
  road.rotation.x = -Math.PI / 2;
  road.rotation.z = -Math.PI / 2;
  road.position.set(ROAD_LENGTH / 2 - 100, 0.0, 0);
  road.receiveShadow = true;
  scene.add(road);

  // Gravel shoulders
  for (const side of [-1, 1]) {
    const sh = new THREE.Mesh(new THREE.PlaneGeometry(ROAD_LENGTH + 200, 3), new THREE.MeshLambertMaterial({ color: 0x8c8a82 }));
    sh.rotation.x = -Math.PI / 2;
    sh.position.set(ROAD_LENGTH / 2 - 100, -0.01, side * (ROAD_WIDTH / 2 + 1.5));
    sh.receiveShadow = true;
    scene.add(sh);
  }

  // Boreal forest: instanced spruce (cone stacks) + trunks
  const rng = makeRng(2026);
  const N = 5000;
  const crown = new THREE.InstancedMesh(new THREE.ConeGeometry(1, 1, 7), new THREE.MeshLambertMaterial({ color: 0x24402f }), N);
  const trunk = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.15, 0.2, 1, 5), new THREE.MeshLambertMaterial({ color: 0x4a3a2a }), N);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  for (let i = 0; i < N; i++) {
    const x = range(rng, -300, ROAD_LENGTH + 300);
    const side = rng() < 0.5 ? -1 : 1;
    const z = side * (ROAD_WIDTH / 2 + 9 + Math.pow(rng(), 1.6) * 220);
    if (Math.abs(x - BARRIER_X) < 60 && Math.abs(z) < 40) continue; // clearing at the trap
    const h = range(rng, 7, 18);
    const r = h * range(rng, 0.18, 0.26);
    m.compose(new THREE.Vector3(x, h * 0.25 + h * 0.375, z), q, new THREE.Vector3(r, h * 0.75, r));
    crown.setMatrixAt(i, m);
    m.compose(new THREE.Vector3(x, h * 0.15, z), q, new THREE.Vector3(1, h * 0.3, 1));
    trunk.setMatrixAt(i, m);
  }
  crown.castShadow = true;
  scene.add(crown, trunk);

  // Kilometre posts every 100 m
  const postGeo = new THREE.BoxGeometry(0.12, 1.1, 0.12);
  const postMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
  for (let x = 0; x < BARRIER_X; x += 100) {
    for (const side of [-1, 1]) {
      const p = new THREE.Mesh(postGeo, postMat);
      p.position.set(x, 0.55, side * (ROAD_WIDTH / 2 + 2.2));
      scene.add(p);
    }
  }

  // Highway 1 / MAXIMUM 100 signs near the start
  const sign = (tex: THREE.Texture, x: number, w: number, h: number) => {
    const g = new THREE.Group();
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 2.6), new THREE.MeshLambertMaterial({ color: 0x777777 }));
    pole.position.y = 1.3;
    const plate = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: tex }));
    plate.position.y = 2.6 + h / 2 - 0.2;
    plate.rotation.y = -Math.PI / 2;
    g.add(pole, plate);
    g.position.set(x, 0, -(ROAD_WIDTH / 2 + 2.5));
    scene.add(g);
  };
  sign(textPanel(['1', 'TRANS-CANADA'], 256, 256, '#1f6b3a'), 60, 1.2, 1.2);
  sign(textPanel(['MAXIMUM', '100'], 256, 320, '#ffffff', '#111111'), 120, 1.0, 1.25);
  sign(textPanel(['PHOTO RADAR', 'IN USE'], 384, 256, '#ffffff', '#111111'), RADAR_X - 400, 1.5, 1.0);

  // Radar gantry
  const gantryMat = new THREE.MeshLambertMaterial({ color: 0x9aa3aa });
  for (const side of [-1, 1]) {
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.4, 7, 0.4), gantryMat);
    post.position.set(RADAR_X, 3.5, side * (ROAD_WIDTH / 2 + 1));
    post.castShadow = true;
    scene.add(post);
  }
  const beam = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.6, ROAD_WIDTH + 2.4), gantryMat);
  beam.position.set(RADAR_X, 7, 0);
  scene.add(beam);
  const radarBox = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.5, 0.8), new THREE.MeshLambertMaterial({ color: 0x222222 }));
  radarBox.position.set(RADAR_X - 0.3, 6.4, -ROAD_WIDTH / 4);
  scene.add(radarBox);

  let radarTex = textPanel(['THE TRAP', '300'], 512, 256, '#111111', '#ffb000');
  const radarDisplay = new THREE.Mesh(new THREE.PlaneGeometry(4, 2), new THREE.MeshBasicMaterial({ map: radarTex }));
  radarDisplay.position.set(RADAR_X - 0.35, 7.9, 0);
  radarDisplay.rotation.y = -Math.PI / 2;
  scene.add(radarDisplay);
  const setRadarText = (text: string, color = '#ffb000') => {
    radarTex.dispose();
    radarTex = textPanel(['KM/H', text], 512, 256, '#111111', color);
    (radarDisplay.material as THREE.MeshBasicMaterial).map = radarTex;
  };

  const radarLight = new THREE.PointLight(0xff2a2a, 0, 60);
  radarLight.position.set(RADAR_X - 1, 6, 0);
  scene.add(radarLight);

  // Barrier chunks (driven by physics frames)
  const cw = BARRIER.width / BARRIER.cols;
  const ch = BARRIER.height / BARRIER.rows;
  const chunkGeo = new THREE.BoxGeometry(BARRIER.thickness, ch * 0.98, cw * 0.98);
  const chunkMeshes: THREE.Mesh[] = [];
  for (let r = 0; r < BARRIER.rows; r++) {
    for (let c = 0; c < BARRIER.cols; c++) {
      const stripe = (r + c) % 2 === 0;
      const mesh = new THREE.Mesh(chunkGeo, new THREE.MeshLambertMaterial({ color: stripe ? 0xe8b400 : 0x1a1a1a }));
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      scene.add(mesh);
      chunkMeshes.push(mesh);
    }
  }

  return { radarDisplay, setRadarText, radarLight, chunkMeshes };
}
