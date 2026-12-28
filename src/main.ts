// TRAP 300 — Main Interactive Game Orchestrator
// Connects:
// - 240 Hz Jolt Physics WASM + 480 Hz inner wheel/brake/aero/crash sim
// - Three.js r188 AgX PBR Canadian Highway World + Sculpted Clearcoat Vehicles + Broadcast PostFX
// - Procedural Web Audio Synthesizer
// - Dev Auto-Unlock, Hardened Production Master Account & 15-Min Active Playtime Metering

import * as THREE from 'three';
import './style.css';
import {
  BIOME_LIST, BIOMES, DT, ROAD_WIDTH, TRAP_TIERS,
  type BiomeId, type GameMode, type Surface, type TrapTierId,
} from './sim/constants.ts';
import { LiveInputController } from './sim/inputShaper.ts';
import {
  initPhysics, JoltSimulation,
  type InputLogEntry, type JoltAPI, type TelemetrySnapshot, type Verdict,
} from './sim/joltSim.ts';
import { randomSeed } from './sim/rng.ts';
import {
  defaultTuningFor, resolveVehicleSpec, VEHICLES, vehicleById,
  type AeroKitId, type BrakeKitId, type PowerStageId, type TireCompoundId,
  type TuningConfig, type VehicleCategory, type VehicleSpec,
} from './sim/vehicles.ts';
import { BroadcastRenderPipeline, detectDefaultQuality, type QualityTier } from './render/postfx.ts';
import { buildVehicleVisual, type VehicleVisual } from './render/vehicleMesh.ts';
import { buildCanadianWorld, type WorldController } from './render/world.ts';
import { disposeObject3D } from './render/dispose.ts';
import { SoundEngine } from './audio/soundEngine.ts';
import { AccessClient, formatRemainingTime } from './auth/accessClient.ts';

type AppScreen = 'garage' | 'driving' | 'verdict';
type CameraMode = 'chase' | 'cockpit' | 'bumper' | 'broadcast';

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;

// ---------- Core Engine Instances ----------
const canvas = $<HTMLCanvasElement>('#scene');
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(58, 1, 0.15, 4200);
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
let selectedCategory: VehicleCategory | 'all' = 'all';
let selectedVehicle: VehicleSpec = VEHICLES[7]; // Start spotlight on Nordik Valkyrie Absolut (jaw-dropping showroom hero!)
let tuning: TuningConfig = defaultTuningFor(selectedVehicle);
let selectedBiome: BiomeId = 'shield';
let selectedTier: TrapTierId = 300;
let selectedMode: GameMode = 'breakthrough';
let forcedSurface: Surface | undefined;
let currentSeed = randomSeed();
let lastInputLog: InputLogEntry[] = [];
let isReplayRun = false;

// ---------- Camera & Loop Timing ----------
const CAM_ORDER: CameraMode[] = ['chase', 'cockpit', 'bumper', 'broadcast'];
let camMode: CameraMode = 'chase';
let manualSlowMo = false;
let autoSlowTimer = 0;
let radarFlashed = false;
let impactAudioPlayed = false;
let damageFlash = 0;
let accumulator = 0;
let garageOrbitT = 0;
let latestSnap: TelemetrySnapshot | null = null;
const camPos = new THREE.Vector3();
const camLook = new THREE.Vector3();

// FPS Watchdog for automatic mobile/laptop protection
let fpsLowStreak = 0;

// ---------- Access, Master & Metering ----------
const access = new AccessClient((s) => {
  const pill = $('#btn-access-pill');
  const mBtn = $('#btn-master-trigger');
  if (s.devBypass && !s.previewFreeMode) {
    pill.textContent = 'DEV UNLOCKED';
    pill.className = 'chip master-on';
  } else if (s.role === 'master' && !s.previewFreeMode) {
    pill.textContent = 'MASTER · UNLIMITED';
    pill.className = 'chip master-on';
  } else if (!s.paywallEnabled && !s.previewFreeMode) {
    pill.textContent = 'OPEN DEV BUILD';
    pill.className = 'chip master-on';
  } else if (s.role === 'pro' && !s.previewFreeMode) {
    pill.textContent = 'PRO · UNLIMITED';
    pill.className = 'chip master-on';
  } else {
    pill.textContent = `${formatRemainingTime(s.remainingSec)} FREE`;
    pill.className = s.remainingSec <= 120 ? 'chip accent' : 'chip';
  }
  mBtn.className = access.isMaster() ? 'chip master-on' : 'chip subtle';
  syncMasterModalView();
  if (screen === 'garage') {
    renderVehicleList();
    renderBiomeList();
    syncTierLockUI();
  }
});

// ---------- WebGL Context Loss & Restore Recovery ----------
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
  // Auto-step down 1 quality tier on driver reset
  const next: QualityTier = qualityTier === 'ultra' ? 'high' : qualityTier === 'high' ? 'medium' : 'low';
  applyQuality(next);
  rebuildShowroomWorld();
});

function applyQuality(tier: QualityTier) {
  qualityTier = tier;
  pipeline.setQuality(tier, camera, world?.sun);
  $('#btn-quality').textContent = `GFX: ${tier.toUpperCase()}`;
}

