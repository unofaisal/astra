import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Archive, ChevronDown, MoreHorizontal, X } from "lucide-react";
import { toast } from "sonner";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { ActionSpec, CardSpec } from "@/features/ui/spec";
import { ActionButton, useActionRunner } from "@/features/ui/actions";
import { BlockList } from "@/features/ui/blocks";
import { IconStack, SpecIcon } from "@/features/ui/icons";
import { SurfaceProvider, useTokens } from "@/features/ui/tone";
import { useUiState } from "@/features/ui/ui-state";
import { CardIdContext } from "@/features/ui/card-context";

export function Meta({ value }: { value: string }) {
  const d = /^\d{4}-\d{2}-\d{2}T/.test(value) ? new Date(value) : null;
  if (d && !Number.isNaN(d.getTime())) {
    return (
      <time dateTime={value}>
        {d.toLocaleString("en-US", {
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
        })}
      </time>
    );
  }
  return <>{value}</>;
}

export function StatusPill({ status }: { status: NonNullable<CardSpec["status"]> }) {
  const t = useTokens();
  const running = status.tone === "running";
  return (
    <span
      role="status"
      className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[12.5px] ${t.tone[status.tone ?? "neutral"]}`}
    >
      {running && <span aria-hidden className="size-1.5 animate-pulse rounded-full bg-current" />}
      {status.label}
    </span>
  );
}

/**
 * Body that can fold to a set height with a fade and a round toggle, like
 * Hark's digest cards. The height is measured, so the move is animated
 * whatever the content; with no fold needed (short content) there is no toggle.
 */
export function Foldable({
  height,
  defaultOpen,
  children,
  label,
}: {
  height?: number;
  defaultOpen?: boolean;
  children: ReactNode;
  label: string;
}) {
  const t = useTokens();
  const inner = useRef<HTMLDivElement>(null);
  const [full, setFull] = useState(0);
  const [open, setOpen] = useState(defaultOpen ?? false);
  useLayoutEffect(() => {
    const el = inner.current;
    if (!el || height === undefined) return;
    const measure = () => setFull(el.scrollHeight);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [height]);
  if (height === undefined) return <>{children}</>;
  const foldable = full > height + 12;
  const shut = foldable && !open;
  return (
    <div className="relative">
      <div
        className="overflow-hidden transition-[max-height] duration-(--motion-medium) ease-(--ease-out)"
        style={{
          maxHeight: shut ? height : full || undefined,
          ...(shut
            ? {
                maskImage: "linear-gradient(#000 60%, transparent)",
                WebkitMaskImage: "linear-gradient(#000 60%, transparent)",
              }
            : {}),
        }}
      >
        <div ref={inner}>{children}</div>
      </div>
      {foldable && (
        <button
          type="button"
          aria-expanded={open}
          aria-label={open ? `Collapse ${label}` : `Expand ${label}`}
          onClick={() => setOpen((o) => !o)}
          className={`${shut ? "absolute bottom-0 left-1/2 -translate-x-1/2" : "mx-auto mt-2 flex"} grid size-8 place-items-center rounded-full transition-colors duration-(--motion-quick) focus-visible:outline-2 ${t.focus} ${t.well} ${t.wellHover}`}
        >
          <ChevronDown
            size={16}
            className={`transition-transform duration-(--motion-fast) ease-(--ease-out) ${open ? "rotate-180" : ""}`}
          />
        </button>
      )}
    </div>
  );
}

function Actions({
  spec,
  resolvedLabel,
  onResolved,
}: {
  spec: CardSpec;
  resolvedLabel?: string;
  onResolved: (a: ActionSpec) => void;
}) {
  const t = useTokens();
  if (resolvedLabel) {
    return (
      <p role="status" className={`text-[14px] ${t.muted}`}>
        {resolvedLabel}
      </p>
    );
  }
  const primary = (spec.actions ?? []).map((a, i) => ({
    ...a,
    variant: a.variant ?? (i === 0 ? ("primary" as const) : ("secondary" as const)),
  }));
  const rest = spec.secondary ?? [];
  if (!primary.length && !rest.length) return null;
  return (
    <div className="flex flex-wrap items-center justify-end gap-2.5">
      {rest.map((a) => (
        <ActionButton key={a.id} action={{ ...a, variant: a.variant ?? "ghost" }} />
      ))}
      {primary.map((a) => (
        <ActionButton key={a.id} action={a} onResolved={onResolved} />
      ))}
    </div>
  );
}

/**
 * One card, drawn from a spec. Every kind of card (information, action,
 * approval, notification, recommendation, task, progress, statistics, form,
 * interactive) is this component with different content; the differences are data.
 */
export function CardView({ spec }: { spec: CardSpec }) {
  const surface = spec.tone ?? "paper";
  const hidden = useUiState((s) => (spec.id ? s.hidden[spec.id] : undefined));
  const resolved = useUiState((s) => (spec.id ? s.resolved[spec.id] : undefined));
  const { hide, unhide, resolve } = useUiState.getState();
  const [leaving, setLeaving] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const run = useActionRunner();

  if (hidden && !leaving) return null;

  const leave = (how: "dismissed" | "archived") => {
    setLeaving(true);
    timer.current = window.setTimeout(() => {
      if (spec.id) hide(spec.id, how);
      setLeaving(false);
      if (spec.id)
        toast(how === "dismissed" ? "Card dismissed" : "Card archived", {
          action: { label: "Undo", onClick: () => unhide(spec.id!) },
        });
    }, 220);
  };

  const onResolved = (a: ActionSpec) => {
    if (spec.id && spec.kind === "approval") resolve(spec.id, `${a.label} ✓`);
  };

  const notification = spec.kind === "notification";
  const hasBody = Boolean(spec.blocks?.length);
  const hasActions = Boolean(spec.actions?.length || spec.secondary?.length);
  const menuItems = spec.menu ?? [];
  const showMenu = menuItems.length > 0 || spec.archivable;

  const shell =
    surface === "paper"
      ? "bg-paper text-paper-fg border border-paper-border shadow-[0_10px_30px_rgb(0_0_0/0.18)]"
      : "glass text-fg";

  return (
    <SurfaceProvider value={surface}>
      <CardIdContext.Provider value={spec.id ?? null}>
        <article
          aria-label={spec.title ?? "Card"}
          data-kind={spec.kind ?? "info"}
          className={`relative w-full min-w-0 transition-[opacity,transform,max-height] duration-(--motion-fast) ease-(--ease-out) animate-enter ${leaving ? "scale-[0.98] opacity-0" : ""} ${notification ? "rounded-[28px] px-[18px] py-4" : "rounded-[28px] p-[18px]"} ${shell}`}
        >
          {notification ? (
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2 pr-8 text-[15.5px] leading-snug">
              {spec.actions?.map((a) => (
                <ActionButton
                  key={a.id}
                  action={{ ...a, variant: a.variant ?? "secondary" }}
                  size="sm"
                />
              ))}
              {spec.icons?.length ? (
                <IconStack icons={spec.icons} size={22} ring="ring-white" />
              ) : spec.icon ? (
                <SpecIcon name={spec.icon} size={22} />
              ) : null}
              <span>
                {spec.title}
                {spec.description && <span className="opacity-60"> {spec.description}</span>}
              </span>
              {spec.status && <StatusPill status={spec.status} />}
            </div>
          ) : (
            <>
              {(spec.title || spec.icon || spec.icons?.length || spec.meta || spec.status) && (
                <header
                  className={`flex items-start gap-3 ${hasBody || spec.description ? "" : ""}`}
                >
                  {spec.icons?.length ? (
                    <span className="mt-0.5 shrink-0">
                      <IconStack
                        icons={spec.icons}
                        size={30}
                        ring={surface === "paper" ? "ring-white" : undefined}
                      />
                    </span>
                  ) : spec.icon ? (
                    <span className="mt-0.5 grid size-9 shrink-0 place-items-center overflow-hidden rounded-[9px]">
                      <SpecIcon
                        name={spec.icon}
                        size={
                          spec.icon.startsWith("https:") || spec.icon.startsWith("site:") ? 32 : 22
                        }
                      />
                    </span>
                  ) : null}
                  <div className="min-w-0 flex-1 pr-7">
                    {spec.title && (
                      <h3 className="text-[16.5px] leading-tight font-normal">{spec.title}</h3>
                    )}
                    {spec.description && (
                      <p className="mt-1 text-[15px] leading-snug opacity-60">{spec.description}</p>
                    )}
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1 text-[13.5px] opacity-60">
                    {spec.status && (
                      <span className="opacity-100">
                        <StatusPill status={spec.status} />
                      </span>
                    )}
                    {spec.meta && (
                      <span>
                        <Meta value={spec.meta} />
                      </span>
                    )}
                  </div>
                </header>
              )}
              {hasBody && (
                <div
                  className={
                    spec.title || spec.description ? "mt-3.5 border-t border-current/10 pt-3.5" : ""
                  }
                >
                  <Foldable
                    height={spec.collapsedHeight}
                    defaultOpen={spec.defaultOpen}
                    label={spec.title ?? "card"}
                  >
                    <BlockList blocks={spec.blocks!} />
                  </Foldable>
                </div>
              )}
              {(hasActions || spec.footer) && (
                <footer
                  className={`${hasBody || spec.title ? "mt-4 border-t border-current/10 pt-3.5" : ""} flex flex-wrap items-center justify-between gap-3`}
                >
                  {spec.footer ? (
                    <span className="text-[14.5px] opacity-70">{spec.footer}</span>
                  ) : (
                    <span />
                  )}
                  <Actions spec={spec} resolvedLabel={resolved} onResolved={onResolved} />
                </footer>
              )}
            </>
          )}

          {(spec.dismissible || showMenu) && (
            <div className="absolute top-3 right-3 flex items-center gap-0.5">
              {showMenu && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      aria-label={`${spec.title ?? "Card"} options`}
                      className="grid size-7 place-items-center rounded-full opacity-55 transition-opacity hover:bg-current/10 hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-2"
                    >
                      <MoreHorizontal size={16} />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="min-w-44">
                    {menuItems.map((a) => (
                      <DropdownMenuItem key={a.id} onSelect={() => void run(a)}>
                        {a.icon && <SpecIcon name={a.icon} size={14} />}
                        {a.label}
                      </DropdownMenuItem>
                    ))}
                    {menuItems.length > 0 && spec.archivable && <DropdownMenuSeparator />}
                    {spec.archivable && (
                      <DropdownMenuItem onSelect={() => leave("archived")}>
                        <Archive size={14} />
                        Archive
                      </DropdownMenuItem>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
              {spec.dismissible && (
                <button
                  type="button"
                  aria-label="Dismiss"
                  onClick={() => leave("dismissed")}
                  className="grid size-7 place-items-center rounded-full opacity-55 transition-opacity hover:bg-current/10 hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-2"
                >
                  <X size={15} />
                </button>
              )}
            </div>
          )}
        </article>
      </CardIdContext.Provider>
    </SurfaceProvider>
  );
}
