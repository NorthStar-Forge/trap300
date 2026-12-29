// TRAP 300 v3 — Main F1/GT7 Broadcast Game Orchestrator
// Core Gameplay Loop:
// 1. Inspect real 3D .glb vehicles in interactive 360° highway showroom, check real curb weight,
//    dimensions, brake rotors, and calibrate Tire Pressure (PSI) vs Optimal Road PSI.
// 2. Click START (or press ENTER) -> Car rockets automatically through the gears to 200/300/400/500/600 km/h
//    in ~4.3 seconds with high-frequency highway speed cues & radial motion blur!
// 3. Modulate [SPACEBAR] inside the glowing green Optimal Grip Threshold window to stop inside the
//    S-Rank Target Box before the barrier without locking the wheels, fading rotors, or blowing a tire!

import * as THREE from 'three';
import './style.css';
import {
  BARRIER, BIOME_LIST, BIOMES, DT, ROAD_WIDTH, TRAP_TIERS,
  type BiomeId, type GameMode, type Surface, type TrapTierId,
} from './sim/constants.ts';
import { LiveInputController } from './sim/inputShaper.ts';
import {
  initPhysics, JoltSimulation,
  type InputLogEntry, type JoltAPI, type TelemetrySnapshot,
} from './sim/joltSim.ts';
import { clamp } from './sim/math.ts';
import { randomSeed } from './sim/rng.ts';
import {
  defaultTuningFor, diagnoseTirePressure, resolveVehicleSpec, VEHICLES, vehicleById,
  type BrakeKitId, type TireCompoundId, type TuningConfig, type VehicleCategory, type VehicleSpec,
} from './sim/vehicles.ts';
import { BroadcastRenderPipeline, detectDefaultQuality, type QualityTier } from './render/postfx.ts';
import { buildVehicleVisual, type VehicleVisual } from './render/vehicleMesh.ts';
import { buildCanadianWorld, type WorldController } from './render/world.ts';
import { SoundEngine } from './audio/soundEngine.ts';
import { AccessClient, formatRemainingTime } from './auth/accessClient.ts';

type AppScreen = 'garage' | 'driving' | 'verdict';
type CameraMode = 'chase' | 'hood' | 'bumper' | 'broadcast';

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;

// ---------- Core Engine Instances ----------
const canvas = $<HTMLCanvasElement>('#scene');
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(42, 1, 0.15, 3800);
let qualityTier: QualityTier = detectDefaultQuality();
const pipeline = new BroadcastRenderPipeline(canvas, scene, camera, qualityTier);
const input = new LiveInputController();
const audio = new SoundEngine();

let JoltRef: JoltAPI | null = null;
let world: WorldController | null = null;
let sim: JoltSimulation | null = null;
let vehicleVis: VehicleVisual | null = null;
let showroomVis: VehicleVisual | null = null;

// ---------- Selected Config State ----------
let screen: AppScreen = 'garage';
let selectedCategory: VehicleCategory = 'all';
let selectedVehicle: VehicleSpec = VEHICLES[0]; // 2015 Ferrari 458 Italia hero car!
let tuning: TuningConfig = defaultTuningFor(selectedVehicle);
let selectedBiome: BiomeId = 'shield';
let selectedTier: TrapTierId = 300;
let selectedMode: GameMode = 'braking'; // Default straight to START -> 300 km/h -> SPACEBAR Brake Test!
let forcedSurface: Surface | undefined;
let currentSeed = randomSeed();
let lastInputLog: InputLogEntry[] = [];
let isReplayRun = false;

// ---------- Interactive 360° Showroom Camera Orbit State ----------
let orbitYaw = 0.58; // Dramatic 3/4 front-side automotive hero angle
let orbitPitch = 0.15;
let orbitZoom = 1.0;
let isDraggingOrbit = false;
let lastPointerX = 0;
let lastPointerY = 0;
let idleOrbitTimer = 0;

// ---------- Driving Camera & Loop Timing ----------
const CAM_ORDER: CameraMode[] = ['chase', 'hood', 'bumper', 'broadcast'];
let camMode: CameraMode = 'chase';
let manualSlowMo = false;
let autoSlowTimer = 0;
let radarFlashed = false;
let impactAudioPlayed = false;
let damageFlash = 0;
let accumulator = 0;
let latestSnap: TelemetrySnapshot | null = null;
const camPos = new THREE.Vector3();
const camLook = new THREE.Vector3();
let fpsLowStreak = 0;

// ---------- Access, Master & Metering ----------
const access = new AccessClient((s) => {
  const pill = $('#btn-access-pill');
  if (s.devBypass && !s.previewFreeMode) {
    pill.textContent = 'DEV UNLOCKED';
    pill.className = 'util-btn ok';
  } else if (s.role === 'master' && !s.previewFreeMode) {
    pill.textContent = 'MASTER · UNLIMITED';
    pill.className = 'util-btn ok';
  } else if (!s.paywallEnabled && !s.previewFreeMode) {
    pill.textContent = 'OPEN DEV BUILD';
    pill.className = 'util-btn ok';
  } else if (s.role === 'pro' && !s.previewFreeMode) {
    pill.textContent = 'PRO · UNLIMITED';
    pill.className = 'util-btn ok';
  } else {
    pill.textContent = `${formatRemainingTime(s.remainingSec)} FREE`;
    pill.className = s.remainingSec <= 120 ? 'util-btn accent' : 'util-btn';
  }
  syncMasterModalView();
});

// ---------- WebGL Context Loss Recovery ----------
canvas.addEventListener('webglcontextlost', (e) => {
  e.preventDefault();
  pipeline.contextLost = true;
  access.stopHeartbeat();
  audio.silence();
  $('#context-lost').hidden = false;
});
canvas.addEventListener('webglcontextrestored', () => {
  pipeline.contextLost = false;
  $('#context-lost').hidden = true;
  const next: QualityTier = qualityTier === 'ultra' ? 'high' : qualityTier === 'high' ? 'medium' : 'low';
  applyQuality(next);
  rebuildShowroomWorld();
});

function applyQuality(tier: QualityTier) {
  qualityTier = tier;
  pipeline.setQuality(tier, camera, world?.sun);
  $('#btn-quality').textContent = `GFX: ${tier.toUpperCase()}`;
}

// ---------- Showroom World & Real 3D GLB Vehicle Preview ----------
const SHOWROOM_X = 14;
const SHOWROOM_Z = ROAD_WIDTH * 0.14;

function clearShowroomVehicle() {
  if (showroomVis) {
    scene.remove(showroomVis.root);
    showroomVis.dispose();
    showroomVis = null;
  }
}

function clearActiveRun() {
  if (sim) {
    sim.dispose();
    sim = null;
  }
  if (vehicleVis) {
    scene.remove(vehicleVis.root);
    vehicleVis.dispose();
    vehicleVis = null;
  }
  latestSnap = null;
}

function rebuildShowroomWorld() {
  if (world) {
    world.dispose();
    world = null;
  }
  world = buildCanadianWorld(
    scene,
    pipeline.renderer,
    selectedBiome,
    selectedTier,
    selectedMode,
    pipeline.preset.treeMultiplier,
    pipeline.preset.shadowsEnabled,
    pipeline.preset.shadowSize,
  );

  // Place fracture barrier cleanly at rest
  const tier = TRAP_TIERS[selectedTier];
  const cw = BARRIER.width / BARRIER.cols;
  const ch = BARRIER.height / BARRIER.rows;
  const start = new Float32Array(BARRIER.cols * BARRIER.rows * 7);
  let k = 0;
  for (let r = 0; r < BARRIER.rows; r++) {
    for (let c = 0; c < BARRIER.cols; c++) {
      start.set(
        [tier.barrierX + BARRIER.thickness / 2, ch / 2 + r * ch, -BARRIER.width / 2 + cw / 2 + c * cw, 0, 0, 0, 1],
        k * 7,
      );
      k++;
    }
  }
  world.resetBarrier(start);
  rebuildShowroomVehicle();
}

