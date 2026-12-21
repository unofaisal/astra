import type { SkyKind } from "@/features/weather/weather-code";
import type { Rgb } from "./sky-engine";

export type Palette = { sky: Rgb; cloud: Rgb };

const DAY: Record<SkyKind, Palette> = {
  clear: { sky: [78, 132, 212], cloud: [238, 243, 250] },
  partly: { sky: [70, 120, 196], cloud: [226, 232, 242] },
  overcast: { sky: [84, 92, 108], cloud: [160, 166, 178] },
  fog: { sky: [62, 68, 88], cloud: [138, 140, 156] },
  rain: { sky: [36, 44, 60], cloud: [98, 108, 126] },
  snow: { sky: [120, 134, 158], cloud: [236, 240, 246] },
  storm: { sky: [24, 28, 44], cloud: [84, 88, 112] },
};

const NIGHT: Record<SkyKind, Palette> = {
  clear: { sky: [14, 18, 34], cloud: [66, 74, 102] },
  partly: { sky: [16, 20, 36], cloud: [62, 70, 96] },
  overcast: { sky: [18, 22, 36], cloud: [58, 64, 86] },
  fog: { sky: [20, 24, 38], cloud: [62, 68, 88] },
  rain: { sky: [12, 16, 26], cloud: [44, 52, 70] },
  snow: { sky: [26, 32, 50], cloud: [92, 100, 124] },
  storm: { sky: [10, 12, 22], cloud: [48, 52, 72] },
};

/** Golden hour: warm clouds over a violet sky (only when it isn't raining/snowing). */
const DUSK: Palette = { sky: [92, 80, 118], cloud: [240, 168, 128] };

/** The calm default before any weather is known. */
export const DEFAULT_DAY: Palette = DAY.fog;
export const DEFAULT_NIGHT: Palette = NIGHT.clear;

const DUSK_WINDOW_MS = 45 * 60 * 1000;

export type SkyInput = {
  kind: SkyKind;
  isDay: boolean;
  now: Date;
  /** Sunset as a Date (when known): within 45 minutes either side it turns golden. */
  sunset?: Date | null;
};

export function skyPalette({ kind, isDay, now, sunset }: SkyInput): Palette {
  const wet = kind === "rain" || kind === "storm" || kind === "snow";
  if (!wet && sunset && Math.abs(now.getTime() - sunset.getTime()) <= DUSK_WINDOW_MS) return DUSK;
  return (isDay ? DAY : NIGHT)[kind];
}

/** With no weather at all, follow the clock: night 21:00–05:59, golden 17:30–18:59, else day. */
export function clockPalette(now: Date): Palette {
  const h = now.getHours() + now.getMinutes() / 60;
  if (h >= 21 || h < 6) return DEFAULT_NIGHT;
  if (h >= 17.5 && h < 19) return DUSK;
  return DEFAULT_DAY;
}
