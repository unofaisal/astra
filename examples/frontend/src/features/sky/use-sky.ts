import { useMemo } from "react";
import { useNow } from "@/hooks/use-now";
import { describeWeather } from "@/features/weather/weather-code";
import { useWeather } from "@/features/weather/use-weather";
import { clockPalette, skyPalette, type Palette } from "./sky-palette";

/** The sky's colours: the real weather where known, else the time of day. */
export function useSkyPalette(): Palette {
  const now = useNow(60_000);
  const { data } = useWeather();
  return useMemo(
    () =>
      data
        ? skyPalette({
            kind: describeWeather(data.code).kind,
            isDay: data.isDay,
            now,
            sunset: data.sunsetAt,
          })
        : clockPalette(now),
    [data, now],
  );
}
