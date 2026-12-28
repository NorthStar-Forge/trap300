// 4-Stage Deterministic Keyboard & Web Gamepad Input Shaper.
// Makes binary W/A/S/D + Space driving feel Forza/BeamNG-smooth from 0 to 600 km/h,
// and keeps fixed-timestep inputs 100% deterministic for compact replays.

import { clamp, moveToward, sign } from './math.ts';

export type AssistMode = 'street' | 'sport' | 'off';

export interface RawControls {
  throttle: number; // 0..1
  brake: number; // 0..1
  steer: number; // -1 (left) .. +1 (right)
  handbrake: boolean;
  boost: boolean; // Shift: DRS / NOS / Jet Afterburner
  jakeBrake: boolean; // J: Semi Jake brake or manual airbrake
  shiftUpEdge: boolean;
  shiftDownEdge: boolean;
  absOn: boolean;
  assistMode: AssistMode;
  isAnalog: boolean;
}

export interface ShapedControls {
  throttle: number;
  brake: number;
  steer: number; // -1..+1 normalized to maxSteerAngle
  handbrake: number; // 0..1
  boost: boolean;
  jakeBrake: boolean;
  absOn: boolean;
  assistMode: AssistMode;
}

export class InputShaper {
  private steerState = 0;
  private throttleState = 0;
  private brakeState = 0;

  reset() {
    this.steerState = 0;
    this.throttleState = 0;
    this.brakeState = 0;
  }

  /**
   * Run strictly inside the 240 Hz fixed simulation loop so keyboard/gamepad replays
   * stay bit-identical across machines.
   */
  step(raw: RawControls, speedMs: number, sideslipRad: number, dt: number): ShapedControls {
    // Stage 1: Speed-sensitive max steering lock (prevents 300-600 km/h snap-spins)
    // 0 km/h -> 1.0, 100 km/h -> 0.42, 300 km/h -> 0.11, 600 km/h -> 0.045
    const vNorm = speedMs / 24;
    const speedLock = clamp(1 / (1 + vNorm * vNorm * 0.55), 0.045, 1.0);

    // Stage 2: Asymmetric progressive ramp rates (smooth turn-in, snappy return & countersteer)
    if (raw.isAnalog) {
      // Non-linear center precision curve for gamepad stick
      const s = sign(raw.steer);
      const mag = Math.abs(raw.steer);
      const curved = s * (mag * mag * 0.65 + mag * 0.35);
      this.steerState = moveToward(this.steerState, curved * speedLock, 12 * dt);
    } else {
      const target = raw.steer * speedLock;
      const isReturning = raw.steer === 0;
      const isCounter = raw.steer !== 0 && sign(raw.steer) !== sign(this.steerState) && Math.abs(this.steerState) > 0.02;
      const speedDamp = 1 / (1 + speedMs * 0.015);
      const rate = isCounter ? 7.8 : isReturning ? 5.8 : 3.4 * speedDamp;
      this.steerState = moveToward(this.steerState, target, rate * dt);
    }

    // Stage 3: Slip-angle-aware countersteer stability assist (lets keyboard players catch slides!)
    const assistGain = raw.assistMode === 'off' ? 0 : raw.assistMode === 'sport' ? 0.32 : 0.62;
    const autoCounter = speedMs > 8 ? clamp(-sideslipRad * assistGain, -0.42, 0.42) : 0;
    const finalSteer = clamp(this.steerState + autoCounter, -1, 1);

    // Stage 4: Progressive throttle & brake modulation (prevents instant lockup on tap)
    if (raw.isAnalog) {
      this.throttleState = raw.throttle;
      this.brakeState = raw.brake;
    } else {
      const thrRate = raw.throttle > this.throttleState ? 5.5 : 10.0;
      this.throttleState = moveToward(this.throttleState, raw.throttle, thrRate * dt);
      // Brake ramps quickly to 0.85, then eases to 1.0 so tapping S threshold-brakes cleanly
      const brkRate = raw.brake > this.brakeState ? (this.brakeState < 0.82 ? 6.5 : 1.8) : 12.0;
      this.brakeState = moveToward(this.brakeState, raw.brake, brkRate * dt);
    }

    return {
      throttle: clamp(this.throttleState, 0, 1),
      brake: clamp(this.brakeState, 0, 1),
      steer: finalSteer,
      handbrake: raw.handbrake ? 1 : 0,
      boost: raw.boost,
      jakeBrake: raw.jakeBrake,
      absOn: raw.absOn,
      assistMode: raw.assistMode,
    };
  }
}

export class LiveInputController {
  private keys = new Set<string>();
  absOn = true;
  assistMode: AssistMode = 'street';
  jakeBrakeOn = false;
  private pendingShiftUp = false;
  private pendingShiftDown = false;
  onCameraCycle?: () => void;
  onReset?: () => void;
  onSlowMoToggle?: () => void;
  onTransmissionToggle?: () => void;
  onHelpToggle?: () => void;
  onMasterShortcut?: () => void;
  private attached = false;
  private prevPadButtons: boolean[] = [];