function rebuildShowroomVehicle() {
  clearShowroomVehicle();
  const eff = resolveVehicleSpec(selectedVehicle, tuning, selectedBiome, selectedTier, forcedSurface);
  showroomVis = buildVehicleVisual(eff);
  showroomVis.setShowroomPose(SHOWROOM_X, SHOWROOM_Z, performance.now() * 0.001);
  scene.add(showroomVis.root);
  updateEngineeringDossierUI();
}

// ---------- Showroom UI Rendering ----------
function renderVehicleCarousel() {
  const list = $('#vehicle-list');
  list.innerHTML = '';
  const items = selectedCategory === 'all' ? VEHICLES : VEHICLES.filter((v) => v.category === selectedCategory);

  for (const v of items) {
    const btn = document.createElement('button');
    btn.className = `car-card${v.id === selectedVehicle.id ? ' selected' : ''}`;
    btn.style.setProperty('--swatch', `#${v.color.toString(16).padStart(6, '0')}`);
    btn.innerHTML = `
      <div>
        <div class="cc-make">${v.year} ${v.make}</div>
        <div class="cc-name">${v.name}</div>
      </div>
      <div class="cc-specs">
        <span>${v.mass.toLocaleString()} kg</span>
        <span>${v.horsepower} hp</span>
        <span>${v.factoryPsi} PSI</span>
      </div>`;
    btn.onclick = () => {
      selectedVehicle = v;
      // Snap default tuning to optimal PSI for immediate crisp baseline, while letting player adjust freely!
      const baseTune = defaultTuningFor(v);
      tuning = baseTune;
      syncSetupControlsToVehicle();
      renderVehicleCarousel();
      rebuildShowroomVehicle();
    };
    list.appendChild(btn);
  }
}

function renderCorridorList() {
  const wrap = $('#biome-select');
  wrap.innerHTML = '';
  for (const b of BIOME_LIST) {
    const btn = document.createElement('button');
    btn.className = `corr-card${b.id === selectedBiome ? ' active' : ''}`;
    btn.innerHTML = `
      <div class="corr-top">
        <span>${b.name}</span>
        <span>${b.tempC > 0 ? `+${b.tempC}` : b.tempC}°C</span>
      </div>
      <div class="corr-meta">
        <span>${b.highway}</span>
        <span>${b.defaultSurface.toUpperCase()} · μ ${b.surfaceMu.toFixed(2)}</span>
      </div>`;
    btn.onclick = () => {
      selectedBiome = b.id;
      renderCorridorList();
      rebuildShowroomWorld();
    };
    wrap.appendChild(btn);
  }
}

function syncSetupControlsToVehicle() {
  const psiInput = $<HTMLInputElement>('#tune-psi');
  psiInput.min = String(selectedVehicle.minPsi);
  psiInput.max = String(selectedVehicle.maxPsi);
  psiInput.value = String(tuning.tirePsi);

  const balInput = $<HTMLInputElement>('#tune-ballast');
  balInput.max = String(selectedVehicle.maxBallastKg);
  balInput.step = selectedVehicle.maxBallastKg > 2000 ? '500' : '25';
  balInput.value = String(tuning.ballastKg);

  document.querySelectorAll<HTMLButtonElement>('#abs-pills .cpill').forEach((b) => {
    b.classList.toggle('active', (b.dataset.abs === 'on') === tuning.absOn);
  });
  document.querySelectorAll<HTMLButtonElement>('#tire-pills .cpill').forEach((b) => {
    b.classList.toggle('active', b.dataset.tire === tuning.tireCompound);
  });
  document.querySelectorAll<HTMLButtonElement>('#brake-pills .cpill').forEach((b) => {
    b.classList.toggle('active', b.dataset.brake === tuning.brakeKit);
  });
}

function updateEngineeringDossierUI() {
  const eff = resolveVehicleSpec(selectedVehicle, tuning, selectedBiome, selectedTier, forcedSurface);
  const tier = TRAP_TIERS[selectedTier];
  const diag = eff.psiDiag;

  $('#spot-make-year').textContent = `${eff.year} ${eff.make.toUpperCase()} · ${eff.originNote.toUpperCase()}`;
  $('#spot-name').textContent = eff.name.toUpperCase();
  $('#spot-blurb').textContent = eff.blurb;

  $('#spec-weight').textContent =
    tuning.ballastKg > 0
      ? `${eff.effectiveMass.toLocaleString()} kg (+${tuning.ballastKg.toLocaleString()})`
      : `${eff.mass.toLocaleString()} kg`;
  $('#spec-balance').textContent = `${eff.frontWeightPct}% F / ${100 - eff.frontWeightPct}% R Balance`;
  $('#spec-dims').textContent = `${eff.lengthMm} × ${eff.widthMm} × ${eff.heightMm}`;
  $('#spec-wb-cg').textContent = `WB ${eff.wheelbaseMm} · CG ${eff.cgHeightMm} mm`;
  $('#spec-power').textContent = `${eff.horsepower.toLocaleString()} hp · ${eff.drive}`;
  $('#spec-aero').textContent = `${eff.cd.toFixed(2)} Cd · ${eff.liftCoeff < 0 ? 'Downforce' : 'Aero Lift'}`;
  $('#spec-rotors').textContent = eff.rotorSpec;
  $('#spec-fade').textContent = `Fade Limit ${eff.brakeFadeTempC.toLocaleString()}°C`;
  $('#spec-tiresize').textContent = eff.tireSizeSpec;

  // Live Tire Pressure (PSI) Diagnostics
  $('#psi-current-val').textContent = `${tuning.tirePsi.toFixed(1)} PSI`;
  const badge = $('#psi-optimal-badge');
  if (diag.statusLabel === 'OPTIMAL') {
    badge.textContent = `OPTIMAL (${diag.optimalPsi} PSI)`;
    badge.className = 'status-tag ok';
  } else if (diag.statusLabel === 'UNDER-INFLATED') {
    badge.textContent =
      diag.blowoutRisk === 'CRITICAL'
        ? `LOW! BLOWOUT RISK (OPT ${diag.optimalPsi})`
        : `UNDER-INFLATED (OPT ${diag.optimalPsi})`;
    badge.className = diag.blowoutRisk === 'CRITICAL' ? 'status-tag bad' : 'status-tag warn';
  } else {
    badge.textContent = `OVER-INFLATED (OPT ${diag.optimalPsi})`;
    badge.className = Math.abs(diag.deltaPsi) > 7 ? 'status-tag bad' : 'status-tag warn';
  }

  $('#psi-patch-val').textContent = `${Math.round(diag.contactPatchEfficiency * 100)}%`;
  $('#psi-lock-val').textContent = `${Math.round(diag.lockupThreshold * 100)}%`;
  $('#psi-hydro-val').textContent = `${diag.hydroplaneSpeedKmh} km/h`;
  $('#tune-ballast-val').textContent = `+${tuning.ballastKg.toLocaleString()} kg`;

  // Stopping Feasibility Bar vs Tier Braking Zone
  $('#pred-speed-lbl').textContent = `${tier.targetKmh} KM/H`;
  $('#pred-stop-val').textContent = `${eff.predictedStopDistM} m`;
  $('#zone-len-val').textContent = `${tier.brakingZoneLen} m ZONE`;
  const ratio = clamp((eff.predictedStopDistM / tier.brakingZoneLen) * 100, 8, 100);
  const fill = $('#pred-bar-fill');
  fill.style.width = `${ratio}%`;
  const vTag = $('#pred-verdict-tag');
  const windowM = tier.brakingZoneLen - eff.predictedStopDistM;
  if (windowM >= 55) {
    fill.style.background = '#10b981';
    vTag.className = 'feas-tag ok';
    vTag.textContent = `FEASIBLE · ${windowM} m REACTION WINDOW`;
  } else if (windowM >= 5) {
    fill.style.background = '#ffb800';
    vTag.className = 'feas-tag warn';
    vTag.textContent = `TIGHT! ${windowM} m WINDOW — BRAKE AT RADAR!`;
  } else {
    fill.style.background = '#ff1e2d';
    vTag.className = 'feas-tag bad';
    vTag.textContent = `EXCEEDS ZONE BY ${Math.abs(windowM)} m — TUNE PSI / TIRES!`;
  }

  // Sync Top Pills & Giant START Button Label
  document.querySelectorAll<HTMLButtonElement>('#tier-select .tier-pill').forEach((b) => {
    b.classList.toggle('active', Number(b.dataset.tier) === selectedTier);
  });
  document.querySelectorAll<HTMLButtonElement>('#mode-select .mode-pill').forEach((b) => {
    b.classList.toggle('active', b.dataset.mode === selectedMode);
  });

  $('#start-btn-title').textContent = `START ${tier.targetKmh} KM/H RUN`;
  $('#start-btn-sub').textContent =
    selectedMode === 'braking'
      ? `AUTO-LAUNCHES TO ${tier.targetKmh} · HOLD / FEATHER [SPACEBAR] TO BRAKE`
      : `AUTO-LAUNCHES TO ${tier.targetKmh} · KINETIC BARRIER BREACH`;
}

