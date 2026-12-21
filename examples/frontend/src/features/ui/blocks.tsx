import { createContext, memo, useContext, useId, useState, type ReactNode } from "react";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Info,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  TriangleAlert,
} from "lucide-react";
import type { ActionSpec, Block, FormSpec, ListItem, Tone } from "@/features/ui/spec";
import { ActionButton, useActionRunner } from "@/features/ui/actions";
import { CalendarView, Chart } from "@/features/ui/charts";
import { FormView, type FormSubmit } from "@/features/ui/form";
import { CardIdContext } from "@/features/ui/card-context";
import { displayValue, stepsOf, visibleFields } from "@/features/ui/form-logic";
import { useUiState } from "@/features/ui/ui-state";
import { SpecIcon } from "@/features/ui/icons";
import { useTokens } from "@/features/ui/tone";

/** Where a form's answers go. The chat, the home column and a dialog each provide their own. */
const FormHostContext = createContext<(spec: FormSpec) => FormSubmit>(() => async () => ({
  ok: true,
}));
export const FormHostProvider = FormHostContext.Provider;

/** `**bold**` marks the words that stay bright when a sentence is otherwise muted (Hark's "$2,312 spent this month"). */
function Marked({ text, lead }: { text: string; lead?: boolean }) {
  const t = useTokens();
  const parts = text.split(/(\*\*[^*]+\*\*)/g).filter(Boolean);
  return (
    <>
      {parts.map((p, i) =>
        p.startsWith("**") ? (
          <strong key={i} className={`font-normal ${t.fg}`}>
            {p.slice(2, -2)}
          </strong>
        ) : (
          <span key={i} className={lead ? t.lead : undefined}>
            {p}
          </span>
        ),
      )}
    </>
  );
}

const SIZE = { sm: "text-[13.5px]", md: "text-[15.5px]", lg: "text-[17px]" } as const;

function Stats({ items }: { items: Extract<Block, { type: "stats" }>["items"] }) {
  const t = useTokens();
  return (
    <dl className="grid grid-cols-[repeat(auto-fit,minmax(8.5rem,1fr))] gap-x-8 gap-y-4">
      {items.map((s, i) => (
        <div key={i} className="min-w-0 [container-type:inline-size]">
          <dt className="text-[15px]">{s.label}</dt>
          <dd className="mt-1 text-[clamp(24px,19cqw,42px)] leading-none font-light tracking-tight whitespace-nowrap">
            {s.value}
          </dd>
          {s.delta && (
            <dd
              className={`mt-1.5 inline-block rounded-full px-2 py-0.5 text-[12.5px] ${t.tone[s.tone ?? "neutral"]}`}
            >
              {s.delta}
            </dd>
          )}
          {s.hint && <dd className={`mt-1 text-[13px] ${t.muted}`}>{s.hint}</dd>}
        </div>
      ))}
    </dl>
  );
}

function Progress({ items }: { items: Extract<Block, { type: "progress" }>["items"] }) {
  const t = useTokens();
  return (
    <div className="space-y-4">
      {items.map((p, i) => {
        const steps = p.steps;
        const clamp = (n: number) => Math.min(1, Math.max(0, n));
        // With named steps and a current step the bar sits on that step; otherwise it is value / max.
        const pct = Math.round(
          clamp(
            steps && p.step !== undefined ? p.step / (steps.length - 1) : p.value / (p.max ?? 1),
          ) * 100,
        );
        return (
          <div key={i}>
            <div className="mb-2 flex items-baseline justify-between gap-3 text-[15px]">
              <span className="min-w-0 truncate">{p.label}</span>
              {p.caption && <span className={`shrink-0 text-[13px] ${t.muted}`}>{p.caption}</span>}
            </div>
            <div
              role="progressbar"
              aria-label={p.label}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={pct}
              className={`h-1.5 overflow-hidden rounded-full ${t.track}`}
            >
              <div
                className={`h-full rounded-full ${t.barStrong} transition-[width] duration-(--motion-slow) ease-(--ease-out)`}
                style={{ width: `${pct}%` }}
              />
            </div>
            {steps && (
              <ol className="mt-1.5 flex justify-between text-[13.5px]">
                {steps.map((s, k) => (
                  <li
                    key={k}
                    aria-current={k === p.step ? "step" : undefined}
                    className={k <= (p.step ?? 0) ? t.fg : t.subtle}
                  >
                    {s}
                  </li>
                ))}
              </ol>
            )}
          </div>
        );
      })}
    </div>
  );
}

