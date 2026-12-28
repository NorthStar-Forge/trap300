import * as THREE from 'three';
import './style.css';
import { BARRIER_X, DT, RADAR_X, RECORD_EVERY, ROAD_WIDTH, TRAP_ENERGY } from './sim/constants.ts';
import { randomSeed } from './sim/rng.ts';
import { initPhysics, simulate, type Frame, type RunResult } from './sim/simulate.ts';
import { VEHICLES, vehicleById, type VehicleSpec } from './sim/vehicles.ts';
import { buildVehicleMesh, type VehicleMesh } from './render/vehicleMesh.ts';
import { buildWorld } from './render/world.ts';

// ---------- Three.js setup ----------
const canvas = document.querySelector<HTMLCanvasElement>('#scene')!;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(55, 1, 0.1, 3000);
const world = buildWorld(scene);

const sun = new THREE.DirectionalLight(0xfff1dc, 1.6);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -40, right: 40, top: 40, bottom: -40, near: 1, far: 200 });
scene.add(sun, sun.target);

function resize() {
  renderer.setSize(innerWidth, innerHeight, false);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize);
resize();

// ---------- UI ----------
const $ = <T extends HTMLElement>(s: string) => document.querySelector<T>(s)!;
const garage = $('#garage');
const hud = $('#hud');
const verdictEl = $('#verdict');
const loading = $('#loading');

function renderGarage() {
  const list = $('#vehicles');
  list.innerHTML = '';
  for (const v of VEHICLES) {
    const b = document.createElement('button');
    b.className = 'vehicle';
    b.innerHTML = `<strong>${v.name}</strong><span>${v.blurb}</span>
      <em>${v.mass.toLocaleString()} kg · ${v.powerKW} kW · ${v.drive}</em>`;
    b.onclick = () => launch(v, randomSeed());
    list.appendChild(b);
  }
}

// ---------- Playback ----------
let run: RunResult | null = null;
let spec: VehicleSpec | null = null;
let vm: VehicleMesh | null = null;
let simT = 0;
let slowStart = Infinity;
let radarShown = false;
const tmpQ = new THREE.Quaternion();
const tmpQ2 = new THREE.Quaternion();
const camPos = new THREE.Vector3();
const camLook = new THREE.Vector3();

function resetBarrier(r: RunResult) {
  world.chunkMeshes.forEach((m, k) => {
    const o = k * 7;
    m.position.set(r.chunkStart[o], r.chunkStart[o + 1], r.chunkStart[o + 2]);
    m.quaternion.set(0, 0, 0, 1);
  });
}

async function launch(v: VehicleSpec, seed: number) {
  garage.hidden = true;
  verdictEl.hidden = true;
  loading.hidden = false;
  history.replaceState(null, '', `?v=${v.id}&s=${seed}`);
  await new Promise((r) => setTimeout(r, 30)); // let the loading text paint
  run = await simulate(v, seed);
  spec = v;
  loading.hidden = true;

  if (vm) scene.remove(vm.root);
  vm = buildVehicleMesh(v);
  scene.add(vm.root);
  resetBarrier(run);
  world.setRadarText('300', '#ffb000');
  world.radarLight.intensity = 0;
  radarShown = false;
  simT = 0;
  const firstEvent = Math.min(run.radarTime ?? Infinity, (run.impactTime ?? Infinity) - 0.6);
  slowStart = firstEvent - 0.25;
  const c = run.conditions;
  $('#conditions').textContent = `${c.tempC}°C · ${c.surface} road · ${c.windMs >= 0 ? 'tailwind' : 'headwind'} ${Math.abs(c.windMs).toFixed(1)} m/s`;
  $('#hud-vehicle').textContent = v.name;
  hud.hidden = false;
}

function frameIndex(t: number) {
  return t / (RECORD_EVERY * DT) - 1;
}

