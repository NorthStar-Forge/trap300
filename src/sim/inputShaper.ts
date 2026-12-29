// Tactile [SPACEBAR] Brake Modulation & Counter-Steer Input Controller.
// - Auto-throttle handles acceleration once START is clicked!
// - [SPACEBAR] (or S / Down / Touch Brake Pedal / Gamepad LT) controls hydraulic brake pressure:
//   holding builds pressure toward 100% (risking wheel lockup!); releasing/pumping keeps pressure
//   in the glowing 76-92% Optimal Threshold Zone!

import { clamp, moveToward, sign } from './math.ts';

export interface RawControls {
  brakeKey: boolean; // SPACEBAR / S / Touch / LT > 0.1
  analogBrake: number; // 0..1 when using analog gamepad trigger
  steer: number; // -1..+1 optional A/D lane correction
  isAnalog: boolean;
}

export interface ShapedControls {
  brakePressure: number; // 0..1 hydraulic pedal pressure
  steer: number; // -1..+1 speed-damped steering
}

export class InputShaper {
  private brakePressure = 0;
  private steerState = 0;

  reset() {
    this.brakePressure = 0;
    this.steerState = 0;
  }

  step(raw: RawControls, speedMs: number, sideslipRad: number, dt: number): ShapedControls {
    // Ergonomic Hydraulic Brake Curve for Keyboard [SPACEBAR]:
    // 1. Instant initial caliper bite: 0 -> 72% in ~0.11s (6.6/s)
    // 2. Tactile threshold plateau: 72% -> 93% over ~0.31s (0.68/s) so human fingers can feel & feather peak grip!
    // 3. Past 93% -> pushes to 100% full wheel lockup if player never lifts Spacebar!
    // 4. Releasing Spacebar bleeds pressure smoothly (2.6/s in threshold zone, 6.2/s below) for rhythmic pumping.
    if (raw.isAnalog && raw.analogBrake > 0.02) {
      this.brakePressure = moveToward(this.brakePressure, raw.analogBrake, 9.0 * dt);
    } else if (raw.brakeKey) {
      const buildRate = this.brakePressure < 0.72 ? 6.6 : this.brakePressure < 0.93 ? 0.68 : 1.4;
      this.brakePressure = moveToward(this.brakePressure, 1.0, buildRate * dt);
    } else {
      const bleedRate = this.brakePressure > 0.68 ? 2.6 : 6.4;
      this.brakePressure = moveToward(this.brakePressure, 0.0, bleedRate * dt);
    }

    // Speed-sensitive steering + gentle counter-steer stability
    const vNorm = speedMs / 24;
    const speedLock = clamp(1 / (1 + vNorm * vNorm * 0.6), 0.04, 1.0);
    const target = raw.steer * speedLock;
    const rate = raw.steer === 0 ? 6.0 : 3.2 / (1 + speedMs * 0.015);
    this.steerState = moveToward(this.steerState, target, rate * dt);
    const autoCounter = speedMs > 8 ? clamp(-sideslipRad * 0.48, -0.35, 0.35) : 0;

    return {
      brakePressure: clamp(this.brakePressure, 0, 1),
      steer: clamp(this.steerState + autoCounter, -1, 1),
    };
  }
}

export class LiveInputController {
  private keys = new Set<string>();
  touchBraking = false;
  onCameraCycle?: () => void;
  onReset?: () => void;
  onStartOrAction?: () => void;
  onSlowMoToggle?: () => void;
  onMasterShortcut?: () => void;
  private attached = false;
  private prevYBtn = false;

  attach() {
    if (this.attached || typeof window === 'undefined') return;
    this.attached = true;
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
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
      if (code === 'KeyC') this.onCameraCycle?.();
      else if (code === 'KeyR') this.onReset?.();
      else if (code === 'Enter') this.onStartOrAction?.();
      else if (code === 'KeyT') this.onSlowMoToggle?.();
    }
    this.keys.add(code);
  };

  private onKeyUp = (e: KeyboardEvent) => {
    this.keys.delete(e.code);
  };

  private onBlur = () => {
    this.keys.clear();
    this.touchBraking = false;
  };

  poll(): RawControls {
    let brakeKey =
      this.touchBraking ||
      this.keys.has('Space') ||
      this.keys.has('KeyS') ||
      this.keys.has('ArrowDown');
    const left = this.keys.has('KeyA') || this.keys.has('ArrowLeft') ? 1 : 0;
    const right = this.keys.has('KeyD') || this.keys.has('ArrowRight') ? 1 : 0;
    let steer = right - left;
    let analogBrake = 0;
    let isAnalog = false;

    if (typeof navigator !== 'undefined' && navigator.getGamepads) {
      const pads = navigator.getGamepads();
      for (const pad of pads) {
        if (!pad || !pad.connected) continue;
        const ax0 = pad.axes[0] ?? 0;
        if (Math.abs(ax0) > 0.08) {
          steer = ((Math.abs(ax0) - 0.08) / 0.92) * sign(ax0);
        }
        const lt = pad.buttons[6]?.value ?? 0;
        const aBtn = Boolean(pad.buttons[0]?.pressed || pad.buttons[1]?.pressed);
        if (lt > 0.03) {
          isAnalog = true;
          analogBrake = lt;
          brakeKey = true;
        } else if (aBtn) {
          brakeKey = true;
        }
        const yBtn = Boolean(pad.buttons[3]?.pressed);
        if (yBtn && !this.prevYBtn) this.onCameraCycle?.();
        this.prevYBtn = yBtn;
        break;
      }
    }

    return { brakeKey, analogBrake, steer, isAnalog };
  }

  triggerRumble(strong: number, weak: number, durationMs = 70) {
    if (typeof navigator === 'undefined' || !navigator.getGamepads) return;
    for (const pad of navigator.getGamepads()) {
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