// ---------- Launch Run ----------
async function launchRun(seed: number, replayLog?: InputLogEntry[]) {
  if (!JoltRef) JoltRef = await initPhysics();

  if (!replayLog) {
    const perm = await access.startActiveRun(selectedVehicle.id, seed);
    if (!perm.allowed) {
      openUpgradeModal('Your 15 active free minutes for today are complete.');
      return;
    }
  }

  currentSeed = seed;
  isReplayRun = Boolean(replayLog);
  clearShowroomVehicle();
  clearActiveRun();
  if (world) {
    world.dispose();
    world = null;
  }

  sim = new JoltSimulation(
    JoltRef,
    {
      vehicle: selectedVehicle,
      tuning: { ...tuning },
      biomeId: selectedBiome,
      tierId: selectedTier,
      mode: selectedMode,
      seed,
      forcedSurface,
    },
    replayLog,
  );

  world = buildCanadianWorld(
    scene,
    pipeline.renderer,
    selectedBiome,
    selectedTier,
    selectedMode,
    pipeline.preset.treeMultiplier,
    pipeline.preset.shadowsEnabled,
    pipeline.preset.shadowSize,
  );
  world.resetBarrier(sim.chunkStart);

  vehicleVis = buildVehicleVisual(sim.spec);
  scene.add(vehicleVis.root);

  audio.init(sim.spec.powertrain);
  input.attach();
  input.touchBraking = false;

  radarFlashed = false;
  impactAudioPlayed = false;
  manualSlowMo = false;
  autoSlowTimer = 0;
  damageFlash = 0;
  accumulator = 0;

  const snap = sim.snapshot();
  latestSnap = snap;
  vehicleVis.update(snap, 0);

  // Update shareable URL query
  const params = new URLSearchParams();
  params.set('v', selectedVehicle.id);
  params.set('b', selectedBiome);
  params.set('t', String(selectedTier));
  params.set('m', selectedMode);
  params.set('psi', String(tuning.tirePsi));
  params.set('s', String(seed));
  history.replaceState(null, '', `?${params.toString()}`);

  const c = sim.conditions;
  $('#hud-cond-line').textContent = `${c.tempC}°C ${c.surface.toUpperCase()} · ${selectedVehicle.year} ${selectedVehicle.make.toUpperCase()} ${selectedVehicle.name.toUpperCase()}${isReplayRun ? ' [REPLAY]' : ''}`;
  $('#hud-radar-badge').textContent = `TARGET ${sim.tier.targetKmh}`;
  $('#hud-radar-badge').style.color = '#ffb800';
  $('#btn-hud-cam').textContent = `CAM: ${camMode.toUpperCase()} [C]`;

  // Position Optimal Grip Band & Lockup Band on [SPACEBAR] Threshold Gauge!
  const minPct = snap.optimalZoneMin * 100;
  const maxPct = snap.optimalZoneMax * 100;
  $('#opt-zone-band').style.left = `${minPct}%`;
  $('#opt-zone-band').style.width = `${Math.max(6, maxPct - minPct)}%`;
  $('#lock-zone-band').style.left = `${maxPct}%`;
  $('#lock-zone-band').style.width = `${Math.max(4, 100 - maxPct)}%`;

  screen = 'driving';
  $('#topbar').hidden = true;
  $('#garage').hidden = true;
  $('#verdict').hidden = true;
  $('#hud').hidden = false;
}

function returnToGarage() {
  screen = 'garage';
  input.touchBraking = false;
  access.stopHeartbeat();
  audio.silence();
  clearActiveRun();
  $('#hud').hidden = true;
  $('#verdict').hidden = true;
  $('#topbar').hidden = false;
  $('#garage').hidden = false;
  rebuildShowroomWorld();
  renderVehicleCarousel();
  renderCorridorList();
  syncSetupControlsToVehicle();
  updateEngineeringDossierUI();
}