function Thumb({ item, size }: { item: ListItem; size: number }) {
  const t = useTokens();
  if (item.image)
    return (
      <img
        src={item.image}
        alt=""
        loading="lazy"
        referrerPolicy="no-referrer"
        className="shrink-0 rounded-xl object-cover"
        style={{ width: size, height: size * 1.25 }}
      />
    );
  if (item.icon)
    return (
      <span
        className={`grid shrink-0 place-items-center rounded-full ${t.well}`}
        style={{ width: size * 0.62, height: size * 0.62 }}
      >
        <SpecIcon name={item.icon} size={size * 0.34} />
      </span>
    );
  return null;
}

function Items({ block }: { block: Extract<Block, { type: "list" }> }) {
  const t = useTokens();
  const run = useActionRunner();
  const [checked, setChecked] = useState<Record<string, boolean>>({});
  if (block.items.length === 0)
    return <p className={`text-[14.5px] ${t.muted}`}>{block.empty ?? "Nothing here yet."}</p>;
  const acts = (it: ListItem) =>
    it.actions?.length ? (
      <div className="flex shrink-0 gap-1.5">
        {it.actions.map((a) => (
          <ActionButton key={a.id} action={a} size="sm" />
        ))}
      </div>
    ) : null;
  return (
    <ul className="space-y-2">
      {block.items.map((it) => {
        if (block.variant === "tiles") {
          return (
            <li key={it.id} className={`flex items-center gap-3 rounded-2xl p-2 ${t.well}`}>
              <Thumb item={it} size={56} />
              <div className="min-w-0 flex-1 py-0.5">
                <p className="line-clamp-2 text-[15.5px] leading-snug font-normal">{it.title}</p>
                {it.subtitle && (
                  <p className={`mt-0.5 line-clamp-2 text-[12.5px] leading-snug ${t.muted}`}>
                    {it.subtitle}
                  </p>
                )}
                {it.meta && (
                  <p className={`mt-0.5 truncate text-[12.5px] ${t.subtle}`}>{it.meta}</p>
                )}
              </div>
              {acts(it)}
            </li>
          );
        }
        if (block.variant === "tasks") {
          const on = checked[it.id] ?? it.checked ?? false;
          return (
            <li key={it.id} className={`flex items-center gap-3 rounded-xl px-3 py-2.5 ${t.well}`}>
              <button
                type="button"
                role="checkbox"
                aria-checked={on}
                aria-label={`${it.title}${on ? ", done" : ""}`}
                onClick={() => {
                  setChecked((c) => ({ ...c, [it.id]: !on }));
                  const a = it.actions?.[0];
                  if (!on && a?.message) void run(a);
                }}
                className={`grid size-6 shrink-0 place-items-center rounded-full border transition-colors duration-(--motion-quick) focus-visible:outline-2 ${t.focus} ${on ? "border-transparent bg-[#1f9d55] text-white" : t.hairline}`}
              >
                {on && <Check size={14} />}
              </button>
              <span
                className={`min-w-0 flex-1 text-[15px] leading-snug transition-opacity ${on ? "line-through opacity-50" : ""}`}
              >
                {it.title}
                {it.subtitle && (
                  <span className={`block text-[13px] ${t.muted}`}>{it.subtitle}</span>
                )}
              </span>
              {it.meta && <span className={`shrink-0 text-[13px] ${t.muted}`}>{it.meta}</span>}
            </li>
          );
        }
        if (block.variant === "transactions") {
          const neg = it.value?.trim().startsWith("-") || it.tone === "danger";
          return (
            <li key={it.id} className="flex items-center gap-3 py-1">
              <span
                className={`grid size-9 shrink-0 place-items-center rounded-full text-[14px] ${t.well}`}
              >
                {it.icon ? (
                  <SpecIcon name={it.icon} size={16} />
                ) : (
                  it.title.slice(0, 1).toUpperCase()
                )}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15px]">{it.title}</span>
                {(it.subtitle ?? it.meta) && (
                  <span className={`block truncate text-[13px] ${t.muted}`}>
                    {it.subtitle ?? it.meta}
                  </span>
                )}
              </span>
              <span className={`shrink-0 text-[15px] tabular-nums ${neg ? "" : "text-success"}`}>
                {it.value}
              </span>
            </li>
          );
        }
        return (
          <li key={it.id} className={`flex items-center gap-3 rounded-xl px-3 py-2.5 ${t.well}`}>
            <Thumb item={it} size={40} />
            <span className="min-w-0 flex-1 text-[15px] leading-snug">
              {it.title}
              {it.subtitle && <span className={`block text-[13px] ${t.muted}`}>{it.subtitle}</span>}
            </span>
            {(it.value ?? it.meta) && (
              <span className={`shrink-0 text-[14px] ${t.muted}`}>{it.value ?? it.meta}</span>
            )}
            {acts(it)}
          </li>
        );
      })}
    </ul>
  );
}