function sample(r: RunResult, t: number): { a: Frame; b: Frame; f: number } {
  const fi = Math.max(0, Math.min(r.frames.length - 1.001, frameIndex(t)));
  const i = Math.floor(fi);
  return { a: r.frames[i], b: r.frames[Math.min(i + 1, r.frames.length - 1)], f: fi - i };
}

function playbackRate(r: RunResult, t: number) {
  if (r.impactTime === null) return 3;
  if (t >= slowStart && t < r.impactTime + 1.2) return 0.12;
  const remain = slowStart - t;
  if (remain > 6) return Math.min(7, 1 + (remain - 6) / 3);
  return 1;
}

function updatePlayback(realDt: number) {
  if (!run || !vm || !spec) return;
  simT = Math.min(run.endTime, simT + realDt * playbackRate(run, simT));
  const { a, b, f } = sample(run, simT);

  vm.root.position.set(
    THREE.MathUtils.lerp(a.p[0], b.p[0], f),
    THREE.MathUtils.lerp(a.p[1], b.p[1], f),
    THREE.MathUtils.lerp(a.p[2], b.p[2], f),
  );
  tmpQ.set(...a.q);
  tmpQ2.set(...b.q);
  vm.root.quaternion.copy(tmpQ.slerp(tmpQ2, f));
  vm.wheels.forEach((w, i) => {
    const susp = THREE.MathUtils.lerp(a.wheelSusp[i], b.wheelSusp[i], f);
    w.position.set(vm!.wheelBase[i].x, vm!.wheelBase[i].y - susp, vm!.wheelBase[i].z);
    w.rotation.z = -THREE.MathUtils.lerp(a.wheelRot[i], b.wheelRot[i], f);
  });

  if (a.chunks && b.chunks) {
    world.chunkMeshes.forEach((m, k) => {
      const o = k * 7;
      m.position.set(
        THREE.MathUtils.lerp(a.chunks![o], b.chunks![o], f),
        THREE.MathUtils.lerp(a.chunks![o + 1], b.chunks![o + 1], f),
        THREE.MathUtils.lerp(a.chunks![o + 2], b.chunks![o + 2], f),
      );
      tmpQ.set(a.chunks![o + 3], a.chunks![o + 4], a.chunks![o + 5], a.chunks![o + 6]);
      tmpQ2.set(b.chunks![o + 3], b.chunks![o + 4], b.chunks![o + 5], b.chunks![o + 6]);
      m.quaternion.copy(tmpQ.slerp(tmpQ2, f));
    });
  }

  // Radar flash
  if (!radarShown && run.radarTime !== null && simT >= run.radarTime) {
    radarShown = true;
    const kmh = run.radarKmh!;
    world.setRadarText(kmh.toFixed(0), kmh >= 300 ? '#ff3b30' : '#ffb000');
  }
  world.radarLight.intensity = radarShown && run.radarTime !== null && simT - run.radarTime < 0.25 ? 400 : 0;

  // HUD
  const speed = THREE.MathUtils.lerp(a.speedKmh, b.speedKmh, f);
  $('#speed').textContent = speed.toFixed(0);
  const dist = Math.max(0, BARRIER_X - (vm.root.position.x + spec.length / 2));
  $('#dist').textContent = dist > 0.5 ? `${dist.toFixed(0)} m to the trap` : 'IMPACT';
  $('#rate').textContent = playbackRate(run, simT) < 0.5 ? 'SLOW-MO' : playbackRate(run, simT) > 1.5 ? `${playbackRate(run, simT).toFixed(0)}× FAST-FORWARD` : '';

  updateCamera(realDt);

  if (simT >= run.endTime) showVerdict(run);
}