// ---------- In-Run Broadcast HUD Telemetry Sync ----------
function updateHud(snap: TelemetrySnapshot, timeScale: number) {
  if (!sim) return;

  // Top Phase & Countdown Tower
  const phaseTag = $('#hud-phase-tag');
  if (snap.phase === 'LAUNCH') {
    phaseTag.textContent = 'AUTO-LAUNCH · FULL THROTTLE';
    phaseTag.className = 'phase-pill launch';
    $('#hud-dist-big').textContent = `${Math.ceil(snap.distanceToRadarM)} m`;
    $('#hud-dist-lbl').textContent = `TO ${sim.tier.targetKmh} KM/H RADAR GATE`;
  } else if (snap.phase === 'BRAKE_ZONE') {
    phaseTag.textContent =
      selectedMode === 'braking' ? 'BRAKE ZONE · MODULATE [SPACEBAR]!' : 'TERMINAL APPROACH';
    phaseTag.className = 'phase-pill brake';
    $('#hud-dist-big').textContent = `${snap.distanceToWallM.toFixed(1)} m`;
    $('#hud-dist-lbl').textContent =
      snap.distanceToWallM <= sim.tier.targetBoxLen ? 'INSIDE S-RANK STOP BOX!' : 'DISTANCE TO BARRIER';
  } else {
    phaseTag.textContent = snap.impactTime !== null ? 'BARRIER IMPACT' : 'VEHICLE STOPPED';
    phaseTag.className = 'phase-pill launch';
    $('#hud-dist-big').textContent = `${snap.distanceToWallM.toFixed(2)} m`;
    $('#hud-dist-lbl').textContent = 'FINAL MARGIN';
  }

  // [SPACEBAR] Hydraulic Brake & Threshold Lockup Gauge
  const pct = Math.round(snap.brakeDemand * 100);
  $('#brake-pct-val').textContent = `${pct}%`;
  $('#brake-fill-bar').style.width = `${pct}%`;
  $('#brake-needle').style.left = `calc(${pct}% - 2px)`;

  const callout = $('#brake-status-callout');
  const pedalZone = $('#brake-pedal-zone');
  pedalZone.classList.toggle('is-locked', snap.brakeStatus === 'LOCKUP');

  if (snap.phase === 'LAUNCH' && snap.brakeDemand < 0.05) {
    callout.textContent = `LAUNCHING TO ${sim.tier.targetKmh} KM/H — GET READY ON [SPACEBAR]!`;
    callout.className = 'bg-callout';
  } else if (snap.brakeStatus === 'LOCKUP') {
    callout.textContent = 'WHEELS LOCKED! RELEASE [SPACEBAR] TO REGAIN GRIP!';
    callout.className = 'bg-callout lock';
  } else if (snap.brakeStatus === 'OPTIMAL') {
    callout.textContent = `OPTIMAL THRESHOLD GRIP! (${snap.longG.toFixed(2)} G)`;
    callout.className = 'bg-callout opt';
  } else if (snap.brakeStatus === 'AIR_LAG') {
    callout.textContent = 'PNEUMATIC AIR-BRAKE LAG — BUILDING LINE PSI…';
    callout.className = 'bg-callout warn';
  } else if (snap.brakeStatus === 'ABS_ACTIVE') {
    callout.textContent = 'ABS PULSING (86% GRIP — RAW PRO STOPS SHORTER)';
    callout.className = 'bg-callout warn';
  } else if (snap.phase === 'BRAKE_ZONE' && snap.brakeDemand < 0.06) {
    callout.textContent =
      selectedMode === 'braking'
        ? `PRESS & FEATHER [SPACEBAR] NOW! (${snap.distanceToWallM.toFixed(0)} m LEFT)`
        : 'FULL THROTTLE IMPACT RUN';
    callout.className = 'bg-callout warn';
  } else {
    callout.textContent = 'PUSH [SPACEBAR] INTO GREEN OPTIMAL ZONE';
    callout.className = 'bg-callout';
  }

  // 4-Corner Tire Temp, Lockup & Rotor Glow Schematic
  const ids = ['fl', 'fr', 'rl', 'rr'] as const;
  const rotorPct = clamp(((snap.rotorTempC - 40) / 960) * 100, 6, 100);
  const rotorCol =
    snap.rotorTempC > sim.spec.brakeFadeTempC
      ? '#ff1e2d'
      : snap.rotorTempC > 380
        ? '#f97316'
        : '#38bdf8';

  ids.forEach((corner, idx) => {
    const node = $(`#wheel-${corner}`);
    const tC = Math.round(snap.tireTempsC[idx]);
    const locked = snap.wheelsLocked[idx];
    const blown = snap.blownWheel === idx;
    $(`#wt-${corner}`).textContent = blown ? 'BLOWN' : locked ? 'LOCK!' : `${tC}°C`;
    node.classList.toggle('locked', locked || blown);
    node.classList.toggle('optimal', !locked && !blown && snap.brakeStatus === 'OPTIMAL');
    const rFill = $(`#rf-${corner}`);
    rFill.style.width = `${idx < 2 ? rotorPct : rotorPct * 0.78}%`;
    rFill.style.background = rotorCol;
  });

  $('#hud-live-psi').textContent = `${snap.tirePsiLive.toFixed(1)}`;
  $('#hud-live-patch').textContent = `${snap.contactPatchPct}%`;
  $('#hud-live-rotor').textContent = `${Math.round(snap.rotorTempC)}°C`;
  $('#hud-live-fade').textContent = `${Math.round(snap.brakeFadeFactor * 100)}%`;

  // F1 Shift LEDs, Gear, Speed & G-Force
  $('#hud-speed').textContent = String(Math.round(snap.speedKmh));
  $('#hud-gear').textContent = String(snap.gear);
  $('#hud-rpm').textContent = `${Math.round(snap.rpm).toLocaleString()} RPM`;
  $('#hud-gforce').textContent = `${snap.longG >= 0 ? '+' : ''}${snap.longG.toFixed(2)} G`;

  const rpmRatio = clamp(snap.rpm / Math.max(1000, snap.redlineRpm), 0, 1);
  const litCount = Math.round(rpmRatio * 12);
  const leds = document.querySelectorAll<HTMLElement>('#shift-leds i');
  leds.forEach((el, idx) => {
    if (idx >= litCount) {
      el.className = '';
    } else if (idx < 4) {
      el.className = 'on-g';
    } else if (idx < 8) {
      el.className = 'on-r';
    } else {
      el.className = 'on-p';
    }
  });

  const pAbs = $('#pill-abs');
  pAbs.textContent = snap.absOn ? (snap.absActive ? 'ABS ACTIVE' : 'ABS ON') : 'RAW PRO';
  pAbs.className = snap.absActive ? 'cp-tag hot' : 'cp-tag on';
  $('#pill-air').className = snap.airBrakeDeploy > 0.2 ? 'cp-tag hot' : sim.spec.activeAirBrake ? 'cp-tag on' : 'cp-tag';
  $('#pill-chute').className = snap.chuteDeployed ? 'cp-tag hot' : sim.spec.hasChute ? 'cp-tag on' : 'cp-tag';
  $('#btn-hud-slowmo').textContent = timeScale < 0.85 ? `${timeScale.toFixed(1)}× SLOW-MO` : 'SLOW-MO [T]';

  // Center Alert Banner
  const alertEl = $('#hud-alert');
  let msg = '';
  if (snap.blownWheel >= 0) {
    msg = 'FRONT TIRE BLOWOUT — CRITICAL UNDER-INFLATION / HEAT!';
  } else if (snap.brakeStatus === 'LOCKUP' && snap.speedKmh > 35) {
    msg = 'TIRES LOCKED & SKIDDING — LIFT [SPACEBAR] BRIEFLY!';
  } else if (snap.hydroplaning > 0.22) {
    msg = `HYDROPLANING ON STANDING WATER (LOW PSI: ${tuning.tirePsi} PSI)!`;
  } else if (snap.brakeFadeFactor < 0.76 && snap.brakeDemand > 0.3) {
    msg = `ROTOR THERMAL FADE (${Math.round(snap.rotorTempC)}°C) — LOSING BRAKE BITE!`;
  } else if (
    selectedMode === 'braking' &&
    snap.phase === 'BRAKE_ZONE' &&
    snap.brakeDemand < 0.05 &&
    snap.distanceToWallM <= sim.spec.predictedStopDistM + 45
  ) {
    msg = `BRAKE POINT! HIT [SPACEBAR] NOW (${snap.distanceToWallM.toFixed(0)} m)!`;
  }
  alertEl.hidden = !msg;
  if (msg) alertEl.textContent = msg;
}

