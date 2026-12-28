// Procedural Web Audio Synthesizer driven live by Jolt telemetry.
// Synthesizes ICE/Diesel/EV/Jet engines, Jake Brake bark, wind rush, tire scrub,
// shoulder rumble strips, radar strobe ping, and kinetic-energy barrier crashes.

import type { TelemetrySnapshot } from '../sim/joltSim.ts';
import type { PowertrainKind } from '../sim/vehicles.ts';
import { clamp } from '../sim/math.ts';

export class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private engOsc1: OscillatorNode | null = null;
  private engOsc2: OscillatorNode | null = null;
  private engGain: GainNode | null = null;
  private engFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private tireGain: GainNode | null = null;
  private tireFilter: BiquadFilterNode | null = null;
  private rumbleOsc: OscillatorNode | null = null;
  private rumbleGain: GainNode | null = null;
  private noiseBuf: AudioBuffer | null = null;
  muted = false;
  private powertrain: PowertrainKind = 'ice';

  init(powertrain: PowertrainKind) {
    this.powertrain = powertrain;
    if (typeof window === 'undefined') return;
    if (!this.ctx) {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : 0.34;
      this.masterGain.connect(this.ctx.destination);

      // Shared white-noise buffer
      const sr = this.ctx.sampleRate;
      this.noiseBuf = this.ctx.createBuffer(1, sr * 2, sr);
      const data = this.noiseBuf.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;

      // Engine synth
      this.engFilter = this.ctx.createBiquadFilter();
      this.engFilter.type = 'lowpass';
      this.engFilter.frequency.value = 320;
      this.engGain = this.ctx.createGain();
      this.engGain.gain.value = 0.001;
      this.engFilter.connect(this.engGain);
      this.engGain.connect(this.masterGain);

      this.engOsc1 = this.ctx.createOscillator();
      this.engOsc2 = this.ctx.createOscillator();
      this.engOsc1.connect(this.engFilter);
      this.engOsc2.connect(this.engFilter);
      this.engOsc1.start();
      this.engOsc2.start();

      // Wind rush noise
      const windSrc = this.ctx.createBufferSource();
      windSrc.buffer = this.noiseBuf;
      windSrc.loop = true;
      this.windFilter = this.ctx.createBiquadFilter();
      this.windFilter.type = 'bandpass';
      this.windFilter.frequency.value = 400;
      this.windFilter.Q.value = 0.7;
      this.windGain = this.ctx.createGain();
      this.windGain.gain.value = 0.0001;
      windSrc.connect(this.windFilter);
      this.windFilter.connect(this.windGain);
      this.windGain.connect(this.masterGain);
      windSrc.start();

      // Tire screech / scrub noise
      const tireSrc = this.ctx.createBufferSource();
      tireSrc.buffer = this.noiseBuf;
      tireSrc.loop = true;
      this.tireFilter = this.ctx.createBiquadFilter();
      this.tireFilter.type = 'bandpass';
      this.tireFilter.frequency.value = 1100;
      this.tireFilter.Q.value = 4.5;
      this.tireGain = this.ctx.createGain();
      this.tireGain.gain.value = 0.0001;
      tireSrc.connect(this.tireFilter);
      this.tireFilter.connect(this.tireGain);
      this.tireGain.connect(this.masterGain);
      tireSrc.start();

      // Shoulder milled rumble strip buzz
      this.rumbleOsc = this.ctx.createOscillator();
      this.rumbleOsc.type = 'triangle';
      this.rumbleOsc.frequency.value = 48;
      this.rumbleGain = this.ctx.createGain();
      this.rumbleGain.gain.value = 0.0001;
      this.rumbleOsc.connect(this.rumbleGain);
      this.rumbleGain.connect(this.masterGain);
      this.rumbleOsc.start();
    }

    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    this.configurePowertrain(powertrain);
  }

  configurePowertrain(pt: PowertrainKind) {
    this.powertrain = pt;
    if (!this.engOsc1 || !this.engOsc2) return;
    if (pt === 'ev') {
      this.engOsc1.type = 'sine';
      this.engOsc2.type = 'triangle';
    } else if (pt === 'jet') {
      this.engOsc1.type = 'sine';
      this.engOsc2.type = 'sawtooth';
    } else if (pt === 'diesel') {
      this.engOsc1.type = 'sawtooth';
      this.engOsc2.type = 'square';
    } else {
      this.engOsc1.type = 'sawtooth';
      this.engOsc2.type = 'triangle';
    }
  }

  setMuted(m: boolean) {
    this.muted = m;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(m ? 0 : 0.34, this.ctx.currentTime, 0.04);
    }
  }

  silence() {
    if (!this.ctx || !this.engGain || !this.windGain || !this.tireGain || !this.rumbleGain) return;
    const t = this.ctx.currentTime;
    this.engGain.gain.setTargetAtTime(0.0001, t, 0.08);
    this.windGain.gain.setTargetAtTime(0.0001, t, 0.08);
    this.tireGain.gain.setTargetAtTime(0.0001, t, 0.08);
    this.rumbleGain.gain.setTargetAtTime(0.0001, t, 0.08);
  }

  update(snap: TelemetrySnapshot, timeScale: number) {
    if (!this.ctx || this.muted || !this.engOsc1 || !this.engOsc2 || !this.engGain || !this.engFilter) return;
    const t = this.ctx.currentTime;
    const pitchScale = clamp(timeScale, 0.25, 1.4);
    const rpmNorm = clamp(snap.rpm / Math.max(1000, snap.redlineRpm), 0.08, 1.05);
    const speedNorm = clamp(snap.speedKmh / 500, 0, 1.3);

    let f1 = 42 + rpmNorm * 185;
    let f2 = f1 * 1.5;
    let cutoff = 260 + rpmNorm * 1400 + snap.throttle * 900;
    let vol = 0.09 + snap.throttle * 0.14;

    if (this.powertrain === 'ev') {
      f1 = 180 + speedNorm * 1450;
      f2 = f1 * 2.02;
      cutoff = 2400;
      vol = 0.03 + speedNorm * 0.1 + snap.throttle * 0.04;
    } else if (this.powertrain === 'diesel') {
      f1 = 28 + rpmNorm * 88;
      f2 = f1 * 0.5;
      cutoff = 180 + rpmNorm * 520;
      if (snap.jakeActive) {
        // Iconic staccato Jacobs Jake Brake exhaust bark!
        const pulse = Math.sin(snap.t * 48) > 0 ? 1.4 : 0.45;
        vol = 0.22 * pulse;
        cutoff = 620;
      }
    } else if (this.powertrain === 'jet') {
      f1 = 360 + speedNorm * 950 + snap.throttle * 420;
      f2 = 75 + snap.throttle * 140;
      cutoff = 1600 + snap.throttle * 2600;
      vol = 0.12 + snap.throttle * 0.2;
    }

    this.engOsc1.frequency.setTargetAtTime(f1 * pitchScale, t, 0.03);
    this.engOsc2.frequency.setTargetAtTime(f2 * pitchScale, t, 0.03);
    this.engFilter.frequency.setTargetAtTime(cutoff * pitchScale, t, 0.04);
    this.engGain.gain.setTargetAtTime(vol, t, 0.04);

    // High-speed wind rush (v^2 scaling!)
    if (this.windGain && this.windFilter) {
      const wGain = clamp(speedNorm * speedNorm * 0.42 + (snap.chuteDeployed ? 0.22 : 0) + snap.airBrakeDeploy * 0.1, 0.0001, 0.52);
      this.windGain.gain.setTargetAtTime(wGain, t, 0.05);
      this.windFilter.frequency.setTargetAtTime((240 + speedNorm * 1400) * pitchScale, t, 0.06);
    }

    // Tire scrub / braking squeal
    if (this.tireGain && this.tireFilter) {
      const slipPeak = Math.max(...snap.wheelSlip, 0);
      const squeal = snap.speedKmh > 18 && (snap.brake > 0.65 || snap.handbrake > 0.5 || slipPeak > 0.35 || snap.blownWheel >= 0)
        ? clamp((snap.handbrake * 0.26) + (snap.brake * (snap.absActive ? 0.14 : 0.28)) + (snap.blownWheel >= 0 ? 0.25 : 0), 0, 0.32)
        : 0.0001;
      this.tireGain.gain.setTargetAtTime(squeal, t, 0.04);
      this.tireFilter.frequency.setTargetAtTime((snap.blownWheel >= 0 ? 640 : 1280) * pitchScale, t, 0.05);
    }

    // Milled highway shoulder rumble strip
    if (this.rumbleGain && this.rumbleOsc) {
      const rOn = snap.onShoulder && snap.speedKmh > 20;
      this.rumbleGain.gain.setTargetAtTime(rOn ? 0.22 : 0.0001, t, 0.02);
      this.rumbleOsc.frequency.setTargetAtTime(clamp(32 + snap.speedKmh * 0.32, 30, 140), t, 0.03);
    }
  }

  playRadarPing(clocked: boolean) {
    if (!this.ctx || this.muted || !this.masterGain) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(clocked ? 1320 : 780, t);
    osc.frequency.exponentialRampToValueAtTime(clocked ? 1760 : 520, t + 0.14);
    g.gain.setValueAtTime(0.28, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(t);
    osc.stop(t + 0.24);
  }

  playCrash(energyMJ: number, broke: boolean) {
    if (!this.ctx || this.muted || !this.masterGain || !this.noiseBuf) return;
    const t = this.ctx.currentTime;
    const scale = clamp(energyMJ / 6.0, 0.45, 1.4);

    // Sub-bass kinetic thud
    const sub = this.ctx.createOscillator();
    const subG = this.ctx.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(broke ? 115 : 88, t);
    sub.frequency.exponentialRampToValueAtTime(24, t + 0.55);
    subG.gain.setValueAtTime(0.75 * scale, t);
    subG.gain.exponentialRampToValueAtTime(0.001, t + 0.65);
    sub.connect(subG);
    subG.connect(this.masterGain);
    sub.start(t);
    sub.stop(t + 0.7);

    // Concrete shatter / metal crunch noise burst
    const n = this.ctx.createBufferSource();
    n.buffer = this.noiseBuf;
    const f = this.ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.setValueAtTime(broke ? 2800 : 1600, t);
    f.frequency.exponentialRampToValueAtTime(220, t + 1.1);
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(0.65 * scale, t);
    ng.gain.exponentialRampToValueAtTime(0.001, t + 1.15);
    n.connect(f);
    f.connect(ng);
    ng.connect(this.masterGain);
    n.start(t);
    n.stop(t + 1.2);
  }
}