  attach() {
    if (this.attached || typeof window === 'undefined') return;
    this.attached = true;
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
  }

  detach() {
    if (!this.attached || typeof window === 'undefined') return;
    this.attached = false;
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
  }

  private isTyping(e: KeyboardEvent): boolean {
    const tag = (e.target as HTMLElement | null)?.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  }

  private onKeyDown = (e: KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.code === 'KeyM') {
      e.preventDefault();
      this.onMasterShortcut?.();
      return;
    }
    if (this.isTyping(e)) return;
    const code = e.code;
    if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(code)) {
      e.preventDefault();
    }
    if (!e.repeat) {
      if (code === 'KeyB') this.absOn = !this.absOn;
      else if (code === 'KeyN') {
        this.assistMode = this.assistMode === 'street' ? 'sport' : this.assistMode === 'sport' ? 'off' : 'street';
      } else if (code === 'KeyJ') this.jakeBrakeOn = !this.jakeBrakeOn;
      else if (code === 'KeyE') this.pendingShiftUp = true;
      else if (code === 'KeyQ') this.pendingShiftDown = true;
      else if (code === 'KeyC') this.onCameraCycle?.();
      else if (code === 'KeyR') this.onReset?.();
      else if (code === 'KeyT') this.onSlowMoToggle?.();
      else if (code === 'KeyM') this.onTransmissionToggle?.();
      else if (code === 'KeyH') this.onHelpToggle?.();
    }
    this.keys.add(code);
  };

  private onKeyUp = (e: KeyboardEvent) => {
    this.keys.delete(e.code);
  };

  private onBlur = () => {
    this.keys.clear();
  };

  poll(): RawControls {
    let throttle = this.keys.has('KeyW') || this.keys.has('ArrowUp') ? 1 : 0;
    let brake = this.keys.has('KeyS') || this.keys.has('ArrowDown') ? 1 : 0;
    const left = this.keys.has('KeyA') || this.keys.has('ArrowLeft') ? 1 : 0;
    const right = this.keys.has('KeyD') || this.keys.has('ArrowRight') ? 1 : 0;
    let steer = right - left;
    let handbrake = this.keys.has('Space');
    let boost = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
    let isAnalog = false;

    // Web Gamepad API support (Xbox / PlayStation DualSense / steering wheels)
    if (typeof navigator !== 'undefined' && navigator.getGamepads) {
      const pads = navigator.getGamepads();
      for (const pad of pads) {
        if (!pad || !pad.connected) continue;
        const ax0 = pad.axes[0] ?? 0;
        const dz = 0.07;
        const padSteer = Math.abs(ax0) > dz ? (Math.abs(ax0) - dz) / (1 - dz) * sign(ax0) : 0;
        const rt = pad.buttons[7]?.value ?? 0;
        const lt = pad.buttons[6]?.value ?? 0;
        if (Math.abs(padSteer) > 0.01 || rt > 0.02 || lt > 0.02) {
          isAnalog = true;
          steer = padSteer;
          throttle = Math.max(throttle, rt);
          brake = Math.max(brake, lt);
        }
        if (pad.buttons[0]?.pressed || pad.buttons[2]?.pressed) handbrake = true; // A / X
        if (pad.buttons[1]?.pressed) boost = true; // B / Circle
        const rb = Boolean(pad.buttons[5]?.pressed);
        const lb = Boolean(pad.buttons[4]?.pressed);
        if (rb && !this.prevPadButtons[5]) this.pendingShiftUp = true;
        if (lb && !this.prevPadButtons[4]) this.pendingShiftDown = true;
        const yBtn = Boolean(pad.buttons[3]?.pressed);
        if (yBtn && !this.prevPadButtons[3]) this.onCameraCycle?.();
        this.prevPadButtons[5] = rb;
        this.prevPadButtons[4] = lb;
        this.prevPadButtons[3] = yBtn;
        break;
      }
    }

    const shiftUpEdge = this.pendingShiftUp;
    const shiftDownEdge = this.pendingShiftDown;
    this.pendingShiftUp = false;
    this.pendingShiftDown = false;

    return {
      throttle,
      brake,
      steer,
      handbrake,
      boost,
      jakeBrake: this.jakeBrakeOn,
      shiftUpEdge,
      shiftDownEdge,
      absOn: this.absOn,
      assistMode: this.assistMode,
      isAnalog,
    };
  }

  triggerRumble(strong: number, weak: number, durationMs = 70) {
    if (typeof navigator === 'undefined' || !navigator.getGamepads) return;
    const pads = navigator.getGamepads();
    for (const pad of pads) {
      const act = (pad as Gamepad & { vibrationActuator?: { playEffect?: (t: string, o: object) => Promise<void> } })?.vibrationActuator;
      if (act?.playEffect) {
        act.playEffect('dual-rumble', {
          startDelay: 0,
          duration: durationMs,
          strongMagnitude: clamp(strong, 0, 1),
          weakMagnitude: clamp(weak, 0, 1),
        }).catch(() => {});
        break;
      }
    }
  }
}