// ---------- Post-Run Mechanical Breakdown & Race Engineer Diagnosis ----------
function buildEngineerNote(snap: TelemetrySnapshot): string {
  if (!sim) return '';
  const diag = sim.spec.psiDiag;
  if (snap.verdict === 'PERFECT THRESHOLD STOP') {
    return `Masterclass threshold control! Your ${sim.spec.make} ${sim.spec.name} (${sim.spec.effectiveMass.toLocaleString()} kg) clocked ${snap.radarKmh?.toFixed(1)} km/h, held ${snap.thresholdTimeS.toFixed(2)}s in the optimal grip zone (${snap.peakDecelG.toFixed(2)} G peak decel), and parked ${snap.stopMarginM?.toFixed(2)} m inside the S-Rank Target Box.`;
  }
  if (snap.verdict === 'TIRE BLOWOUT CRASH') {
    return `Mechanical Failure: Tire pressure was set to ${tuning.tirePsi} PSI vs ${diag.optimalPsi} PSI optimal, overheating the sidewall flex to ${Math.round(snap.tireTempsC[0])}°C at ${Math.round(snap.peakSpeedKmh)} km/h. Click "Adjust PSI & Brakes" and set Optimal PSI!`;
  }
  if (
    snap.verdict === 'LOCKED UP & CRASHED' ||
    snap.verdict === 'LATE / WEAK BRAKE CRASH' ||
    snap.verdict === 'SMASHED THROUGH WALL'
  ) {
    const reasons: string[] = [];
    if (snap.lockupTimeS >= 0.35) {
      reasons.push(
        `wheels were locked for ${snap.lockupTimeS.toFixed(2)}s (dropping tire friction by 46% — release & feather Spacebar when the gauge hits red!)`,
      );
    }
    if (snap.firstBrakeDistToWallM === null) {
      reasons.push('Spacebar was never pressed during the Braking Zone');
    } else if (snap.firstBrakeDistToWallM < sim.spec.predictedStopDistM - 6) {
      reasons.push(
        `you hit Spacebar late at ${snap.firstBrakeDistToWallM.toFixed(0)} m, closer than this vehicle's ${sim.spec.predictedStopDistM} m physics limit`,
      );
    } else if (snap.lockupTimeS < 0.35 && snap.thresholdTimeS < 2.2) {
      reasons.push(
        `brake pressure wasn't held in the green Optimal Grip zone long enough (${snap.thresholdTimeS.toFixed(1)}s optimal hold) — keep Spacebar feathered inside the green band until 0 km/h`,
      );
    }
    if (Math.abs(diag.deltaPsi) >= 3) {
      reasons.push(
        `tire pressure (${tuning.tirePsi} PSI vs ${diag.optimalPsi} PSI optimal) cut contact-patch grip to ${snap.contactPatchPct}%`,
      );
    }
    if (snap.peakRotorTempC > sim.spec.brakeFadeTempC) {
      reasons.push(
        `rotors overheated to ${Math.round(snap.peakRotorTempC)}°C past their ${sim.spec.brakeFadeTempC}°C fade limit (upgrade to Carbon-Ceramic discs)`,
      );
    }
    if (reasons.length === 0) {
      reasons.push(
        `at ${sim.spec.effectiveMass.toLocaleString()} kg, stopping from ${sim.tier.targetKmh} km/h requires ${sim.spec.predictedStopDistM} m vs the ${sim.tier.brakingZoneLen} m zone — fit Track Slicks & Carbon rotors`,
      );
    }
    return `Race Engineer Diagnosis: Impact at ${snap.impactKmh?.toFixed(0)} km/h (${((snap.impactEnergyJ ?? 0) / 1e6).toFixed(2)} MJ) because ${reasons.join('; ')}.`;
  }
  if (snap.verdict === 'ABORTED BEFORE RADAR') {
    return `You pressed Spacebar before crossing the ${sim.tier.targetKmh} km/h Radar Gate! Wait until the car blasts under the overhead radar gantry, then modulate Spacebar.`;
  }
  if (snap.verdict === 'EARLY BRAKE (SHORT)') {
    return `Safe stop, but you braked very early and stopped ${snap.stopMarginM?.toFixed(1)} m short of the barrier. Wait for a deeper brake marker board (e.g. ${Math.round(sim.spec.predictedStopDistM + 12)} m) to claim S-Rank!`;
  }
  if (snap.verdict === 'SAFE STOP') {
    return `Clean stop ${snap.stopMarginM?.toFixed(1)} m from the wall (${snap.stoppingDistM?.toFixed(1)} m stopping distance, ${snap.peakDecelG.toFixed(2)} G peak decel). Brake ${(snap.stopMarginM! - sim.tier.targetBoxLen * 0.6).toFixed(0)} m deeper to land inside the emerald S-Rank box!`;
  }
  return `Barrier impact at ${snap.impactKmh?.toFixed(1) ?? 0} km/h delivering ${((snap.impactEnergyJ ?? 0) / 1e6).toFixed(2)} MJ against the ${(sim.tier.energyJ / 1e6).toFixed(2)} MJ ${sim.tier.barrierLabel}.`;
}

function showVerdict(snap: TelemetrySnapshot) {
  if (screen === 'verdict' || !sim) return;
  screen = 'verdict';
  input.touchBraking = false;
  audio.silence();
  if (snap.impactTime === null && (snap.rank === 'S' || snap.rank === 'A')) {
    audio.playStopSuccess(snap.rank === 'S');
  }
  if (!isReplayRun) {
    lastInputLog = [...sim.getInputLog()];
  }

  const panel = $('.verdict-panel');
  panel.classList.toggle('crash', snap.rank === 'F');
  const rankEl = $('#v-rank');
  rankEl.textContent = snap.rank;
  rankEl.className = `rank-emblem rank-${snap.rank.toLowerCase()}`;

  const verdictText = snap.verdict ?? 'STOPPED';
  $('#v-kicker').textContent = `TRAP ${sim.tier.targetKmh} · ${sim.biome.name.toUpperCase()} · ${sim.spec.year} ${sim.spec.make.toUpperCase()}`;
  $('#v-title').textContent = verdictText;
  $('#v-margin-hero').textContent =
    snap.stopMarginM !== null
      ? `STOPPED ${snap.stopMarginM.toFixed(2)} m BEFORE BARRIER`
      : `BARRIER IMPACT @ ${(snap.impactKmh ?? 0).toFixed(0)} KM/H · ${((snap.impactEnergyJ ?? 0) / 1e6).toFixed(2)} MJ`;

  $('#v-engineer-note').textContent = buildEngineerNote(snap);

  $('#v-radar').textContent =
    snap.radarKmh !== null ? `${snap.radarKmh.toFixed(1)} km/h (${snap.radarTime?.toFixed(2)}s)` : 'ABORTED';
  $('#v-brakepoint').textContent =
    snap.firstBrakeDistToWallM !== null ? `${snap.firstBrakeDistToWallM.toFixed(0)} m to wall` : 'NO BRAKE';
  $('#v-stopdist').textContent =
    snap.stoppingDistM !== null
      ? `${snap.stoppingDistM.toFixed(1)} m (est ${sim.spec.predictedStopDistM}m)`
      : `CRASH (est ${sim.spec.predictedStopDistM}m)`;
  $('#v-decel').textContent = `${snap.peakDecelG.toFixed(2)} G`;
  $('#v-psi').textContent = `${tuning.tirePsi} PSI · ${snap.contactPatchPct}% Patch`;
  $('#v-lockup').textContent = `${snap.thresholdTimeS.toFixed(1)}s Opt / ${snap.lockupTimeS.toFixed(1)}s Lock`;
  $('#v-rotor').textContent = `${Math.round(snap.peakRotorTempC)}°C / ${sim.spec.brakeFadeTempC}°C`;
  $('#v-mass').textContent = `${sim.spec.effectiveMass.toLocaleString()} kg (${sim.spec.frontWeightPct}/${100 - sim.spec.frontWeightPct})`;

  $('#v-grace-note').hidden = !access.state.graceActive;
  $('#verdict').hidden = false;

  if (!isReplayRun) {
    access.completeActiveRun({
      vehicleId: sim.spec.id,
      seed: sim.config.seed,
      mode: sim.config.mode,
      tierId: sim.tier.id,
      biomeId: sim.biome.id,
      verdict: verdictText,
      radarKmh: snap.radarKmh,
      impactEnergyJ: snap.impactEnergyJ,
      stopMarginM: snap.stopMarginM,
    });
  }
}