// ---------- Showroom World & Vehicle Preview ----------
function clearShowroomVehicle() {
  if (showroomVis) {
    scene.remove(showroomVis.root, showroomVis.debrisGroup);
    disposeObject3D(showroomVis.root);
    disposeObject3D(showroomVis.debrisGroup);
    showroomVis = null;
  }
}

function clearActiveRun() {
  if (sim) {
    sim.dispose();
    sim = null;
  }
  if (vehicleVis) {
    scene.remove(vehicleVis.root, vehicleVis.debrisGroup);
    disposeObject3D(vehicleVis.root);
    disposeObject3D(vehicleVis.debrisGroup);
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
    [],
    pipeline.preset.treeMultiplier,
    pipeline.preset.shadowsEnabled,
    pipeline.preset.shadowSize,
  );
  // Position barrier blocks at rest
  const tier = TRAP_TIERS[selectedTier];
  const bx = selectedMode === 'braking' ? tier.radarX + tier.brakingZoneLen : tier.barrierX;
  const cw = 15 / 7;
  const ch = 3.2 / 4;
  const start = new Float32Array(28 * 7);
  let k = 0;
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 7; c++) {
      start.set([bx + 0.6, ch / 2 + r * ch, -7.5 + cw / 2 + c * cw, 0, 0, 0, 1], k * 7);
      k++;
    }
  }
  world.resetBarrier(start);
  rebuildShowroomVehicle();
}

function rebuildShowroomVehicle() {
  clearShowroomVehicle();
  const eff = resolveVehicleSpec(selectedVehicle, tuning);
  showroomVis = buildVehicleVisual(eff);
  showroomVis.root.position.set(16, eff.wheelRadius + eff.height / 2 + 0.1, ROAD_WIDTH * 0.16);
  scene.add(showroomVis.root, showroomVis.debrisGroup);
  updateSpotlightUI();
}

// ---------- Garage UI Rendering ----------
function isVehicleAccessible(v: VehicleSpec): boolean {
  return access.isUnlocked() || v.freeTier;
}

function isBiomeAccessible(id: BiomeId): boolean {
  return access.isUnlocked() || BIOMES[id].freeTier;
}

function isTierAccessible(id: TrapTierId): boolean {
  return access.isUnlocked() || TRAP_TIERS[id].freeTier;
}

function renderVehicleList() {
  const list = $('#vehicle-list');
  list.innerHTML = '';
  const items = selectedCategory === 'all' ? VEHICLES : VEHICLES.filter((v) => v.category === selectedCategory);
  $('#fleet-count').textContent = `${items.length} OF ${VEHICLES.length}`;

  for (const v of items) {
    const unlocked = isVehicleAccessible(v);
    const btn = document.createElement('button');
    btn.className = `v-item${v.id === selectedVehicle.id ? ' selected' : ''}${unlocked ? '' : ' locked'}`;
    btn.innerHTML = `
      <div class="v-top">
        <div>
          <div class="v-brand">${v.brand}</div>
          <strong>${v.name}</strong>
        </div>
        ${unlocked ? '' : '<span class="lock-pill">PRO</span>'}
      </div>
      <div class="v-stats">
        <span>${v.mass.toLocaleString()} kg</span>
        <span>${v.powerKW} kW</span>
        <span>${v.governorKmh} km/h</span>
      </div>`;
    btn.onclick = () => {
      if (!unlocked) {
        openUpgradeModal(`Upgrade to Pro or Founder's Pass to unlock ${v.brand} ${v.name}.`);
        return;
      }
      selectedVehicle = v;
      tuning = defaultTuningFor(v);
      syncTuningInputs();
      renderVehicleList();
      rebuildShowroomVehicle();
    };
    list.appendChild(btn);
  }
}

function renderBiomeList() {
  const wrap = $('#biome-select');
  wrap.innerHTML = '';
  for (const b of BIOME_LIST) {
    const unlocked = isBiomeAccessible(b.id);
    const btn = document.createElement('button');
    btn.className = `biome-btn${b.id === selectedBiome ? ' active' : ''}`;
    btn.innerHTML = `
      <strong><span>${b.name} · ${b.highway}</span>${unlocked ? '' : '<span class="lock-pill">PRO</span>'}</strong>
      <small>${b.region} · ${b.blurb}</small>`;
    btn.onclick = () => {
      if (!unlocked) {
        openUpgradeModal(`Upgrade to unlock ${b.name} (${b.highway}).`);
        return;
      }
      selectedBiome = b.id;
      renderBiomeList();
      rebuildShowroomWorld();
    };
    wrap.appendChild(btn);
  }
}

function syncTierLockUI() {
  document.querySelectorAll<HTMLButtonElement>('#tier-select .tier-btn').forEach((btn) => {
    const tid = Number(btn.dataset.tier) as TrapTierId;
    btn.classList.toggle('active', tid === selectedTier);
    const unlocked = isTierAccessible(tid);
    btn.textContent = unlocked ? String(tid) : `${tid}★`;
  });
  const t = TRAP_TIERS[selectedTier];
  $('#tier-meta').textContent =
    selectedMode === 'braking'
      ? `Clock ${t.targetKmh}+ km/h at radar, then stop within ${t.brakingZoneLen} m before the wall!`
      : `${t.barrierLabel} · ${(t.energyJ / 1e6).toFixed(2)} MJ · ${t.barrierX.toLocaleString()} m approach`;
}

