import { Cloud, Loader2, MapPin, RefreshCw } from "lucide-react";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useLocationStore } from "@/features/weather/location-store";
import { useWeather } from "@/features/weather/use-weather";
import { describeWeather } from "@/features/weather/weather-code";
import { PanelEmpty, PanelFrame } from "./panel-frame";

function Tile({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-[14px] bg-fg/9 p-3 text-sm text-muted">
      {label}
      <b className="mt-1.5 block text-[25px] font-normal leading-none text-fg">{value}</b>
    </div>
  );
}

/** The real weather, once the person chooses to share a location. The sky behind the app follows it. */
export function WeatherPanel() {
  const { coords, status, unit, request, clear, setUnit } = useLocationStore();
  const weather = useWeather();
  const w = weather.data;
  const deg = (n: number) => `${n}°${unit === "f" ? "F" : "C"}`;

  const menu = (
    <>
      <DropdownMenuItem onSelect={() => setUnit(unit === "c" ? "f" : "c")}>
        Show in °{unit === "c" ? "F" : "C"}
      </DropdownMenuItem>
      {coords && (
        <>
          <DropdownMenuItem onSelect={() => weather.refetch()}>
            <RefreshCw size={14} />
            Refresh
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={clear}>
            <MapPin size={14} />
            Stop sharing location
          </DropdownMenuItem>
        </>
      )}
    </>
  );

  return (
    <PanelFrame
      id="weather"
      icon={<Cloud size={22} strokeWidth={1.8} />}
      title={coords?.label ?? "Weather"}
      menu={menu}
    >
      {!coords ? (
        <>
          <PanelEmpty>
            See the weather where you are — the sky behind everything follows it. Your location
            stays in this browser; only a rounded position goes to the weather service.
          </PanelEmpty>
          {status === "denied" && (
            <p className="mt-2 text-xs text-attention">
              Location access was blocked. Allow it for this site in your browser, then try again.
            </p>
          )}
          {(status === "unavailable" || status === "error") && (
            <p className="mt-2 text-xs text-attention">
              Couldn't get your location. Try again in a moment.
            </p>
          )}
          <button
            type="button"
            onClick={request}
            disabled={status === "asking"}
            className="mt-3 flex h-8 w-full items-center justify-center gap-2 rounded-lg bg-fg/14 text-sm text-fg transition-colors hover:bg-fg/20 disabled:opacity-60"
          >
            {status === "asking" && <Loader2 size={14} className="animate-spin" />}
            Share your location
          </button>
        </>
      ) : weather.isPending ? (
        <div
          className="grid grid-cols-3 gap-2"
          role="status"
          aria-busy="true"
          aria-label="Loading weather"
        >
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-[74px] rounded-[14px] bg-fg/9 shimmer" />
          ))}
        </div>
      ) : weather.isError || !w ? (
        <>
          <p className="text-sm text-danger">
            Couldn't load the weather. {(weather.error as Error | null)?.message}
          </p>
          <button
            type="button"
            onClick={() => weather.refetch()}
            className="mt-2 flex h-8 w-full items-center justify-center rounded-lg bg-fg/14 text-sm text-fg hover:bg-fg/20"
          >
            Try again
          </button>
        </>
      ) : (
        <>
          <div className="grid grid-cols-3 gap-2">
            <Tile label={describeWeather(w.code).label} value={deg(w.temp)} />
            <Tile label="Feels like" value={`${w.feels}°`} />
            <Tile label="Sunset" value={w.sunsetLabel ?? "—"} />
          </div>
          <p className="mt-3 text-xs text-subtle">Weather by Open-Meteo.</p>
        </>
      )}
    </PanelFrame>
  );
}
