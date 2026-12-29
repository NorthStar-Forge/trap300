// Procedural Web Audio Synthesizer driven live by v3 Jolt Telemetry.
// Synthesizes:
// - Screaming multi-gear auto-launch ICE / V8 / V12 / Diesel / EV / Hybrid-Turbine engines
// - High-speed v^2 aerodynamic wind rush & airbrake/chute roar
// - Tactile [SPACEBAR] braking audio cues:
//   * Taut optimal threshold tire scrub (960 Hz) so you can HEAR peak grip
//   * Violent locked-wheel tire screech (1,540 Hz) when wheels lock up!
//   * Rapid 16 Hz ABS solenoid pulse chatter when ABS intervenes
//   * Pneumatic air-brake pressure hiss on the 36.3t Heavy Freight Rig!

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
      this.masterGain.gain.value = this.muted ? 0 : 0.36;
      this.masterGain.connect(this.ctx.destination);

      const sr = this.ctx.sampleRate;
      this.noiseBuf = this.ctx.createBuffer(1, sr * 2, sr);
      const data = this.noiseBuf.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;

      this.engFilter = this.ctx.createBiquadFilter();
      this.engFilter.type = 'lowpass';
      this.engFilter.frequency.value = 340;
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

      // Wind rush
      const windSrc = this.ctx.createBufferSource();
      windSrc.buffer = this.noiseBuf;
      windSrc.loop = true;
      this.windFilter = this.ctx.createBiquadFilter();
      this.windFilter.type = 'bandpass';
      this.windFilter.frequency.value = 420;
      this.windFilter.Q.value = 0.7;
      this.windGain = this.ctx.createGain();
      this.windGain.gain.value = 0.0001;
      windSrc.connect(this.windFilter);
      this.windFilter.connect(this.windGain);
      this.windGain.connect(this.masterGain);
      windSrc.start();

      // Tire threshold scrub & lockup screech
      const tireSrc = this.ctx.createBufferSource();
      tireSrc.buffer = this.noiseBuf;
      tireSrc.loop = true;
      this.tireFilter = this.ctx.createBiquadFilter();
      this.tireFilter.type = 'bandpass';
      this.tireFilter.frequency.value = 1100;
      this.tireFilter.Q.value = 5.2;
      this.tireGain = this.ctx.createGain();
      this.tireGain.gain.value = 0.0001;
      tireSrc.connect(this.tireFilter);
      this.tireFilter.connect(this.tireGain);
      this.tireGain.connect(this.masterGain);
      tireSrc.start();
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
      this.engOsc1.type = 'sawtooth';
      this.engOsc2.type = 'sine';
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
      this.masterGain.gain.setTargetAtTime(m ? 0 : 0.36, this.ctx.currentTime, 0.04);
    }
  }

  silence() {
    if (!this.ctx || !this.engGain || !this.windGain || !this.tireGain) return;
    const t = this.ctx.currentTime;
    this.engGain.gain.setTargetAtTime(0.0001, t, 0.08);
    this.windGain.gain.setTargetAtTime(0.0001, t, 0.08);
    this.tireGain.gain.setTargetAtTime(0.0001, t, 0.08);
  }

  update(snap: TelemetrySnapshot, timeScale: number) {
    if (!this.ctx || this.muted || !this.engOsc1 || !this.engOsc2 || !this.engGain || !this.engFilter) return;
    const t = this.ctx.currentTime;
    const pitchScale = clamp(timeScale, 0.25, 1.4);
    const rpmNorm = clamp(snap.rpm / Math.max(1000, snap.redlineRpm), 0.08, 1.05);
    const speedNorm = clamp(snap.speedKmh / 420, 0, 1.4);

    let f1 = 48 + rpmNorm * 215;
    let f2 = f1 * 1.5;
    let cutoff = 280 + rpmNorm * 1650 + snap.throttle * 1100;
    let vol = 0.08 + snap.throttle * 0.16;

    if (this.powertrain === 'ev') {
      f1 = 210 + speedNorm * 1400;
      f2 = f1 * 2.01;
      cutoff = 2500;
      vol = 0.04 + speedNorm * 0.11 + snap.throttle * 0.05;
    } else if (this.powertrain === 'diesel') {
      f1 = 30 + rpmNorm * 92;
      f2 = f1 * 0.5;
      cutoff = 200 + rpmNorm * 580;
      vol = 0.12 + snap.throttle * 0.16;
    } else if (this.powertrain === 'jet') {
      f1 = 340 + speedNorm * 980 + snap.throttle * 440;
      f2 = 85 + rpmNorm * 210;
      cutoff = 1800 + snap.throttle * 2600;
      vol = 0.12 + snap.throttle * 0.2;
    }

    this.engOsc1.frequency.setTargetAtTime(f1 * pitchScale, t, 0.025);
    this.engOsc2.frequency.setTargetAtTime(f2 * pitchScale, t, 0.025);
    this.engFilter.frequency.setTargetAtTime(cutoff * pitchScale, t, 0.035);
    this.engGain.gain.setTargetAtTime(vol, t, 0.035);

    // High-speed aerodynamic wind & airbrake/chute roar
    if (this.windGain && this.windFilter) {
      const wGain = clamp(
        speedNorm * speedNorm * 0.38 + (snap.chuteDeployed ? 0.25 : 0) + snap.airBrakeDeploy * 0.12,
        0.0001,
        0.54,
      );
      this.windGain.gain.setTargetAtTime(wGain, t, 0.045);
      this.windFilter.frequency.setTargetAtTime((260 + speedNorm * 1450) * pitchScale, t, 0.05);
    }

    // Distinct tactile tire audio for Optimal Threshold vs Full Wheel Lockup vs ABS Chatter!
    if (this.tireGain && this.tireFilter) {
      const locked = snap.wheelsLocked[0];
      let squeal = 0.0001;
      let freq = 1050;

      if (snap.speedKmh > 10 && snap.impactTime === null) {
        if (snap.blownWheel >= 0) {
          squeal = 0.32;
          freq = 580;
        } else if (locked) {
          // Loud unmistakable locked-wheel rubber howl -> tells player to ease Spacebar!
          squeal = 0.34;
          freq = 1520;
        } else if (snap.absActive) {
          // Rapid 16 Hz ABS solenoid pulse
          const pulse = Math.sin(snap.t * 102) > 0 ? 1.0 : 0.25;
          squeal = 0.21 * pulse;
          freq = 1180;
        } else if (snap.brakeStatus === 'AIR_LAG') {
          // Pneumatic air hiss building pressure!
          squeal = 0.16;
          freq = 2800;
        } else if (snap.brakeStatus === 'OPTIMAL') {
          // Taut peak-grip rubber scrub -> rewarding audio feedback!
          squeal = 0.13;
          freq = 940;
        } else if (snap.effectiveBrake > 0.35) {
          squeal = 0.06 * snap.effectiveBrake;
          freq = 860;
        }
      }
      this.tireGain.gain.setTargetAtTime(squeal, t, 0.025);
      this.tireFilter.frequency.setTargetAtTime(freq * pitchScale, t, 0.03);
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
    g.gain.setValueAtTime(0.3, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(t);
    osc.stop(t + 0.24);
  }

  playStopSuccess(isSRank: boolean) {
    if (!this.ctx || this.muted || !this.masterGain) return;
    const t = this.ctx.currentTime;
    const notes = isSRank ? [523.25, 659.25, 783.99, 1046.5] : [440, 554.37, 659.25];
    notes.forEach((freq, i) => {
      if (!this.ctx || !this.masterGain) return;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, t + i * 0.07);
      g.gain.setValueAtTime(0.18, t + i * 0.07);
      g.gain.exponentialRampToValueAtTime(0.001, t + i * 0.07 + 0.28);
      osc.connect(g);
      g.connect(this.masterGain);
      osc.start(t + i * 0.07);
      osc.stop(t + i * 0.07 + 0.3);
    });
  }

  playCrash(energyMJ: number, broke: boolean) {
    if (!this.ctx || this.muted || !this.masterGain || !this.noiseBuf) return;
    const t = this.ctx.currentTime;
    const scale = clamp(energyMJ / 6.0, 0.45, 1.4);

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