function DataTable({ block }: { block: Extract<Block, { type: "table" }> }) {
  const t = useTokens();
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-[14.5px]">
        {block.caption && (
          <caption className={`pb-2 text-left text-[13px] ${t.muted}`}>{block.caption}</caption>
        )}
        <thead>
          <tr>
            {block.columns.map((c) => (
              <th
                key={c.key}
                scope="col"
                className={`pb-2.5 font-normal ${t.muted} ${c.align === "right" ? "text-right" : "text-left"}`}
              >
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {block.rows.map((r, i) => (
            <tr key={i} className={`border-t ${t.hairline}`}>
              {block.columns.map((c, k) =>
                k === 0 ? (
                  <th key={c.key} scope="row" className="py-2.5 pr-3 text-left font-normal">
                    {r[c.key]}
                  </th>
                ) : (
                  <td
                    key={c.key}
                    className={`py-2.5 pl-3 ${c.align === "right" ? "text-right tabular-nums" : ""}`}
                  >
                    {r[c.key]}
                  </td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Kv({ rows }: { rows: Extract<Block, { type: "kv" }>["rows"] }) {
  const t = useTokens();
  return (
    <dl className="space-y-2.5">
      {rows.map((r, i) => (
        <div
          key={i}
          className={`flex items-baseline justify-between gap-4 text-[16px] ${r.divider ? `border-t pt-3 ${t.hairline}` : ""}`}
        >
          <dt className={r.muted ? t.subtle : undefined}>{r.label}</dt>
          <dd className={`min-w-0 text-right ${r.strong ? "font-medium" : ""}`}>{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Media({ block }: { block: Extract<Block, { type: "media" }> }) {
  const t = useTokens();
  const run = useActionRunner();
  const [playing, setPlaying] = useState(block.playing ?? false);
  const fire = (id: string) => {
    const a = block.actions?.find((x) => x.id === id);
    if (a) void run(a);
  };
  const btn = `${t.btn.ghost} size-10 rounded-full`;
  return (
    <div className={`flex items-center gap-3 rounded-2xl p-2.5 ${t.well}`}>
      {block.image ? (
        <img
          src={block.image}
          alt=""
          referrerPolicy="no-referrer"
          className="size-14 shrink-0 rounded-xl object-cover"
        />
      ) : (
        <span className={`grid size-14 shrink-0 place-items-center rounded-xl ${t.well}`}>
          <SpecIcon name="music" size={22} />
        </span>
      )}
      <div className="min-w-0 flex-1">
        <p className="truncate text-[15.5px]">{block.title}</p>
        {block.subtitle && <p className={`truncate text-[13px] ${t.muted}`}>{block.subtitle}</p>}
        {block.progress !== undefined && (
          <div
            role="progressbar"
            aria-label="Playback"
            aria-valuenow={Math.round(block.progress * 100)}
            aria-valuemin={0}
            aria-valuemax={100}
            className={`mt-2 h-1 overflow-hidden rounded-full ${t.track}`}
          >
            <div
              className={`h-full ${t.barStrong}`}
              style={{ width: `${Math.round(block.progress * 100)}%` }}
            />
          </div>
        )}
      </div>
      <div className="flex shrink-0 items-center">
        <button type="button" aria-label="Previous" className={btn} onClick={() => fire("prev")}>
          <SkipBack size={16} />
        </button>
        <button
          type="button"
          aria-label={playing ? "Pause" : "Play"}
          aria-pressed={playing}
          className={`${btn} ${t.fg}`}
          onClick={() => {
            fire(playing ? "pause" : "play");
            setPlaying((p) => !p);
          }}
        >
          {playing ? <Pause size={18} /> : <Play size={18} />}
        </button>
        <button type="button" aria-label="Next" className={btn} onClick={() => fire("next")}>
          <SkipForward size={16} />
        </button>
      </div>
    </div>
  );
}

const NOTICE_ICON: Record<Tone, typeof Info> = {
  neutral: Info,
  info: Info,
  running: Info,
  success: CheckCircle2,
  warning: TriangleAlert,
  danger: AlertCircle,
};

function Disclosure({
  title,
  defaultOpen,
  children,
}: {
  title: string;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const t = useTokens();
  const id = useId();
  const [open, setOpen] = useState(defaultOpen ?? false);
  return (
    <div className={`rounded-2xl border ${t.hairline}`}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((o) => !o)}
        className={`flex w-full items-center justify-between gap-3 rounded-2xl px-4 py-3 text-left text-[15px] focus-visible:outline-2 ${t.focus}`}
      >
        {title}
        <ChevronDown
          size={16}
          className={`transition-transform duration-(--motion-fast) ease-(--ease-out) ${open ? "rotate-180" : ""}`}
        />
      </button>
      <div
        id={id}
        role="region"
        aria-label={title}
        hidden={!open}
        className="px-4 pb-4 animate-enter"
      >
        {open && children}
      </div>
    </div>
  );
}

function Tabs({ block }: { block: Extract<Block, { type: "tabs" }> }) {
  const t = useTokens();
  const [i, setI] = useState(0);
  const tab = block.tabs[Math.min(i, block.tabs.length - 1)];
  const go = (d: number) => setI((x) => (x + d + block.tabs.length) % block.tabs.length);
  const pager = block.variant === "pager";
  return (
    <div>
      {pager ? (
        <div className="mb-3 flex items-center justify-between">
          <button
            type="button"
            aria-label="Previous"
            onClick={() => go(-1)}
            className={`${t.btn.ghost} size-7 rounded-full`}
          >
            <ChevronLeft size={15} />
          </button>
          <span aria-live="polite" className="text-[15px]">
            {tab.label}
          </span>
          <button
            type="button"
            aria-label="Next"
            onClick={() => go(1)}
            className={`${t.btn.ghost} size-7 rounded-full`}
          >
            <ChevronRight size={15} />
          </button>
        </div>
      ) : (
        <div
          role="tablist"
          className={`mb-3 flex gap-1 rounded-full p-1 ${t.well}`}
          onKeyDown={(e) => {
            if (e.key === "ArrowRight") go(1);
            else if (e.key === "ArrowLeft") go(-1);
          }}
        >
          {block.tabs.map((x, k) => (
            <button
              key={x.id}
              type="button"
              role="tab"
              aria-selected={k === i}
              tabIndex={k === i ? 0 : -1}
              onClick={() => setI(k)}
              className={`h-8 flex-1 rounded-full px-3 text-[13.5px] transition-colors duration-(--motion-quick) focus-visible:outline-2 ${t.focus} ${k === i ? "bg-white text-[#15161a] shadow-sm" : `${t.muted} ${t.wellHover}`}`}
            >
              {x.label}
            </button>
          ))}
        </div>
      )}
      <div role={pager ? undefined : "tabpanel"} key={tab.id} className="animate-enter">
        <BlockList blocks={tab.blocks} />
      </div>
    </div>
  );
}

function FormBlock({ block }: { block: Extract<Block, { type: "form" }> }) {
  const host = useContext(FormHostContext);
  const t = useTokens();
  const cardId = useContext(CardIdContext);
  const key = cardId ? `${cardId}/${block.form.id}` : null;
  const done = useUiState((s) => (key ? s.submitted[key] : undefined));
  const [said, setSaid] = useState<string | undefined>(undefined);
  const submit: FormSubmit = async (values, files) => {
    const out = await host(block.form)(values, files);
    if (key && !(out && out.ok === false)) {
      const rows = stepsOf(block.form)
        .flatMap((st) => visibleFields(st.fields, values))
        .map((f) => ({ label: f.label, value: displayValue(f, values, files) }));
      setSaid((out && out.message) || undefined);
      useUiState.getState().setSubmitted(key, rows);
    }
    return out;
  };
  if (done) {
    return (
      <div role="status" className="animate-enter">
        <p className="flex items-center gap-2 text-[15px]">
          <span className="grid size-6 place-items-center rounded-full bg-success/20 text-success">
            <Check size={14} />
          </span>
          {block.form.successMessage ?? said ?? "Submitted"}
        </p>
        {done.rows.length > 0 && (
          <dl className={`mt-2.5 space-y-1 text-[14px] ${t.muted}`}>
            {done.rows.map((r, i) => (
              <div key={i} className="flex justify-between gap-4">
                <dt>{r.label}</dt>
                <dd className={`min-w-0 truncate text-right ${t.fg}`}>{r.value}</dd>
              </div>
            ))}
          </dl>
        )}
        <button
          type="button"
          onClick={() => useUiState.getState().clearSubmitted(key!)}
          className={`mt-2.5 text-[13px] underline underline-offset-2 hover:opacity-80 ${t.muted}`}
        >
          Change and send again
        </button>
      </div>
    );
  }
  return <FormView spec={block.form} onSubmit={submit} />;
}

export const BlockView = memo(function BlockView({ block }: { block: Block }) {
  const t = useTokens();
  switch (block.type) {
    case "text":
      return (
        <p className={`leading-snug ${SIZE[block.size ?? "md"]}`}>
          <Marked text={block.text} lead={block.lead} />
        </p>
      );
    case "stats":
      return <Stats items={block.items} />;
    case "chart":
      return <Chart block={block} />;
    case "progress":
      return <Progress items={block.items} />;
    case "list":
      return <Items block={block} />;
    case "table":
      return <DataTable block={block} />;
    case "kv":
      return <Kv rows={block.rows} />;
    case "calendar":
      return <CalendarView block={block} />;
    case "media":
      return <Media block={block} />;
    case "form":
      return <FormBlock block={block} />;
    case "tabs":
      return <Tabs block={block} />;
    case "section":
      return (
        <Disclosure title={block.title} defaultOpen={block.defaultOpen}>
          <BlockList blocks={block.blocks} />
        </Disclosure>
      );
    case "notice": {
      const Icon = NOTICE_ICON[block.tone];
      return (
        <p
          role={block.tone === "danger" ? "alert" : "status"}
          className={`flex items-start gap-2.5 rounded-xl px-3.5 py-2.5 text-[14.5px] leading-snug ${t.tone[block.tone]}`}
        >
          <Icon size={16} className="mt-0.5 shrink-0" />
          {block.text}
        </p>
      );
    }
    case "buttons":
      return (
        <div className="flex flex-wrap gap-2">
          {block.actions.map((a: ActionSpec) => (
            <ActionButton key={a.id} action={a} />
          ))}
        </div>
      );
    case "divider":
      return <hr className={`border-t ${t.hairline}`} />;
  }
});

/** A stack of blocks. The one place block types turn into UI. */
export function BlockList({ blocks }: { blocks: Block[] }) {
  return (
    <div className="space-y-4">
      {blocks.map((b, i) => (
        <BlockView key={i} block={b} />
      ))}
    </div>
  );
}
