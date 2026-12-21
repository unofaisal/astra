import { useQuery } from "@tanstack/react-query";
import { keys } from "@/lib/query";
import { useLocationStore, type Unit } from "./location-store";

export type Weather = {
  temp: number;
  feels: number;
  code: number;
  isDay: boolean;
  /** Sunset as "6:41 PM" in the forecast location's own time (not the viewer's). */
  sunsetLabel: string | null;
  sunsetAt: Date | null;
  unit: Unit;
};

type Forecast = {
  utc_offset_seconds?: number;
  current?: {
    temperature_2m?: number;
    apparent_temperature?: number;
    weather_code?: number;
    is_day?: number;
  };
  daily?: { sunset?: string[] };
};

/** "2026-11-15T18:41" in a place whose UTC offset is `offsetSeconds` → the real instant, and a label. */
export function parseLocalIso(
  iso: string,
  offsetSeconds: number,
): { at: Date; label: string } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(iso);
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number);
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  const label = new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
  }).format(new Date(wall));
  return { at: new Date(wall - offsetSeconds * 1000), label };
}

/** Open-Meteo response → what the UI needs, or null if it isn't usable. */
export function parseForecast(json: Forecast, unit: Unit): Weather | null {
  const c = json.current;
  if (!c || typeof c.temperature_2m !== "number" || typeof c.weather_code !== "number") return null;
  const sunset = json.daily?.sunset?.[0]
    ? parseLocalIso(json.daily.sunset[0], json.utc_offset_seconds ?? 0)
    : null;
  return {
    temp: Math.round(c.temperature_2m),
    feels: Math.round(c.apparent_temperature ?? c.temperature_2m),
    code: c.weather_code,
    isDay: c.is_day !== 0,
    sunsetLabel: sunset?.label ?? null,
    sunsetAt: sunset?.at ?? null,
    unit,
  };
}

export function forecastUrl(lat: number, lon: number, unit: Unit): string {
  const q = new URLSearchParams({
    latitude: String(lat),
    longitude: String(lon),
    current: "temperature_2m,apparent_temperature,weather_code,is_day",
    daily: "sunset",
    timezone: "auto",
    forecast_days: "1",
    temperature_unit: unit === "f" ? "fahrenheit" : "celsius",
  });
  return `https://api.open-meteo.com/v1/forecast?${q}`;
}

/** The weather at the saved location (disabled until the person shares one). */
export function useWeather() {
  const coords = useLocationStore((s) => s.coords);
  const unit = useLocationStore((s) => s.unit);
  return useQuery({
    queryKey: keys.weather(coords?.lat ?? 0, coords?.lon ?? 0, unit),
    enabled: !!coords,
    staleTime: 10 * 60_000,
    refetchInterval: 15 * 60_000,
    queryFn: async ({ signal }): Promise<Weather> => {
      const res = await fetch(forecastUrl(coords!.lat, coords!.lon, unit), { signal });
      if (!res.ok) throw new Error(`The weather service answered ${res.status}`);
      const parsed = parseForecast((await res.json()) as Forecast, unit);
      if (!parsed) throw new Error("The weather service sent something unexpected");
      return parsed;
    },
  });
}