function updateCamera(realDt: number) {
  if (!run || !vm || !spec) return;
  const p = vm.root.position;
  const size = Math.max(spec.length, 5);
  let targetPos: THREE.Vector3;
  let targetLook: THREE.Vector3;
  const impactT = run.impactTime ?? Infinity;
  if (simT < slowStart - 2.2) {
    targetPos = new THREE.Vector3(p.x - size * 1.4 - 4, p.y + spec.height + 2.2, p.z + 1.5);
    targetLook = new THREE.Vector3(p.x + 12, p.y + 0.5, p.z);
    camPos.copy(targetPos); // locked chase cam (no lag at 400 km/h)
  } else if (simT < impactT + 1.5) {
    targetPos = new THREE.Vector3(BARRIER_X - 22, 2.2, ROAD_WIDTH / 2 + 8);
    targetLook = new THREE.Vector3(Math.min(p.x, BARRIER_X + 5), p.y, p.z);
    camPos.copy(targetPos);
  } else {
    targetPos = new THREE.Vector3(p.x - 18, p.y + 9, p.z + 20);
    targetLook = p.clone();
    camPos.lerp(targetPos, 1 - Math.exp(-realDt * 1.5));
  }
  camLook.copy(targetLook);
  camera.position.copy(camPos);
  camera.lookAt(camLook);
  sun.position.set(p.x - 30, 60, p.z - 40);
  sun.target.position.copy(p);
}

const VERDICT_COPY: Record<string, string> = {
  'BROKE IT': 'Clocked 300+ and smashed straight through.',
  'BRUTE FORCE': 'Never hit 300 — didn\u2019t need to. Mass wins.',
  'CLOCKED, BOUNCED': 'Fast enough for the radar. Not heavy enough for the wall.',
  DENIED: 'Too slow, too light. The Trap holds.',
  DNF: 'Never made it to the trap.',
};

function showVerdict(r: RunResult) {
  if (!verdictEl.hidden) return;
  $('#v-title').textContent = r.verdict;
  $('#v-title').dataset.v = r.verdict;
  $('#v-copy').textContent = VERDICT_COPY[r.verdict];
  $('#v-radar').textContent = r.radarKmh ? `${r.radarKmh.toFixed(1)} km/h` : '—';
  $('#v-energy').textContent = r.impactEnergyJ ? `${(r.impactEnergyJ / 1e6).toFixed(2)} MJ` : '—';
  $('#v-rating').textContent = `${(TRAP_ENERGY / 1e6).toFixed(2)} MJ`;
  $('#v-vehicle').textContent = `${spec!.name} · seed ${r.seed}`;
  verdictEl.hidden = false;
}

$('#btn-again').onclick = () => spec && launch(spec, randomSeed());
$('#btn-replay').onclick = () => spec && run && launch(spec, run.seed);
$('#btn-garage').onclick = () => {
  verdictEl.hidden = true;
  hud.hidden = true;
  garage.hidden = false;
  history.replaceState(null, '', location.pathname);
};
$('#btn-share').onclick = async () => {
  await navigator.clipboard.writeText(location.href);
  $('#btn-share').textContent = 'Link copied';
  setTimeout(() => ($('#btn-share').textContent = 'Copy replay link'), 1500);
};

// Idle camera for the garage: slow pan down the highway toward the trap
let idleT = 0;
function idleCamera(dt: number) {
  idleT += dt;
  const x = RADAR_X - 140 + Math.sin(idleT * 0.08) * 40;
  camera.position.set(x, 6, ROAD_WIDTH / 2 + 10);
  camera.lookAt(BARRIER_X, 2, 0);
  sun.position.set(BARRIER_X - 30, 60, -40);
  sun.target.position.set(BARRIER_X, 0, 0);
}

// ---------- Main loop ----------
let last = performance.now();
function loop(now: number) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  if (run && garage.hidden) updatePlayback(dt);
  else idleCamera(dt);
  renderer.render(scene, camera);
  requestAnimationFrame(loop);
}

(async () => {
  await initPhysics();
  renderGarage();
  requestAnimationFrame(loop);
  const params = new URLSearchParams(location.search);
  const v = vehicleById(params.get('v') ?? '');
  const s = Number(params.get('s'));
  if (v && Number.isFinite(s) && params.get('s')) launch(v, s >>> 0);
  // expose for automated checks
  (window as unknown as { trap300: object }).trap300 = { simulate, VEHICLES, getRun: () => run };
})();
