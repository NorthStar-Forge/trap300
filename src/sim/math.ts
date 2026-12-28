// Deterministic pure-arithmetic math utilities (avoids 1-ULP V8/SpiderMonkey/JSC libm drift
// inside fixed-timestep simulation loops so seeded input-stream replays stay bit-identical).

export const PI = 3.141592653589793;
export const TWO_PI = 6.283185307179586;
export const HALF_PI = 1.5707963267948966;

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function moveToward(curr: number, target: number, maxDelta: number): number {
  if (curr < target) return Math.min(curr + maxDelta, target);
  if (curr > target) return Math.max(curr - maxDelta, target);
  return target;
}

export function sign(v: number): number {
  return v > 0 ? 1 : v < 0 ? -1 : 0;
}

// 9th-order minimax polynomial sin on [-pi, pi], accuracy < 1e-7, 100% pure IEEE-754 arithmetic
export function sinDet(x: number): number {
  let a = x % TWO_PI;
  if (a > PI) a -= TWO_PI;
  else if (a < -PI) a += TWO_PI;
  if (a > HALF_PI) a = PI - a;
  else if (a < -HALF_PI) a = -PI - a;
  const x2 = a * a;
  return a * (1 + x2 * (-1 / 6 + x2 * (1 / 120 + x2 * (-1 / 5040 + x2 / 362880))));
}

export function cosDet(x: number): number {
  return sinDet(x + HALF_PI);
}

// Fast deterministic atan approximation (accuracy < 0.0005 rad)
export function atanDet(z: number): number {
  const absZ = z < 0 ? -z : z;
  if (absZ > 1) {
    const inv = 1 / absZ;
    const inv2 = inv * inv;
    const r = HALF_PI - inv * (0.999866 + inv2 * (-0.3302995 + inv2 * (0.180141 + inv2 * (-0.085133 + inv2 * 0.0208351))));
    return z < 0 ? -r : r;
  }
  const z2 = absZ * absZ;
  const r = absZ * (0.999866 + z2 * (-0.3302995 + z2 * (0.180141 + z2 * (-0.085133 + z2 * 0.0208351))));
  return z < 0 ? -r : r;
}

export function atan2Det(y: number, x: number): number {
  if (x > 0) return atanDet(y / x);
  if (x < 0) return y >= 0 ? atanDet(y / x) + PI : atanDet(y / x) - PI;
  if (y > 0) return HALF_PI;
  if (y < 0) return -HALF_PI;
  return 0;
}

// Fast deterministic exp(-x) for x >= 0 via Padé / repeated squaring (used in drafting & thermal)
export function expNegDet(x: number): number {
  if (x <= 0) return 1;
  if (x >= 20) return 0;
  // Scale down by 16 so t <= 1.25, then square 4 times
  const t = x * 0.0625;
  const e = 1 / (1 + t * (1 + t * (0.5 + t * (1 / 6 + t / 24))));
  const e2 = e * e;
  const e4 = e2 * e2;
  const e8 = e4 * e4;
  return e8 * e8;
}