function syncTuningInputs() {
  $<HTMLSelectElement>('#tune-power').value = tuning.powerStage;
  $<HTMLSelectElement>('#tune-tires').value = tuning.tireCompound;
  $<HTMLSelectElement>('#tune-brakes').value = tuning.brakeKit;
  $<HTMLSelectElement>('#tune-aero').value = tuning.aeroKit;
  $<HTMLInputElement>('#tune-ballast').value = String(tuning.ballastKg);
  $('#tune-ballast-val').textContent = `${tuning.ballastKg >= 0 ? '+' : ''}${tuning.ballastKg} kg`;
  $<HTMLInputElement>('#tune-bias').value = String(Math.round(tuning.brakeBias * 100));
  $('#tune-bias-val').textContent = `${Math.round(tuning.brakeBias * 100)}%`;
  $<HTMLInputElement>('#tune-ecm').checked = tuning.ecmDelete;
  $<HTMLInputElement>('#tune-manual').checked = tuning.transmission === 'manual';
  const bWrap = $('#tune-btrain-wrap');
  bWrap.hidden = selectedVehicle.style !== 'semi';
  $<HTMLInputElement>('#tune-btrain').checked = Boolean(tuning.bTrainLoad);
}

function updateSpotlightUI() {
  const eff = resolveVehicleSpec(selectedVehicle, tuning);
  const tier = TRAP_TIERS[selectedTier];
  $('#spot-brand').textContent = `${eff.brand} · ${eff.canadianNote}`;
  $('#spot-name').textContent = eff.name;
  $('#spot-blurb').textContent = eff.blurb;
  $('#spot-vmax-num').textContent = String(eff.estimatedTopSpeedKmh);
  $('#spec-mass').textContent = `${eff.effectiveMass.toLocaleString()} kg`;
  $('#spec-power').textContent = eff.effectiveJetThrustN > 0
    ? `${Math.round(eff.effectivePowerKW)} kW + ${(eff.effectiveJetThrustN / 1000).toFixed(0)} kN`
    : `${Math.round(eff.effectivePowerKW)} kW`;
  $('#spec-drive').textContent = eff.drive;
  $('#spec-cda').textContent = `${eff.effectiveCdA.toFixed(2)} m²`;
  $('#spec-tire').textContent = `${eff.tire.speedRatingKmh} km/h`;
  $('#spec-trap').textContent = `${(tier.energyJ / 1e6).toFixed(2)} MJ`;
  syncTierLockUI();
}