// ---------- Visceral Low-Slung Chase & Interactive Showroom Camera ----------
function updateCamera(realDt: number, snap: TelemetrySnapshot | null, timeS: number) {
  if (screen === 'garage' || !snap || !sim) {
    if (!isDraggingOrbit) {
      idleOrbitTimer += realDt;
      if (idleOrbitTimer > 1.5) {
        orbitYaw += realDt * 0.16;
      }
    }
    if (showroomVis) {
      showroomVis.setShowroomPose(SHOWROOM_X, SHOWROOM_Z, timeS);
    }
    const baseDist = Math.max(5.4, selectedVehicle.length * 1.08) * orbitZoom;
    camera.fov = THREE.MathUtils.lerp(camera.fov, 38, 0.1);
    camera.updateProjectionMatrix();

    const camY = Math.max(0.72, Math.sin(orbitPitch) * baseDist * 0.75 + selectedVehicle.height * 0.42);
    const horiz = Math.cos(orbitPitch) * baseDist;
    camera.position.set(
      SHOWROOM_X + Math.cos(orbitYaw) * horiz,
      camY,
      SHOWROOM_Z + Math.sin(orbitYaw) * horiz,
    );
    camera.lookAt(SHOWROOM_X, selectedVehicle.height * 0.44, SHOWROOM_Z);
    if (world) {
      world.sun.position.set(SHOWROOM_X + 32, 48, SHOWROOM_Z + 26);
      world.sun.target.position.set(SHOWROOM_X, 0, SHOWROOM_Z);
    }
    return;
  }

  const p = new THREE.Vector3(...snap.chassisPos);
  const q = new THREE.Quaternion(...snap.chassisQuat);
  const fwd = new THREE.Vector3(1, 0, 0).applyQuaternion(q);
  const up = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
  const spec = sim.spec;

  // Dynamic speed FOV (52° -> 86° at high velocity, pulls tighter under heavy -G braking!)
  const speedFov = 52 + (snap.speedKmh / 480) * 32 - Math.max(0, -snap.longG) * 2.2;
  const targetFov = camMode === 'broadcast' ? 42 : clamp(speedFov, 50, 88);
  camera.fov = THREE.MathUtils.lerp(camera.fov, targetFov, 1 - Math.exp(-realDt * 7));
  camera.updateProjectionMatrix();

  // Tactile asphalt velocity vibration + wheel-lockup judder!
  const speedShake = (Math.max(0, snap.speedKmh - 110) / 380) * 0.036;
  const lockShake = snap.wheelsLocked[0] ? 0.042 : snap.absActive ? 0.018 : 0;
  const shakeAmp = speedShake + lockShake + damageFlash * 0.22;
  const sx = Math.sin(timeS * 67) * shakeAmp;
  const sy = Math.cos(timeS * 79) * shakeAmp;

  const nearImpactBroadcast = camMode === 'broadcast' || (snap.impactTime !== null && snap.t - snap.impactTime < 2.2);

  if (nearImpactBroadcast) {
    const bx = sim.tier.barrierX;
    const tPos = new THREE.Vector3(bx - 18, 2.3, ROAD_WIDTH / 2 + 6.8);
    camPos.lerp(tPos, 1 - Math.exp(-realDt * 8));
    camLook.set(Math.min(p.x + 2, bx + 5), Math.max(0.7, spec.height * 0.5), p.z);
  } else if (camMode === 'hood') {
    const hoodPos = new THREE.Vector3(p.x, 0, p.z)
      .addScaledVector(fwd, spec.length * 0.14)
      .add(new THREE.Vector3(0, spec.height * 0.84 + 0.12, 0));
    camPos.copy(hoodPos);
    camLook.copy(hoodPos).addScaledVector(fwd, 38).add(new THREE.Vector3(0, -0.45 - snap.pitchDeg * 0.08, 0));
  } else if (camMode === 'bumper') {
    const nose = new THREE.Vector3(p.x, 0, p.z)
      .addScaledVector(fwd, spec.length * 0.51)
      .add(new THREE.Vector3(0, 0.48, 0));
    camPos.copy(nose);
    camLook.copy(nose).addScaledVector(fwd, 45);
  } else {
    // Low, Tight F1/Forza Visceral Chase Cam:
    // Pulls back slightly under explosive launch, rushes closer & lowers as car nose-dives under SPACEBAR!
    const gOffset = clamp(snap.longG * 0.42, -0.85, 0.95);
    const distBack = Math.max(4.7, spec.length * 1.02) + gOffset;
    const camHeight = clamp(spec.height * 0.72 + 0.56 - Math.max(0, snap.pitchDeg) * 0.04, 1.28, 3.35);
    const tPos = new THREE.Vector3(p.x, 0, p.z)
      .addScaledVector(fwd, -distBack)
      .add(new THREE.Vector3(0, camHeight, 0));
    if (camPos.distanceToSquared(tPos) > 1200) camPos.copy(tPos);
    else camPos.lerp(tPos, 1 - Math.exp(-realDt * 22));
    camLook
      .set(p.x, 0, p.z)
      .addScaledVector(fwd, 11)
      .add(new THREE.Vector3(0, spec.height * 0.48 + 0.15, 0));
  }

  camera.position.set(camPos.x + sx, camPos.y + sy, camPos.z);
  camera.lookAt(camLook);
}

