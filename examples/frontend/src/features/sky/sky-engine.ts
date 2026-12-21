/**
 * The drifting-cloud sky behind the whole UI: fractal value noise drawn into
 * a tiny canvas (120×68) that the page scales up and blurs. Pure functions
 * only — no DOM — so the maths is testable and the React component is thin.
 */

export type Rgb = [number, number, number];

/** Deterministic hash → [0,1] for an integer lattice point. */
export function hash(i: number, j: number): number {
  let n = Math.imul(i, 374761393) + Math.imul(j, 668265263);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

/** Smooth value noise at (x, y), in [0,1]. */
export function valueNoise(x: number, y: number): number {
  const i = Math.floor(x);
  const j = Math.floor(y);
  const fx = x - i;
  const fy = y - j;
  const u = fx * fx * (3 - 2 * fx);
  const v = fy * fy * (3 - 2 * fy);
  const a = hash(i, j);
  const b = hash(i + 1, j);
  const c = hash(i, j + 1);
  const d = hash(i + 1, j + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

/** Four octaves of value noise. Stays within [0,1). */
export function fbm(x: number, y: number): number {
  let sum = 0;
  let amp = 0.5;
  for (let i = 0; i < 4; i++) {
    sum += amp * valueNoise(x, y);
    x *= 2.03;
    y *= 2.03;
    amp *= 0.5;
  }
  return sum;
}

/** Cloud coverage in [0,1] at pixel (px, py) at time t (seconds). */
export function cloudAmount(px: number, py: number, t: number): number {
  const u = px * 0.034 + t * 0.045;
  const v = py * 0.06 + t * 0.012;
  const n = fbm(u + 0.7 * fbm(u * 0.6 + 7, v * 0.6), v);
  const m = Math.min(1, Math.max(0, (n - 0.3) / 0.42));
  return m * m * (3 - 2 * m); // smoothstep
}

/** Move `cur` a fraction `k` of the way to `target`, in place. */
export function easeColor(cur: Rgb, target: Rgb, k: number): void {
  for (let i = 0; i < 3; i++) cur[i] += (target[i] - cur[i]) * k;
}

/** Paint one frame into `data` (RGBA, w×h). */
export function paintSky(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  t: number,
  sky: Rgb,
  cloud: Rgb,
): void {
  for (let py = 0; py < h; py++) {
    for (let px = 0; px < w; px++) {
      const m = cloudAmount(px, py, t);
      const o = (py * w + px) * 4;
      data[o] = sky[0] + (cloud[0] - sky[0]) * m;
      data[o + 1] = sky[1] + (cloud[1] - sky[1]) * m;
      data[o + 2] = sky[2] + (cloud[2] - sky[2]) * m;
      data[o + 3] = 255;
    }
  }
}
