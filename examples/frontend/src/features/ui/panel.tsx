import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  AlertCircle,
  ChevronDown,
  Maximize2,
  MoreHorizontal,
  RotateCw,
  Settings2,
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { PanelSpec } from "@/features/ui/spec";
import { ActionButton, useActionRunner, type ActionResult } from "@/features/ui/actions";
import { BlockList } from "@/features/ui/blocks";
import { FormView, type FormSubmit } from "@/features/ui/form";
import { IconStack, SpecIcon } from "@/features/ui/icons";
import { Modal } from "@/features/ui/modal";
import { StatusPill } from "@/features/ui/card";
import { SurfaceProvider } from "@/features/ui/tone";
import { useUiState } from "@/features/ui/ui-state";

function ago(iso: string): string {
  const d = new Date(iso).getTime();
  if (Number.isNaN(d)) return iso;
  const s = Math.max(0, Math.round((Date.now() - d) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function Skeleton() {
  return (
    <div aria-hidden className="space-y-3">
      {[70, 100, 85].map((w, i) => (
        <div
          key={i}
          className="h-4 animate-pulse rounded-full bg-white/12"
          style={{ width: `${w}%`, animationDelay: `${i * 120}ms` }}
        />
      ))}
      <div className="h-24 animate-pulse rounded-2xl bg-white/[0.08]" />
    </div>
  );
}

/**
 * A small self-contained app on the home column, drawn from a spec: header
 * with icon, status, refresh, maximise and a menu; a body of blocks; and
 * loading, empty and error states. Panels that show a statistic, a chart, a
 * task list or a calendar differ only in their blocks.
 */
export function PanelView({
  spec,
  extraMenu,
  onRefresh,
  footer,
}: {
  spec: PanelSpec;
  /** Entries a host adds to the ⋯ menu (Move to top, Remove). */
  extraMenu?: ReactNode;
  /** How to refresh. Defaults to sending `spec.refresh` to the agent. */
  onRefresh?: (spec: PanelSpec) => Promise<ActionResult> | ActionResult;
  footer?: ReactNode;
}) {
  const run = useActionRunner();
  const collapsed = useUiState((s) => s.panelCollapsed[spec.id] ?? spec.defaultCollapsed ?? false);
  const setCollapsed = useUiState((s) => s.setCollapsed);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [big, setBig] = useState(false);
  const [settings, setSettings] = useState(false);
  const alive = useRef(true);
  useEffect(() => () => void (alive.current = false), []);

  const canRefresh = Boolean(onRefresh || spec.refresh);
  const refresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    setError(undefined);
    try {
      const out = onRefresh
        ? await onRefresh(spec)
        : await run({ id: "refresh", label: "Refresh", message: spec.refresh });
      if (alive.current && out && out.ok === false) setError(out.message ?? "Couldn't refresh.");
    } catch (e) {
      if (alive.current) setError(e instanceof Error ? e.message : "Couldn't refresh.");
    } finally {
      if (alive.current) setRefreshing(false);
    }
  };

  const loading = spec.loading || refreshing;
  const err = error ?? spec.error;
  const empty = !loading && !err && !spec.blocks?.length;
  const body = (
    <>
      {loading && !spec.blocks?.length ? (
        <Skeleton />
      ) : err ? (
        <div
          role="alert"
          className="flex items-start gap-3 rounded-2xl bg-danger/12 p-3.5 text-[14.5px] leading-snug"
        >
          <AlertCircle size={17} className="mt-0.5 shrink-0 text-danger" />
          <div className="min-w-0 flex-1">
            <p>{err}</p>
            {canRefresh && (
              <button
                type="button"
                onClick={() => void refresh()}
                className="mt-1.5 text-[13.5px] underline underline-offset-2 hover:opacity-80"
              >
                Try again
              </button>
            )}
          </div>
        </div>
      ) : empty ? (
        <p className="text-[14.5px] leading-relaxed text-muted">
          {spec.empty ?? "Nothing here yet."}
        </p>
      ) : (
        <div
          className={`transition-opacity duration-(--motion-fast) ${refreshing ? "opacity-50" : ""}`}
          aria-busy={refreshing}
        >
          <BlockList blocks={spec.blocks ?? []} />
        </div>
      )}
      {spec.actions && spec.actions.length > 0 && (
        <div className="mt-4 flex flex-wrap gap-2">
          {spec.actions.map((a) => (
            <ActionButton key={a.id} action={a} size="sm" />
          ))}
        </div>
      )}
      {spec.updatedAt && !loading && (
        <p className="mt-3 text-[12px] text-subtle">Updated {ago(spec.updatedAt)}</p>
      )}
      {footer}
    </>
  );

  const iconBtn =
    "grid size-7 place-items-center rounded-full text-muted transition-colors duration-(--motion-quick) hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-white";
  const regionId = `panel-${spec.id}`;
  return (
    <SurfaceProvider value="glass">
      <section
        aria-label={spec.title}
        className="glass relative flex-none animate-enter rounded-3xl p-4 text-fg"
      >
        <header className={`flex items-center gap-2.5 ${collapsed ? "" : "mb-3"}`}>
          {spec.icons?.length ? (
            <IconStack icons={spec.icons} size={22} />
          ) : spec.icon ? (
            <span className="grid size-6 shrink-0 place-items-center text-muted" aria-hidden>
              <SpecIcon name={spec.icon} size={spec.icon.startsWith("site:") ? 22 : 20} />
            </span>
          ) : null}
          <h2 className="min-w-0 flex-1 truncate text-[15px] font-normal">{spec.title}</h2>
          {spec.status && <StatusPill status={spec.status} />}
          {canRefresh && (
            <button
              type="button"
              aria-label={`Refresh ${spec.title}`}
              disabled={refreshing}
              onClick={() => void refresh()}
              className={iconBtn}
            >
              <RotateCw size={14} className={refreshing ? "animate-spin" : ""} />
            </button>
          )}
          <button
            type="button"
            aria-label={`Maximise ${spec.title}`}
            onClick={() => setBig(true)}
            className={iconBtn}
          >
            <Maximize2 size={14} />
          </button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" aria-label={`${spec.title} options`} className={iconBtn}>
                <MoreHorizontal size={17} />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-44">
              {spec.settings && (
                <DropdownMenuItem onSelect={() => setSettings(true)}>
                  <Settings2 size={14} />
                  Settings
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onSelect={() => setCollapsed(spec.id, !collapsed)}>
                <ChevronDown size={14} className={collapsed ? "" : "rotate-180"} />
                {collapsed ? "Expand" : "Collapse"}
              </DropdownMenuItem>
              {extraMenu && <DropdownMenuSeparator />}
              {extraMenu}
            </DropdownMenuContent>
          </DropdownMenu>
          <button
            type="button"
            aria-label={collapsed ? `Expand ${spec.title}` : `Collapse ${spec.title}`}
            aria-expanded={!collapsed}
            aria-controls={regionId}
            onClick={() => setCollapsed(spec.id, !collapsed)}
            className={iconBtn}
          >
            <ChevronDown
              size={16}
              className={`transition-transform duration-(--motion-fast) ease-(--ease-out) ${collapsed ? "-rotate-90" : ""}`}
            />
          </button>
        </header>
        <div
          id={regionId}
          className="grid transition-[grid-template-rows] duration-(--motion-medium) ease-(--ease-out)"
          style={{ gridTemplateRows: collapsed ? "0fr" : "1fr" }}
        >
          <div className="min-h-0 overflow-hidden" inert={collapsed}>
            {spec.description && (
              <p className="mb-3 text-[13.5px] leading-snug text-muted">{spec.description}</p>
            )}
            {body}
          </div>
        </div>
      </section>
      <Modal open={big} onOpenChange={setBig} title={spec.title} wide>
        {body}
      </Modal>
      {spec.settings && (
        <Modal open={settings} onOpenChange={setSettings} title={`${spec.title} settings`}>
          <PanelSettings spec={spec} onClose={() => setSettings(false)} />
        </Modal>
      )}
    </SurfaceProvider>
  );
}

/** A panel's contextual settings: a form whose answers go to the agent as a message. */
function PanelSettings({ spec, onClose }: { spec: PanelSpec; onClose: () => void }) {
  const run = useActionRunner();
  const submit: FormSubmit = async (values) => {
    const out = await run({
      id: "settings",
      label: "Settings",
      message: `Update the "${spec.title}" panel settings: ${JSON.stringify(values)}`,
    });
    return out ?? { ok: true };
  };
  return (
    <FormView
      spec={spec.settings!}
      onSubmit={submit}
      onCancel={onClose}
      onDone={() => window.setTimeout(onClose, 900)}
      hideHeader={!spec.settings!.title}
    />
  );
}