// ---------- Replay Video Clip Recorder ----------
let clipRecording = false;
async function recordRunClip() {
  if (clipRecording || !sim) return;
  if (typeof MediaRecorder === 'undefined') return;
  const btn = $('#btn-clip');
  clipRecording = true;
  btn.textContent = 'RECORDING…';

  const replayStream = lastInputLog.length ? lastInputLog : undefined;
  await launchRun(currentSeed, replayStream);
  const stream = canvas.captureStream(30);
  const chunks: BlobPart[] = [];
  const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp9') ? 'video/webm;codecs=vp9' : 'video/webm';
  const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 4_500_000 });
  rec.ondataavailable = (e) => {
    if (e.data.size > 0) chunks.push(e.data);
  };
  rec.onstop = () => {
    clipRecording = false;
    btn.textContent = 'SAVE VIDEO CLIP';
    const blob = new Blob(chunks, { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `trap300-${selectedVehicle.id}-${currentSeed}.webm`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  };
  rec.start();
  const stopCheck = window.setInterval(() => {
    if (screen !== 'driving') {
      clearInterval(stopCheck);
      if (rec.state === 'recording') rec.stop();
    }
  }, 250);
  setTimeout(() => {
    clearInterval(stopCheck);
    if (rec.state === 'recording') rec.stop();
  }, 15000);
}

// ---------- Master & Upgrade Modals ----------
function syncMasterModalView() {
  const isM = access.isMaster();
  $('#master-login-view').hidden = isM;
  $('#master-active-view').hidden = !isM;
  if (isM) {
    $('#master-status-text').textContent = access.state.devBypass
      ? 'LOCAL DEV AUTO-UNLOCK ACTIVE · FULL SANDBOX'
      : 'MASTER ACCOUNT AUTHENTICATED · UNLIMITED ACCESS';
    $<HTMLInputElement>('#master-preview-free').checked = access.state.previewFreeMode;
  }
}

function openMasterModal() {
  syncMasterModalView();
  $('#master-err').hidden = true;
  $('#master-modal').hidden = false;
  if (!access.isMaster()) $<HTMLInputElement>('#master-pass').focus();
}

function openUpgradeModal(subtitle?: string) {
  if (subtitle) $('#upgrade-subtitle').textContent = subtitle;
  $('#upgrade-err').hidden = true;
  $('#upgrade-modal').hidden = false;
}

// ---------- Bind All UI & Interactive Events ----------
function bindEvents() {
  window.addEventListener('resize', () => pipeline.resize(window.innerWidth, window.innerHeight, camera));

  // Interactive 360° Mouse / Touch Showroom Orbit on Canvas
  canvas.addEventListener('pointerdown', (e) => {
    if (screen !== 'garage') return;
    isDraggingOrbit = true;
    idleOrbitTimer = 0;
    lastPointerX = e.clientX;
    lastPointerY = e.clientY;
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!isDraggingOrbit || screen !== 'garage') return;
    const dx = e.clientX - lastPointerX;
    const dy = e.clientY - lastPointerY;
    lastPointerX = e.clientX;
    lastPointerY = e.clientY;
    orbitYaw += dx * 0.0075;
    orbitPitch = clamp(orbitPitch + dy * 0.005, 0.04, 0.62);
  });
  const endDrag = () => {
    isDraggingOrbit = false;
  };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener(
    'wheel',
    (e) => {
      if (screen !== 'garage') return;
      orbitZoom = clamp(orbitZoom + e.deltaY * 0.0008, 0.72, 1.55);
    },
    { passive: true },
  );

  // Speed Trap Tier pills (200 / 300 / 400 / 500 / 600)
  document.querySelectorAll<HTMLButtonElement>('#tier-select .tier-pill').forEach((btn) => {
    btn.onclick = () => {
      selectedTier = Number(btn.dataset.tier) as TrapTierId;
      if (screen === 'garage') {
        updateEngineeringDossierUI();
        rebuildShowroomWorld();
      } else {
        launchRun(randomSeed());
      }
    };
  });

  // Discipline mode toggle (Braking 0-X-0 vs Wall Breach)
  document.querySelectorAll<HTMLButtonElement>('#mode-select .mode-pill').forEach((btn) => {
    btn.onclick = () => {
      selectedMode = (btn.dataset.mode as GameMode) ?? 'braking';
      if (screen === 'garage') {
        updateEngineeringDossierUI();
        rebuildShowroomWorld();
      } else {
        launchRun(randomSeed());
      }
    };
  });

  // Category filter tabs
  document.querySelectorAll<HTMLButtonElement>('#cat-tabs .cat-tab').forEach((tab) => {
    tab.onclick = () => {
      selectedCategory = (tab.dataset.cat as VehicleCategory) ?? 'all';
      document.querySelectorAll('#cat-tabs .cat-tab').forEach((t) => t.classList.toggle('active', t === tab));
      renderVehicleCarousel();
    };
  });

  // Tire Pressure (PSI) Slider, Stepper & 1-Click Set Optimal
  const setPsi = (val: number) => {
    tuning.tirePsi = clamp(Math.round(val * 2) / 2, selectedVehicle.minPsi, selectedVehicle.maxPsi);
    $<HTMLInputElement>('#tune-psi').value = String(tuning.tirePsi);
    updateEngineeringDossierUI();
  };
  $<HTMLInputElement>('#tune-psi').addEventListener('input', (e) => {
    setPsi(Number((e.target as HTMLInputElement).value));
  });
  $('#btn-psi-minus').onclick = () => setPsi(tuning.tirePsi - 0.5);
  $('#btn-psi-plus').onclick = () => setPsi(tuning.tirePsi + 0.5);
  $('#btn-psi-optimal').onclick = () => {
    const diag = diagnoseTirePressure(selectedVehicle, tuning, selectedBiome, forcedSurface);
    setPsi(diag.optimalPsi);
  };

  // ABS, Tire Compound, Rotor Kit & Cargo Ballast Controls
  document.querySelectorAll<HTMLButtonElement>('#abs-pills .cpill').forEach((btn) => {
    btn.onclick = () => {
      tuning.absOn = btn.dataset.abs === 'on';
      syncSetupControlsToVehicle();
      updateEngineeringDossierUI();
    };
  });
  document.querySelectorAll<HTMLButtonElement>('#tire-pills .cpill').forEach((btn) => {
    btn.onclick = () => {
      tuning.tireCompound = btn.dataset.tire as TireCompoundId;
      syncSetupControlsToVehicle();
      updateEngineeringDossierUI();
    };
  });
  document.querySelectorAll<HTMLButtonElement>('#brake-pills .cpill').forEach((btn) => {
    btn.onclick = () => {
      tuning.brakeKit = btn.dataset.brake as BrakeKitId;
      syncSetupControlsToVehicle();
      updateEngineeringDossierUI();
    };
  });
  $<HTMLInputElement>('#tune-ballast').addEventListener('input', (e) => {
    tuning.ballastKg = Number((e.target as HTMLInputElement).value);
    updateEngineeringDossierUI();
  });
  $('#btn-tune-reset').onclick = () => {
    tuning = defaultTuningFor(selectedVehicle);
    syncSetupControlsToVehicle();
    updateEngineeringDossierUI();
  };

  // START Button & Daily Challenge
  $('#btn-start-run').onclick = () => launchRun(randomSeed());
  $('#btn-daily').onclick = () => {
    const d = new Date();
    const dailySeed = (d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate()) >>> 0;
    selectedBiome = BIOME_LIST[dailySeed % BIOME_LIST.length].id;
    selectedTier = 300;
    selectedMode = 'braking';
    renderCorridorList();
    launchRun(dailySeed);
  };

  // Touch / Mouse Click-and-Hold on HUD [SPACEBAR] Pedal Bar
  const pedalBtn = $('#btn-touch-brake');
  const pressBrake = (e: Event) => {
    e.preventDefault();
    input.touchBraking = true;
    pedalBtn.classList.add('active');
  };
  const releaseBrake = () => {
    input.touchBraking = false;
    pedalBtn.classList.remove('active');
  };
  pedalBtn.addEventListener('pointerdown', pressBrake);
  window.addEventListener('pointerup', releaseBrake);
  window.addEventListener('pointercancel', releaseBrake);

  // Top & HUD Utility Buttons
  $('#btn-quality').onclick = () => {
    const order: QualityTier[] = ['low', 'medium', 'high', 'ultra'];
    applyQuality(order[(order.indexOf(qualityTier) + 1) % order.length]);
    if (screen === 'garage') rebuildShowroomWorld();
  };
  $('#btn-audio').onclick = () => {
    audio.setMuted(!audio.muted);
    $('#btn-audio').textContent = audio.muted ? 'SFX: OFF' : 'SFX: ON';
  };
  $('#btn-access-pill').onclick = () => {
    if (!access.state.paywallEnabled || access.isMaster()) openMasterModal();
    else openUpgradeModal();
  };
  $('#btn-master-trigger').onclick = openMasterModal;

  $('#btn-hud-cam').onclick = () => {
    camMode = CAM_ORDER[(CAM_ORDER.indexOf(camMode) + 1) % CAM_ORDER.length];
    $('#btn-hud-cam').textContent = `CAM: ${camMode.toUpperCase()} [C]`;
  };
  $('#btn-hud-slowmo').onclick = () => {
    manualSlowMo = !manualSlowMo;
  };
  $('#btn-hud-restart').onclick = () => launchRun(currentSeed);
  $('#btn-hud-garage').onclick = returnToGarage;

  // Verdict Buttons
  $('#btn-again').onclick = () => launchRun(randomSeed());
  $('#btn-verdict-tune').onclick = returnToGarage;
  $('#btn-replay').onclick = () => launchRun(currentSeed, lastInputLog.length ? lastInputLog : undefined);
  $('#btn-clip').onclick = recordRunClip;
  $('#btn-share').onclick = async () => {
    await navigator.clipboard.writeText(location.href).catch(() => {});
    $('#btn-share').textContent = 'CHALLENGE LINK COPIED!';
    setTimeout(() => ($('#btn-share').textContent = 'COPY CHALLENGE LINK'), 1800);
  };

  // Master Modal
  $('#btn-master-close').onclick = () => ($('#master-modal').hidden = true);
  $('#btn-master-submit').onclick = async () => {
    const pass = $<HTMLInputElement>('#master-pass').value;
    const res = await access.loginMaster(pass);
    if (res.ok) {
      $<HTMLInputElement>('#master-pass').value = '';
      $('#master-err').hidden = true;
      syncMasterModalView();
    } else {
      const err = $('#master-err');
      err.textContent = res.error ?? 'Authentication failed';
      err.hidden = false;
    }
  };
  $<HTMLInputElement>('#master-pass').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') $('#btn-master-submit').click();
  });
  $<HTMLInputElement>('#master-preview-free').onchange = (e) => {
    access.setPreviewFreeMode((e.target as HTMLInputElement).checked);
  };
  document.querySelectorAll<HTMLButtonElement>('#master-surface-pills .cpill').forEach((btn) => {
    btn.onclick = () => {
      const val = btn.dataset.surf ?? '';
      forcedSurface = val ? (val as Surface) : undefined;
      document.querySelectorAll('#master-surface-pills .cpill').forEach((b) => b.classList.toggle('active', b === btn));
      updateEngineeringDossierUI();
    };
  });
  $('#btn-master-open-upgrade').onclick = () => {
    $('#master-modal').hidden = true;
    openUpgradeModal();
  };
  $('#btn-master-logout').onclick = async () => {
    await access.logout();
    syncMasterModalView();
  };

  // Upgrade Modal
  $('#btn-upgrade-close').onclick = () => ($('#upgrade-modal').hidden = true);
  document.querySelectorAll<HTMLButtonElement>('.btn-checkout').forEach((btn) => {
    btn.onclick = async () => {
      const plan = btn.dataset.plan as 'pro_monthly' | 'pro_annual' | 'founder_forever';
      const res = await access.startCheckout(plan);
      if (res.url) window.location.assign(res.url);
      else {
        const err = $('#upgrade-err');
        err.textContent = res.error ?? 'Checkout disabled during Open Dev Build.';
        err.hidden = false;
      }
    };
  });

  // Keyboard Shortcuts
  input.onCameraCycle = () => {
    if (screen === 'driving') $('#btn-hud-cam').click();
  };
  input.onReset = () => {
    if (screen === 'driving' || screen === 'verdict') launchRun(currentSeed);
  };
  input.onStartOrAction = () => {
    if ($('#master-modal').hidden === false || $('#upgrade-modal').hidden === false) return;
    if (screen === 'garage') launchRun(randomSeed());
    else if (screen === 'verdict') launchRun(randomSeed());
  };
  input.onSlowMoToggle = () => {
    if (screen === 'driving') manualSlowMo = !manualSlowMo;
  };
  input.onMasterShortcut = openMasterModal;
}