// ---------- Launch Interactive Run or Deterministic Replay ----------
async function launchRun(seed: number, replayLog?: InputLogEntry[]) {
  if (!JoltRef) JoltRef = await initPhysics();

  // Shared replay links (?r=...) and replays are ALWAYS free; new live runs check daily playtime
  if (!replayLog) {
    const perm = await access.startActiveRun(selectedVehicle.id, seed);
    if (!perm.allowed) {
      openUpgradeModal('Your 15 active free minutes for today are up! Upgrade for unlimited Canadian highway runs, or come back at 00:00 UTC.');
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
    sim.blackIcePatches,
    pipeline.preset.treeMultiplier,
    pipeline.preset.shadowsEnabled,
    pipeline.preset.shadowSize,
  );
  world.resetBarrier(sim.chunkStart);

  vehicleVis = buildVehicleVisual(sim.spec);
  scene.add(vehicleVis.root, vehicleVis.debrisGroup);

  audio.init(sim.spec.powertrain);
  input.attach();
  input.jakeBrakeOn = false;

  // Reset run state
  radarFlashed = false;
  impactAudioPlayed = false;
  manualSlowMo = false;
  autoSlowTimer = 0;
  damageFlash = 0;
  accumulator = 0;
  camMode = selectedMode === 'classic' ? 'chase' : camMode;

  const snap = sim.snapshot();
  latestSnap = snap;
  vehicleVis.update(snap, 0);

  // Sync URL cleanly for instant shareable seeds
  const params = new URLSearchParams();
  params.set('v', selectedVehicle.id);
  params.set('b', selectedBiome);
  params.set('t', String(selectedTier));
  params.set('m', selectedMode);
  params.set('s', String(seed));
  history.replaceState(null, '', `?${params.toString()}`);

  const c = sim.conditions;
  $('#hud-vehicle').textContent = `${selectedVehicle.brand} ${selectedVehicle.name}${isReplayRun ? ' [REPLAY]' : ''}`;
  $('#hud-conditions').textContent = `${c.tempC}°C · ${c.surface.toUpperCase()} · ${c.windMs >= 0 ? 'TAIL' : 'HEAD'} ${Math.abs(c.windMs).toFixed(1)} m/s · XWIND ${Math.abs(c.crosswindMs).toFixed(1)} m/s`;
  $('#hud-mode-label').textContent =
    selectedMode === 'braking'
      ? `BRAKING ZONE ${selectedTier}`
      : selectedMode === 'corridor'
        ? `CORRIDOR ${selectedTier}`
        : `TRAP ${selectedTier}`;
  updateCamPill();

  screen = 'driving';
  $('#garage').hidden = true;
  $('#verdict').hidden = true;
  $('#hud').hidden = false;
}

function returnToGarage() {
  screen = 'garage';
  access.stopHeartbeat();
  audio.silence();
  clearActiveRun();
  $('#hud').hidden = true;
  $('#verdict').hidden = true;
  $('#garage').hidden = false;
  rebuildShowroomWorld();
  renderVehicleList();
  renderBiomeList();
  updateSpotlightUI();
}

function updateCamPill() {
  $('#hud-cam-pill').textContent = `CAM: ${camMode.toUpperCase()} [C]`;
}

// ---------- Verdict & Telemetry Summary ----------
const VERDICT_COPY: Record<Verdict, string> = {
  'BROKE IT': 'Clocked target trap speed and blew straight through the barrier.',
  'BRUTE FORCE': 'Under radar target — didn’t matter. Raw Canadian mass won.',
  'CLOCKED, BOUNCED': 'Hit target speed at the radar, but lacked the kinetic energy to breach.',
  DENIED: 'Too slow and too light. The Trap holds solid.',
  'STOPPED ON A DIME': 'Masterclass braking! Cleared radar speed and stopped right at the cliff edge.',
  'SAFE STOP': 'Cleared radar speed and stopped cleanly inside the Braking Zone.',
  'TOO SLOW AT RADAR': 'Stopped safely, but missed the required radar speed target.',
  'OVERSHOT CLIFF': 'Brake fade or late braking — slammed straight into the wall!',
  WRECKED: 'Lost control at extreme speed before reaching the trap.',
  DNF: 'Run timed out before reaching the trap.',
};

function showVerdict(snap: TelemetrySnapshot) {
  if (screen === 'verdict' || !sim) return;
  screen = 'verdict';
  audio.silence();
  if (!isReplayRun) {
    lastInputLog = [...sim.getInputLog()];
  }

  const v = snap.verdict ?? 'DNF';
  $('#v-kicker').textContent = `${sim.tier.label} · ${sim.biome.name.toUpperCase()} · ${sim.config.mode.toUpperCase()}`;
  const titleEl = $('#v-title');
  titleEl.textContent = v;
  titleEl.dataset.v = v;
  $('#v-copy').textContent = VERDICT_COPY[v];

  $('#v-radar').textContent = snap.radarKmh !== null ? `${snap.radarKmh.toFixed(1)} km/h` : '—';
  $('#v-peak').textContent = `${snap.peakSpeedKmh.toFixed(1)} km/h`;

  if (sim.config.mode === 'braking') {
    $('#v-m3-label').textContent = 'CLIFF MARGIN';
    $('#v-m3').textContent = snap.stopMarginM !== null ? `${snap.stopMarginM.toFixed(1)} m` : 'OVERSHOT';
    $('#v-m4-label').textContent = 'PEAK ROTOR TEMP';
    $('#v-m4').textContent = `${Math.round(sim.peakRotorTempC)}°C`;
  } else {
    $('#v-m3-label').textContent = 'IMPACT ENERGY';
    $('#v-m3').textContent = snap.impactEnergyJ !== null ? `${(snap.impactEnergyJ / 1e6).toFixed(2)} MJ` : '—';
    $('#v-m4-label').textContent = 'TRAP RATING';
    $('#v-m4').textContent = `${(sim.tier.energyJ / 1e6).toFixed(2)} MJ`;
  }

  $('#v-meta').textContent = `${sim.spec.brand} ${sim.spec.name} · Seed ${sim.config.seed} · ${sim.conditions.tempC}°C ${sim.conditions.surface}`;
  $('#v-grace-note').hidden = !access.state.graceActive;
  $('#verdict').hidden = false;

  if (!isReplayRun) {
    access.completeActiveRun({
      vehicleId: sim.spec.id,
      seed: sim.config.seed,
      mode: sim.config.mode,
      tierId: sim.tier.id,
      biomeId: sim.biome.id,
      verdict: v,
      radarKmh: snap.radarKmh,
      impactEnergyJ: snap.impactEnergyJ,
      stopMarginM: snap.stopMarginM,
    });
  }
}

// ---------- HUD Telemetry Update ----------
function updateHud(snap: TelemetrySnapshot, timeScale: number) {
  $('#hud-speed').textContent = Math.round(snap.speedKmh).toString();
  $('#hud-rpm').textContent = Math.round(snap.rpm).toString();
  $('#hud-gear').textContent = snap.gear < 0 ? 'R' : snap.gear === 0 ? 'N' : String(snap.gear);
  $('#rpm-fill').style.width = `${Math.min(100, Math.max(4, (snap.rpm / snap.redlineRpm) * 100))}%`;

  const dist = snap.distanceToTrapM;
  if (selectedMode === 'braking' && snap.radarKmh !== null) {
    $('#hud-dist').textContent = dist > 0.4 ? `STOP IN ${dist.toFixed(0)} m` : 'WALL!';
  } else {
    $('#hud-dist').textContent = dist > 0.5 ? `${dist.toFixed(0)} m` : 'IMPACT';
  }

  $('#bar-thr').style.width = `${Math.round(snap.throttle * 100)}%`;
  $('#bar-brk').style.width = `${Math.round(snap.brake * 100)}%`;
  $('#bar-rot').style.width = `${Math.min(100, Math.round(((snap.rotorTempC - 40) / 1000) * 100))}%`;
  $('#val-rot').textContent = `${Math.round(snap.rotorTempC)}°C`;
  $('#val-lg').textContent = `${snap.longG >= 0 ? '+' : ''}${snap.longG.toFixed(1)}g`;
  $('#val-latg').textContent = `${snap.latG >= 0 ? '+' : ''}${snap.latG.toFixed(1)}g`;
  $('#val-aero').textContent = `${Math.round(snap.downforceN / 9.81)} kg`;

  // Assist indicator pills
  const pAbs = $('#pill-abs');
  pAbs.className = snap.absActive ? 'apill hot' : snap.absOn ? 'apill on' : 'apill';
  const pEsc = $('#pill-esc');
  pEsc.textContent = snap.assistMode === 'off' ? 'ESC:OFF' : snap.assistMode === 'sport' ? 'ESC:SPT' : 'ESC:STR';
  pEsc.className = snap.escActive || snap.tcsActive ? 'apill hot' : snap.assistMode !== 'off' ? 'apill on' : 'apill';
  $('#pill-air').className = snap.airBrakeDeploy > 0.2 || snap.chuteDeployed ? 'apill hot' : 'apill';
  $('#pill-air').textContent = snap.chuteDeployed ? 'CHUTE' : 'AIRBRK';
  $('#pill-drs').className = snap.boostActive ? 'apill hot' : 'apill';
  $('#pill-jake').className = snap.jakeActive ? 'apill hot' : input.jakeBrakeOn ? 'apill on' : 'apill';
  $('#pill-draft').className = snap.draftingFactor > 0.08 ? 'apill hot' : 'apill';

  const ratePill = $('#hud-rate-pill');
  if (timeScale < 0.85) {
    ratePill.hidden = false;
    ratePill.textContent = `${timeScale.toFixed(2)}× SLOW-MO`;
  } else {
    ratePill.hidden = true;
  }

  // Contextual Driving Alert Banner
  const alertEl = $('#hud-alert');
  let msg = '';
  if (selectedMode === 'braking' && snap.radarKmh !== null && snap.speedKmh > 10 && snap.impactTime === null) {
    msg = `RADAR ${snap.radarKmh.toFixed(0)} KM/H — BRAKE NOW! (${dist.toFixed(0)} m LEFT)`;
  } else if (snap.blownWheel >= 0) {
    msg = 'TIRE BLOWOUT — EXCEEDED SPEED RATING!';
  } else if (snap.onBlackIce) {
    msg = 'BLACK ICE — ZERO GRIP!';
  } else if (snap.hydroplaning > 0.25) {
    msg = 'HYDROPLANING — EASE THROTTLE!';
  } else if (snap.brakeFadeFactor < 0.72) {
    msg = `BRAKE FADE (${Math.round(snap.rotorTempC)}°C ROTORS)!`;
  } else if (snap.moose?.active && !snap.moose.hit && Math.abs(snap.moose.x - snap.chassisPos[0]) < 240) {
    msg = 'MOOSE ON HIGHWAY AHEAD!';
  } else if (snap.draftingFactor > 0.14) {
    msg = `SLIPSTREAM DRAFTING (-${Math.round(snap.draftingFactor * 100)}% DRAG)`;
  }
  alertEl.hidden = !msg;
  if (msg) alertEl.textContent = msg;
}

// ---------- Dynamic Camera Controller (Chase / Cockpit / Bumper / Broadcast / Garage Orbit) ----------
function updateCamera(realDt: number, snap: TelemetrySnapshot | null, timeS: number) {
  if (screen === 'garage' || !snap || !sim) {
    garageOrbitT += realDt;
    const cx = 16;
    const cz = ROAD_WIDTH * 0.16;
    const rad = Math.max(7.2, selectedVehicle.length * 1.15);
    const angle = garageOrbitT * 0.24 + 0.55;
    camera.fov = THREE.MathUtils.lerp(camera.fov, 46, 0.08);
    camera.updateProjectionMatrix();
    camera.position.set(cx + Math.cos(angle) * rad, 1.9 + selectedVehicle.height * 0.55 + Math.sin(garageOrbitT * 0.4) * 0.25, cz + Math.sin(angle) * rad);
    camera.lookAt(cx + 0.4, selectedVehicle.height * 0.55 + 0.2, cz);
    if (world) {
      world.sun.position.set(cx + 35, 55, cz + 25);
      world.sun.target.position.set(cx, 0, cz);
    }
    return;
  }

  const p = new THREE.Vector3(...snap.chassisPos);
  const q = new THREE.Quaternion(...snap.chassisQuat);
  const fwd = new THREE.Vector3(1, 0, 0).applyQuaternion(q);
  const up = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
  const spec = sim.spec;

  // Speed-scaled dynamic FOV (56 deg -> 84 deg at 600 km/h!)
  const targetFov = camMode === 'broadcast'
    ? 44
    : THREE.MathUtils.clamp(56 + (snap.speedKmh / 600) * 28 + (snap.boostActive ? 4 : 0), 54, 88);
  camera.fov = THREE.MathUtils.lerp(camera.fov, targetFov, 1 - Math.exp(-realDt * 6));
  camera.updateProjectionMatrix();

  // Subtle high-speed chassis/asphalt vibration micro-shake
  const shakeAmp = (Math.max(0, snap.speedKmh - 150) / 450) * 0.045 + (snap.onShoulder ? 0.06 : 0) + damageFlash * 0.22;
  const sx = Math.sin(timeS * 61) * shakeAmp;
  const sy = Math.cos(timeS * 73) * shakeAmp;

  const nearImpactBroadcast = (camMode === 'broadcast') || (snap.impactTime !== null && snap.t - snap.impactTime < 2.2);

  if (nearImpactBroadcast) {
    const bx = sim.getBarrierX();
    const tPos = new THREE.Vector3(bx - 19, 2.8, ROAD_WIDTH / 2 + 7.5);
    camPos.lerp(tPos, 1 - Math.exp(-realDt * 8));
    camLook.set(Math.min(p.x + 2, bx + 6), Math.max(0.8, p.y + 0.4), p.z);
  } else if (camMode === 'cockpit') {
    const eye = p.clone().addScaledVector(fwd, spec.length * 0.06).addScaledVector(up, spec.height * 0.42);
    camPos.copy(eye);
    camLook.copy(eye).addScaledVector(fwd, 32).addScaledVector(up, -0.35);
  } else if (camMode === 'bumper') {
    const nose = p.clone().addScaledVector(fwd, spec.length * 0.52).addScaledVector(up, -spec.height * 0.08);
    camPos.copy(nose);
    camLook.copy(nose).addScaledVector(fwd, 40);
  } else {
    // Dynamic Chase Cam: pulls back under acceleration, dives subtly under heavy braking!
    const distBack = Math.max(5.8, spec.length * 1.25) + THREE.MathUtils.clamp(snap.longG * 0.45, -0.8, 1.3);
    const heightUp = spec.height + 1.65;
    const tPos = p.clone().addScaledVector(fwd, -distBack).add(new THREE.Vector3(0, heightUp, 0));
    if (camPos.distanceToSquared(tPos) > 1600) camPos.copy(tPos);
    else camPos.lerp(tPos, 1 - Math.exp(-realDt * 18));
    camLook.copy(p).addScaledVector(fwd, 14).add(new THREE.Vector3(0, 0.45, 0));
  }

  camera.position.set(camPos.x + sx, camPos.y + sy, camPos.z);
  camera.lookAt(camLook);
}

// ---------- 1-Click Vertical 9:16 Clip Recorder (TikTok / Shorts / Reels) ----------
let clipRecording = false;
async function recordVerticalClip() {
  if (clipRecording || !sim) return;
  if (typeof MediaRecorder === 'undefined') {
    alert('MediaRecorder is not supported in this browser.');
    return;
  }
  const btn = $('#btn-clip');
  clipRecording = true;
  btn.textContent = 'Recording 9:16…';

  // Replay the last run while recording canvas stream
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
    btn.textContent = 'Record 9:16 Clip';
    const blob = new Blob(chunks, { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `trap300-${selectedVehicle.id}-${currentSeed}.webm`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  };
  rec.start();
  // Stop automatically when verdict shows or max 12s
  const stopCheck = window.setInterval(() => {
    if (screen !== 'driving') {
      clearInterval(stopCheck);
      if (rec.state === 'recording') rec.stop();
    }
  }, 300);
  setTimeout(() => {
    clearInterval(stopCheck);
    if (rec.state === 'recording') rec.stop();
  }, 14000);
}

// ---------- Modals Wiring (Master Account & Upgrade) ----------
function syncMasterModalView() {
  const isM = access.isMaster();
  $('#master-login-view').hidden = isM;
  $('#master-active-view').hidden = !isM;
  if (isM) {
    $('#master-status-text').textContent = access.state.devBypass
      ? 'LOCAL DEV AUTO-UNLOCK ACTIVE · FULL MASTER SANDBOX'
      : 'MASTER ACCOUNT AUTHENTICATED · ALL FEATURES UNLOCKED';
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

// ---------- Event Listeners ----------
function bindEvents() {
  window.addEventListener('resize', () => pipeline.resize(window.innerWidth, window.innerHeight, camera));

  // Category filter tabs
  document.querySelectorAll<HTMLButtonElement>('#cat-tabs .cat-tab').forEach((tab) => {
    tab.onclick = () => {
      selectedCategory = (tab.dataset.cat as VehicleCategory | 'all') ?? 'all';
      document.querySelectorAll('#cat-tabs .cat-tab').forEach((t) => t.classList.toggle('active', t === tab));
      renderVehicleList();
    };
  });

  // Game Mode selector
  document.querySelectorAll<HTMLButtonElement>('#mode-select .seg').forEach((btn) => {
    btn.onclick = () => {
      selectedMode = (btn.dataset.mode as GameMode) ?? 'breakthrough';
      document.querySelectorAll('#mode-select .seg').forEach((b) => b.classList.toggle('active', b === btn));
      syncTierLockUI();
      rebuildShowroomWorld();
    };
  });

  // Speed Trap Tier selector (200 / 300 / 400 / 500 / 600)
  document.querySelectorAll<HTMLButtonElement>('#tier-select .tier-btn').forEach((btn) => {
    btn.onclick = () => {
      const tid = Number(btn.dataset.tier) as TrapTierId;
      if (!isTierAccessible(tid)) {
        openUpgradeModal(`Upgrade to unlock TRAP ${tid} (${tid} km/h high-speed barrier tier).`);
        return;
      }
      selectedTier = tid;
      updateSpotlightUI();
      rebuildShowroomWorld();
    };
  });

  // Tuning Lab toggles & sliders
  $('#btn-toggle-tune').onclick = () => {
    const p = $('#tuning-panel');
    p.hidden = !p.hidden;
    $('#btn-toggle-tune').textContent = p.hidden ? 'TUNING LAB' : 'HIDE TUNING';
  };
  $('#btn-tune-reset').onclick = () => {
    tuning = defaultTuningFor(selectedVehicle);
    syncTuningInputs();
    rebuildShowroomVehicle();
  };

  const onTuneChange = () => {
    tuning = {
      powerStage: $<HTMLSelectElement>('#tune-power').value as PowerStageId,
      tireCompound: $<HTMLSelectElement>('#tune-tires').value as TireCompoundId,
      brakeKit: $<HTMLSelectElement>('#tune-brakes').value as BrakeKitId,
      aeroKit: $<HTMLSelectElement>('#tune-aero').value as AeroKitId,
      ballastKg: Number($<HTMLInputElement>('#tune-ballast').value),
      brakeBias: Number($<HTMLInputElement>('#tune-bias').value) / 100,
      ecmDelete: $<HTMLInputElement>('#tune-ecm').checked,
      transmission: $<HTMLInputElement>('#tune-manual').checked ? 'manual' : 'auto',
      bTrainLoad: $<HTMLInputElement>('#tune-btrain').checked,
    };
    $('#tune-ballast-val').textContent = `${tuning.ballastKg >= 0 ? '+' : ''}${tuning.ballastKg} kg`;
    $('#tune-bias-val').textContent = `${Math.round(tuning.brakeBias * 100)}%`;
    rebuildShowroomVehicle();
  };
  ['#tune-power', '#tune-tires', '#tune-brakes', '#tune-aero', '#tune-ballast', '#tune-bias', '#tune-ecm', '#tune-manual', '#tune-btrain'].forEach((s) => {
    $(s).addEventListener('input', onTuneChange);
    $(s).addEventListener('change', onTuneChange);
  });

  // Launch & Daily Canadian Challenge
  $('#btn-launch').onclick = () => launchRun(randomSeed());
  $('#btn-daily').onclick = () => {
    // Deterministic daily seed from UTC YYYYMMDD
    const d = new Date();
    const dailySeed = (d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate()) >>> 0;
    selectedBiome = BIOME_LIST[dailySeed % BIOME_LIST.length].id;
    selectedTier = 300;
    selectedMode = 'corridor';
    renderBiomeList();
    syncTierLockUI();
    launchRun(dailySeed);
  };

  // Top bar utilities
  $('#btn-quality').onclick = () => {
    const order: QualityTier[] = ['low', 'medium', 'high', 'ultra'];
    const next = order[(order.indexOf(qualityTier) + 1) % order.length];
    applyQuality(next);
    if (screen === 'garage') rebuildShowroomWorld();
  };
  $('#btn-audio').onclick = () => {
    audio.setMuted(!audio.muted);
    $('#btn-audio').textContent = audio.muted ? 'SFX: OFF' : 'SFX: ON';
  };
  $('#btn-access-pill').onclick = () => {
    if (!access.state.paywallEnabled && !access.state.previewFreeMode) {
      openMasterModal();
    } else if (access.isMaster() && !access.state.previewFreeMode) {
      openMasterModal();
    } else {
      openUpgradeModal();
    }
  };
  $('#btn-master-trigger').onclick = openMasterModal;
  $('#btn-hud-garage').onclick = returnToGarage;

  // Verdict actions
  $('#btn-again').onclick = () => launchRun(randomSeed());
  $('#btn-replay').onclick = () => launchRun(currentSeed, lastInputLog.length ? lastInputLog : undefined);
  $('#btn-clip').onclick = recordVerticalClip;
  $('#btn-verdict-garage').onclick = returnToGarage;
  $('#btn-share').onclick = async () => {
    await navigator.clipboard.writeText(location.href).catch(() => {});
    $('#btn-share').textContent = 'Seed Link Copied!';
    setTimeout(() => ($('#btn-share').textContent = 'Copy Seed Link'), 1800);
  };

  // Master Modal events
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
  $<HTMLSelectElement>('#master-force-surface').onchange = (e) => {
    const val = (e.target as HTMLSelectElement).value;
    forcedSurface = val ? (val as Surface) : undefined;
  };
  $('#btn-master-open-upgrade').onclick = () => {
    $('#master-modal').hidden = true;
    openUpgradeModal();
  };
  $('#btn-master-logout').onclick = async () => {
    await access.logout();
    syncMasterModalView();
  };

  // Upgrade Modal events (Paddle hosted redirect)
  $('#btn-upgrade-close').onclick = () => ($('#upgrade-modal').hidden = true);
  document.querySelectorAll<HTMLButtonElement>('.btn-checkout').forEach((btn) => {
    btn.onclick = async () => {
      const plan = btn.dataset.plan as 'pro_monthly' | 'pro_annual' | 'founder_forever';
      const res = await access.startCheckout(plan);
      if (res.url) {
        window.location.assign(res.url);
      } else {
        const err = $('#upgrade-err');
        err.textContent = res.error ?? 'Checkout not yet wired.';
        err.hidden = false;
      }
    };
  });

  // Live Keyboard Hotkeys
  input.onCameraCycle = () => {
    camMode = CAM_ORDER[(CAM_ORDER.indexOf(camMode) + 1) % CAM_ORDER.length];
    updateCamPill();
  };
  input.onReset = () => {
    if (screen === 'driving' || screen === 'verdict') launchRun(currentSeed);
  };
  input.onSlowMoToggle = () => {
    if (screen === 'driving') manualSlowMo = !manualSlowMo;
  };
  input.onTransmissionToggle = () => {
    tuning.transmission = tuning.transmission === 'auto' ? 'manual' : 'auto';
    syncTuningInputs();
  };
  input.onHelpToggle = () => {
    const kh = $('#hud-keys');
    kh.hidden = !kh.hidden;
  };
  input.onMasterShortcut = openMasterModal;
}

// ---------- Main Real-Time 60 FPS Render + 240 Hz Fixed Jolt Loop ----------
let lastNow = performance.now();
function frameLoop(now: number) {
  requestAnimationFrame(frameLoop);
  const realDt = Math.min(0.05, Math.max(0.001, (now - lastNow) / 1000));
  lastNow = now;
  const timeS = now * 0.001;

  // Automatic FPS Watchdog (protects low-end laptops/phones from stuttering)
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
    // Cinematic auto-slow-mo right at barrier impact!
    let timeScale = manualSlowMo ? 0.2 : 1.0;
    if (autoSlowTimer > 0) {
      autoSlowTimer = Math.max(0, autoSlowTimer - realDt);
      timeScale = Math.min(timeScale, 0.16);
    }

    accumulator = Math.min(0.08, accumulator + realDt * timeScale);
    const raw = input.poll();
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

      // Radar Gantry Flash & Audio Ping
      if (!radarFlashed && snap.radarKmh !== null) {
        radarFlashed = true;
        const clocked = snap.radarKmh >= sim.tier.targetKmh;
        world.setRadarDisplay('CLOCKED KM/H', snap.radarKmh.toFixed(0), clocked ? '#ef4444' : '#ffb000');
        audio.playRadarPing(clocked);
      }
      world.radarLight.intensity = radarFlashed && snap.radarTime !== null && snap.t - snap.radarTime < 0.35 ? 550 : 0;

      // Barrier Impact Slow-Mo, Audio Crunch, Rumble & Adrenaline Flash
      if (!impactAudioPlayed && snap.impactTime !== null) {
        impactAudioPlayed = true;
        autoSlowTimer = 1.65;
        damageFlash = 1.0;
        audio.playCrash((snap.impactEnergyJ ?? 2e6) / 1e6, snap.brokeBarrier);
        input.triggerRumble(1.0, 0.9, 320);
      } else if (snap.absActive || snap.onShoulder || snap.blownWheel >= 0) {
        input.triggerRumble(snap.blownWheel >= 0 ? 0.6 : 0.15, snap.absActive ? 0.45 : 0.3, 60);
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

  // Check URL deep-link (?v=...&b=...&t=...&m=...&s=...) or /master route
  const params = new URLSearchParams(location.search);
  const vParam = vehicleById(params.get('v') ?? '');
  const bParam = params.get('b') as BiomeId | null;
  const tParam = Number(params.get('t')) as TrapTierId;
  const mParam = params.get('m') as GameMode | null;
  const sParam = Number(params.get('s'));

  if (vParam) {
    selectedVehicle = vParam;
    tuning = defaultTuningFor(vParam);
  }
  if (bParam && bParam in BIOMES) selectedBiome = bParam;
  if (tParam in TRAP_TIERS) selectedTier = tParam;
  if (mParam && ['breakthrough', 'braking', 'corridor', 'classic'].includes(mParam)) selectedMode = mParam;

  syncTuningInputs();
  renderVehicleList();
  renderBiomeList();
  rebuildShowroomWorld();
  requestAnimationFrame(frameLoop);

  if (location.pathname === '/master') {
    openMasterModal();
  } else if (vParam && Number.isFinite(sParam) && params.get('s')) {
    launchRun(sParam >>> 0);
  }

  // Expose telemetry/test handle for automated QA
  (window as unknown as { trap300: object }).trap300 = {
    VEHICLES,
    BIOMES,
    TRAP_TIERS,
    launchRun,
    returnToGarage,
    getSnapshot: () => latestSnap,
    getAccess: () => access.state,
  };
})();
