import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { usePanels } from "@/features/panels/panel-store";
import { useLocationStore } from "@/features/weather/location-store";
import { useDisplay } from "@/features/settings/display-store";
import { useBrowserStatus } from "@/features/browser/use-browser-status";

function Row({
  title,
  hint,
  children,
}: {
  title: string;
  hint: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-center gap-4 rounded-2xl bg-fg/8 px-4 py-3">
      <div className="min-w-0 flex-1">
        <div className="text-sm text-fg">{title}</div>
        <div className="text-2xs text-muted">{hint}</div>
      </div>
      {children}
    </div>
  );
}

/** How the home screen looks: panels, weather and the sky. */
export function AppearanceTab() {
  const { open, setOpen, reset } = usePanels();
  const { coords, unit, setUnit, clear } = useLocationStore();
  const { showReasoning, setShowReasoning, showToolTraces, setShowToolTraces } = useDisplay();
  const browser = useBrowserStatus();

  return (
    <div className="space-y-2.5">
      <Row title="Home panels" hint="The column of panels beside your chat.">
        <label className="flex cursor-pointer items-center gap-2 text-xs text-muted">
          <input
            type="checkbox"
            role="switch"
            checked={open}
            onChange={(e) => setOpen(e.target.checked)}
          />
          {open ? "Shown" : "Hidden"}
        </label>
      </Row>
      <Row
        title="Reset panels"
        hint="Restore the default panels and bring back dismissed notifications."
      >
        <Button
          size="sm"
          variant="secondary"
          onClick={() => {
            reset();
            toast.success("Panels reset");
          }}
        >
          Reset
        </Button>
      </Row>
      <Row title="Temperature" hint="Used by the weather panel.">
        <div role="radiogroup" aria-label="Temperature unit" className="flex gap-1 text-xs">
          {(["c", "f"] as const).map((u) => (
            <button
              key={u}
              role="radio"
              aria-checked={unit === u}
              type="button"
              onClick={() => setUnit(u)}
              className={`rounded-full px-3 py-1.5 ${unit === u ? "bg-fg text-bg" : "text-muted hover:text-fg"}`}
            >
              °{u.toUpperCase()}
            </button>
          ))}
        </div>
      </Row>
      <Row
        title="Location"
        hint={
          coords
            ? `Sharing ${coords.label}. Kept only in this browser.`
            : "Not shared. The sky follows the time of day."
        }
      >
        {coords && (
          <Button size="sm" variant="secondary" onClick={clear}>
            Stop sharing
          </Button>
        )}
      </Row>
      <Row title="Show reasoning" hint="The agent's thinking, in the dropdown above its reply.">
        <label className="flex cursor-pointer items-center gap-2 text-xs text-muted">
          <input
            type="checkbox"
            role="switch"
            aria-label="Show reasoning"
            checked={showReasoning}
            onChange={(e) => setShowReasoning(e.target.checked)}
          />
          {showReasoning ? "Shown" : "Hidden"}
        </label>
      </Row>
      <Row
        title="Show tool traces"
        hint="Each tool the agent calls, with its arguments and result. The live browser view stays either way."
      >
        <label className="flex cursor-pointer items-center gap-2 text-xs text-muted">
          <input
            type="checkbox"
            role="switch"
            aria-label="Show tool traces"
            checked={showToolTraces}
            onChange={(e) => setShowToolTraces(e.target.checked)}
          />
          {showToolTraces ? "Shown" : "Hidden"}
        </label>
      </Row>
      {browser.data && !browser.data.available && (
        <p className="px-1 pt-1 text-2xs leading-relaxed text-subtle">
          The browser tool is off on this server.{" "}
          {browser.data.enabled
            ? "Install it with "
            : "Turn it on by removing ASTRA_BROWSER=0, then install with "}
          <code className="font-mono">
            pip install playwright &amp;&amp; playwright install chromium
          </code>
          .
        </p>
      )}
      <p className="px-1 pt-2 text-2xs leading-relaxed text-subtle">
        The sky animation pauses when this tab is hidden and stays still if your system asks for
        reduced motion.
      </p>
    </div>
  );
}
