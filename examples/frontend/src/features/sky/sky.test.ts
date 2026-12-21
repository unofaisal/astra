import { describe, expect, it } from "vitest";
import { cloudAmount, easeColor, fbm, hash, paintSky, valueNoise, type Rgb } from "./sky-engine";
import { DEFAULT_DAY, DEFAULT_NIGHT, clockPalette, skyPalette } from "./sky-palette";

describe("sky engine", () => {
  it("hashes deterministically into [0,1]", () => {
    expect(hash(3, 7)).toBe(hash(3, 7));
    expect(hash(3, 7)).not.toBe(hash(7, 3));
    for (let i = -5; i < 5; i++) expect(hash(i, i * 3)).toBeGreaterThanOrEqual(0);
  });

  it("noise is smooth and bounded", () => {
    for (let i = 0; i < 200; i++) {
      const x = i * 0.37;
      const n = valueNoise(x, x * 0.5);
      expect(n).toBeGreaterThanOrEqual(0);
      expect(n).toBeLessThanOrEqual(1);
      expect(Math.abs(valueNoise(x + 0.001, x) - valueNoise(x, x))).toBeLessThan(0.02);
      const f = fbm(x, x * 0.3);
      expect(f).toBeGreaterThanOrEqual(0);
      expect(f).toBeLessThan(1);
    }
  });

  it("cloud coverage stays in [0,1] and drifts with time", () => {
    let moved = false;
    for (let px = 0; px < 120; px += 7) {
      const a = cloudAmount(px, 30, 0);
      expect(a).toBeGreaterThanOrEqual(0);
      expect(a).toBeLessThanOrEqual(1);
      if (Math.abs(a - cloudAmount(px, 30, 40)) > 0.01) moved = true;
    }
    expect(moved).toBe(true);
  });

  it("eases a colour toward its target without overshooting", () => {
    const cur: Rgb = [0, 100, 200];
    easeColor(cur, [100, 100, 0], 0.5);
    expect(cur).toEqual([50, 100, 100]);
    for (let i = 0; i < 200; i++) easeColor(cur, [100, 100, 0], 0.1);
    expect(cur[0]).toBeCloseTo(100, 1);
    expect(cur[2]).toBeCloseTo(0, 1);
  });

  it("paints opaque pixels between the sky and cloud colours", () => {
    const w = 8;
    const h = 4;
    const data = new Uint8ClampedArray(w * h * 4);
    paintSky(data, w, h, 1, [10, 20, 30], [210, 220, 230]);
    for (let i = 0; i < w * h; i++) {
      expect(data[i * 4 + 3]).toBe(255);
      expect(data[i * 4]).toBeGreaterThanOrEqual(10);
      expect(data[i * 4]).toBeLessThanOrEqual(210);
    }
  });
});

describe("sky palettes", () => {
  const noon = new Date("2026-11-15T12:00:00");
  it("picks day and night variants", () => {
    const day = skyPalette({ kind: "clear", isDay: true, now: noon });
    const night = skyPalette({ kind: "clear", isDay: false, now: noon });
    expect(day.sky[2]).toBeGreaterThan(night.sky[2]);
  });

  it("goes golden around sunset, but not in the rain", () => {
    const sunset = new Date("2026-11-15T18:00:00");
    const near = new Date("2026-11-15T17:40:00");
    const gold = skyPalette({ kind: "partly", isDay: true, now: near, sunset });
    expect(gold.cloud[0]).toBeGreaterThan(200); // warm clouds
    expect(skyPalette({ kind: "rain", isDay: true, now: near, sunset })).not.toEqual(gold);
    const far = skyPalette({
      kind: "partly",
      isDay: true,
      now: new Date("2026-11-15T14:00:00"),
      sunset,
    });
    expect(far).not.toEqual(gold);
  });

  it("follows the clock when no weather is known", () => {
    expect(clockPalette(new Date("2026-11-15T23:30:00"))).toEqual(DEFAULT_NIGHT);
    expect(clockPalette(new Date("2026-11-15T03:00:00"))).toEqual(DEFAULT_NIGHT);
    expect(clockPalette(new Date("2026-11-15T11:00:00"))).toEqual(DEFAULT_DAY);
    expect(clockPalette(new Date("2026-11-15T18:00:00"))).not.toEqual(DEFAULT_DAY);
  });
});
