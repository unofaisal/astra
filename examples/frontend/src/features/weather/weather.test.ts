import { describe, expect, it } from "vitest";
import { defaultUnit } from "./location-store";
import { forecastUrl, parseForecast, parseLocalIso } from "./use-weather";
import { describeWeather } from "./weather-code";

describe("weather codes", () => {
  it("describes known codes", () => {
    expect(describeWeather(0)).toEqual({ label: "Clear", kind: "clear" });
    expect(describeWeather(63).kind).toBe("rain");
    expect(describeWeather(75).kind).toBe("snow");
    expect(describeWeather(96).kind).toBe("storm");
    expect(describeWeather(45).kind).toBe("fog");
  });
  it("never throws on unknown or missing codes", () => {
    expect(describeWeather(1234).kind).toBe("overcast");
    expect(describeWeather(null).label).toBe("—");
    expect(describeWeather(undefined).kind).toBe("overcast");
  });
});

describe("forecast parsing", () => {
  const body = {
    utc_offset_seconds: 3600,
    current: { temperature_2m: 10.4, apparent_temperature: 8.6, weather_code: 45, is_day: 1 },
    daily: { sunset: ["2026-11-15T16:58"] },
  };

  it("rounds temperatures and reads day/night", () => {
    const w = parseForecast(body, "c")!;
    expect(w).toMatchObject({ temp: 10, feels: 9, code: 45, isDay: true, unit: "c" });
    expect(parseForecast({ ...body, current: { ...body.current, is_day: 0 } }, "c")!.isDay).toBe(
      false,
    );
  });

  it("converts the sunset to the real instant using the place's UTC offset", () => {
    const w = parseForecast(body, "c")!;
    expect(w.sunsetAt!.toISOString()).toBe("2026-11-15T15:58:00.000Z"); // 16:58 at UTC+1
    expect(w.sunsetLabel).toMatch(/4:58/);
  });

  it("tolerates a missing sunset or feels-like", () => {
    const w = parseForecast({ current: { temperature_2m: 3, weather_code: 0 } }, "f")!;
    expect(w.feels).toBe(3);
    expect(w.sunsetAt).toBeNull();
    expect(w.sunsetLabel).toBeNull();
  });

  it("rejects unusable responses", () => {
    expect(parseForecast({}, "c")).toBeNull();
    expect(parseForecast({ current: { temperature_2m: 3 } }, "c")).toBeNull();
    expect(parseLocalIso("garbage", 0)).toBeNull();
  });

  it("builds the request with the chosen unit", () => {
    const f = forecastUrl(47.37, 8.54, "f");
    expect(f).toContain("latitude=47.37");
    expect(f).toContain("temperature_unit=fahrenheit");
    expect(forecastUrl(1, 2, "c")).toContain("temperature_unit=celsius");
  });
});

describe("units", () => {
  it("uses Fahrenheit only for the few regions that do", () => {
    expect(defaultUnit("en-US")).toBe("f");
    expect(defaultUnit("de-CH")).toBe("c");
    expect(defaultUnit("en")).toBe("c");
    expect(defaultUnit(undefined)).toBe("c");
  });
});
