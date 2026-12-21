import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

export type Unit = "c" | "f";
export type Coords = { lat: number; lon: number; label: string };
export type LocationStatus = "idle" | "asking" | "denied" | "unavailable" | "error";

/** Fahrenheit for the few locales that use it, Celsius everywhere else. */
export function defaultUnit(locale: string | undefined): Unit {
  const region = (locale ?? "").split("-")[1]?.toUpperCase();
  return region && ["US", "LR", "BS", "BZ", "KY", "PW"].includes(region) ? "f" : "c";
}

/** City-level name for coordinates, or null. BigDataCloud's keyless client endpoint. */
export async function resolveLabel(
  lat: number,
  lon: number,
  signal?: AbortSignal,
): Promise<string | null> {
  try {
    const url = `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lon}&localityLanguage=en`;
    const res = await fetch(url, { signal });
    if (!res.ok) return null;
    const body = (await res.json()) as {
      city?: string;
      locality?: string;
      principalSubdivision?: string;
    };
    return body.city || body.locality || body.principalSubdivision || null;
  } catch {
    return null;
  }
}

type LocationState = {
  coords: Coords | null;
  unit: Unit;
  status: LocationStatus;
  request: () => void;
  clear: () => void;
  setUnit: (unit: Unit) => void;
};

/**
 * Where the weather panel looks. Opt-in: nothing is requested until the
 * person presses "Share your location", and the coordinates stay in this
 * browser (they are only sent to the weather and place-name services).
 */
export const useLocationStore = create<LocationState>()(
  persist(
    (set, get) => ({
      coords: null,
      unit: defaultUnit(typeof navigator === "undefined" ? undefined : navigator.language),
      status: "idle",
      request: () => {
        if (typeof navigator === "undefined" || !navigator.geolocation) {
          set({ status: "unavailable" });
          return;
        }
        set({ status: "asking" });
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            const lat = Math.round(pos.coords.latitude * 100) / 100; // ~1 km: all a forecast needs
            const lon = Math.round(pos.coords.longitude * 100) / 100;
            set({ coords: { lat, lon, label: "Your location" }, status: "idle" });
            void resolveLabel(lat, lon).then((label) => {
              const c = get().coords;
              if (label && c && c.lat === lat && c.lon === lon) set({ coords: { ...c, label } });
            });
          },
          (err) => set({ status: err.code === err.PERMISSION_DENIED ? "denied" : "error" }),
          { timeout: 10_000, maximumAge: 10 * 60_000 },
        );
      },
      clear: () => set({ coords: null, status: "idle" }),
      setUnit: (unit) => set({ unit }),
    }),
    {
      name: "hark:location",
      version: 1,
      storage: createJSONStorage(() => localStorage),
      partialize: (s) => ({ coords: s.coords, unit: s.unit }),
    },
  ),
);