// ---------- Main 60 FPS Render + 240 Hz Fixed Jolt Loop ----------
let lastNow = performance.now();
function frameLoop(now: number) {
  requestAnimationFrame(frameLoop);
  const realDt = Math.min(0.05, Math.max(0.001, (now - lastNow) / 1000));
  lastNow = now;
  const timeS = now * 0.001;

  // Automatic FPS Watchdog
  if (screen === 'driving' && realDt > 0.044) {
    fpsLowStreak += realDt;
    if (fpsLowStreak > 3.5 && qualityTier !== 'low') {
      fpsLowStreak = 0;
      const down: QualityTier = qualityTier === 'ultra' ? 'high' : qualityTier === 'high' ? 'medium' : 'low';
      applyQuality(down);
    }
  } else {
    fpsLowStreak = Math.max(0, fpsLowStreak - realDt * 0.5);
  }

  if (screen === 'driving' && sim && vehicleVis && world) {
    let timeScale = manualSlowMo ? 0.22 : 1.0;
    if (autoSlowTimer > 0) {
      autoSlowTimer = Math.max(0, autoSlowTimer - realDt);
      timeScale = Math.min(timeScale, 0.18);
    }

    accumulator = Math.min(0.08, accumulator + realDt * timeScale);
    const raw = input.poll();
    $('#btn-touch-brake').classList.toggle('active', raw.brakeKey);

    let stepped = false;
    while (accumulator >= DT) {
      sim.stepFixed(raw);
      accumulator -= DT;
      stepped = true;
    }

    if (stepped) {
      const snap = sim.snapshot();
      latestSnap = snap;
      vehicleVis.update(snap, timeS);
      world.syncFromSnapshot(snap, realDt * timeScale, timeS, camera.position);
      audio.update(snap, timeScale);
      updateHud(snap, timeScale);

      // Radar Gate Flash & Ping
      if (!radarFlashed && snap.radarKmh !== null) {
        radarFlashed = true;
        const clocked = snap.radarKmh >= sim.tier.targetKmh - 6;
        world.setRadarDisplay('CLOCKED KM/H', snap.radarKmh.toFixed(0), clocked ? '#10b981' : '#ffb800');
        $('#hud-radar-badge').textContent = `${snap.radarKmh.toFixed(1)} KM/H`;
        $('#hud-radar-badge').style.color = clocked ? '#34d399' : '#ffb800';
        audio.playRadarPing(clocked);
      }
      world.radarLight.intensity =
        radarFlashed && snap.radarTime !== null && snap.t - snap.radarTime < 0.32 ? 480 : 0;

      // Barrier Crash Slow-Mo & Impact SFX
      if (!impactAudioPlayed && snap.impactTime !== null) {
        impactAudioPlayed = true;
        autoSlowTimer = 1.55;
        damageFlash = 1.0;
        audio.playCrash((snap.impactEnergyJ ?? 2e6) / 1e6, snap.brokeBarrier);
        input.triggerRumble(1.0, 0.9, 320);
      } else if (snap.wheelsLocked[0] || snap.absActive || snap.blownWheel >= 0) {
        input.triggerRumble(snap.blownWheel >= 0 ? 0.65 : 0.25, snap.wheelsLocked[0] ? 0.55 : 0.35, 55);
      }

      if (snap.finished) {
        showVerdict(snap);
      }
    }
  }

  damageFlash = Math.max(0, damageFlash - realDt * 2.2);
  updateCamera(realDt, latestSnap, timeS);

  const speedKmh = screen === 'driving' && latestSnap ? latestSnap.speedKmh : 0;
  const rainVal = BIOMES[selectedBiome].weather === 'rain' ? 0.85 : 0;
  pipeline.updateFX(speedKmh, rainVal, damageFlash, timeS);
  pipeline.render(scene, camera);
}

// ---------- Boot ----------
(async () => {
  applyQuality(qualityTier);
  bindEvents();
  input.attach();
  await access.bootstrap();
  JoltRef = await initPhysics();

  // Check URL deep-link (?v=...&b=...&t=...&m=...&psi=...&s=...) or /master route
  const params = new URLSearchParams(location.search);
  const vParam = vehicleById(params.get('v') ?? '');
  const bParam = params.get('b') as BiomeId | null;
  const tParam = Number(params.get('t')) as TrapTierId;
  const mParam = params.get('m') as GameMode | null;
  const psiParam = Number(params.get('psi'));
  const sParam = Number(params.get('s'));

  if (vParam) {
    selectedVehicle = vParam;
    tuning = defaultTuningFor(vParam);
  }
  if (bParam && bParam in BIOMES) selectedBiome = bParam;
  if (tParam in TRAP_TIERS) selectedTier = tParam;
  if (mParam && (mParam === 'braking' || mParam === 'breakthrough')) selectedMode = mParam;
  if (Number.isFinite(psiParam) && psiParam >= selectedVehicle.minPsi && psiParam <= selectedVehicle.maxPsi) {
    tuning.tirePsi = psiParam;
  } else {
    // Initialize default tire PSI right to optimal for clean first run, while letting player experiment freely!
    tuning.tirePsi = diagnoseTirePressure(selectedVehicle, tuning, selectedBiome).optimalPsi;
  }

  syncSetupControlsToVehicle();
  renderVehicleCarousel();
  renderCorridorList();
  rebuildShowroomWorld();
  requestAnimationFrame(frameLoop);

  if (location.pathname === '/master') {
    openMasterModal();
  } else if (vParam && Number.isFinite(sParam) && params.get('s')) {
    launchRun(sParam >>> 0);
  }

  // Expose live inspection handle for QA
  (window as unknown as { trap300: object }).trap300 = {
    VEHICLES,
    BIOMES,
    TRAP_TIERS,
    launchRun,
    returnToGarage,
    getSnapshot: () => latestSnap,
    getAccess: () => access.state,
    getTuning: () => tuning,
  };
})();
