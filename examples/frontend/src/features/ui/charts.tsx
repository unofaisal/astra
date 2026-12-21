import { useId, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { Block } from "@/features/ui/spec";
import { useTokens } from "@/features/ui/tone";

type ChartBlock = Extract<Block, { type: "chart" }>;
type CalendarBlock = Extract<Block, { type: "calendar" }>;

/** 0 → a "nice" round ceiling for the y axis (4.3 → 5, 183 → 200). */
export function niceMax(max: number): number {
  if (max <= 0) return 1;
  const pow = 10 ** Math.floor(Math.log10(max));
  const n = max / pow;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * pow;
}

export function formatValue(v: number, unit = ""): string {
  const n = Math.abs(v) >= 100 ? Math.round(v).toLocaleString() : String(Math.round(v * 10) / 10);
  if (!unit) return n;
  return /^[$€£¥]$/.test(unit) ? `${unit}${n}` : `${n} ${unit}`;
}

/**
 * Bar and line charts without a charting library: thin rounded bars with the
 * last one emphasised, light gridlines, ticks on the right. Hover, touch or ←/→
 * reads a point out in text, so it is usable without a mouse and by screen readers.
 */
export function Chart({ block }: { block: ChartBlock }) {
  const t = useTokens();
  const id = useId();
  const { data } = block;
  const top = niceMax(Math.max(...data.map((d) => d.y), 0));
  const [sel, setSel] = useState<number | null>(null);
  const shown = sel ?? (block.highlightLast !== false ? data.length - 1 : null);
  const ticks = [top, top / 2, 0];
  // Up to five x labels, evenly spread, first and last included (09/01 … 09/29).
  const labelCount = Math.min(5, data.length);
  const labelAt = new Set(
    Array.from({ length: labelCount }, (_, k) =>
      labelCount === 1 ? 0 : Math.round((k * (data.length - 1)) / (labelCount - 1)),
    ),
  );
  const biggest = data.reduce((a, b) => (b.y > a.y ? b : a), data[0]);
  const move = (d: number) =>
    setSel((s) => Math.min(data.length - 1, Math.max(0, (s ?? data.length - 1) + d)));

  const H = 112;
  const pts = useMemo(
    () =>
      data.map(
        (d, i) =>
          [
            data.length === 1 ? 50 : (i / (data.length - 1)) * 100,
            100 - (d.y / top) * 100,
          ] as const,
      ),
    [data, top],
  );

  return (
    <figure className="m-0">
      {block.title && <figcaption className="mb-3 text-[15px]">{block.title}</figcaption>}
      <div
        role="img"
        tabIndex={0}
        aria-label={`${block.title ?? "Chart"}: ${data.length} values, highest ${formatValue(biggest.y, block.unit)} at ${biggest.x}. Use the arrow keys to read each value.`}
        aria-describedby={`${id}-read`}
        onKeyDown={(e) => {
          if (e.key === "ArrowRight") {
            e.preventDefault();
            move(1);
          } else if (e.key === "ArrowLeft") {
            e.preventDefault();
            move(-1);
          } else if (e.key === "Escape") setSel(null);
        }}
        onBlur={() => setSel(null)}
        className={`relative flex gap-3 rounded-lg focus-visible:outline-2 focus-visible:outline-offset-4 ${t.focus}`}
      >
        <div
          className="relative min-w-0 flex-1"
          style={{ height: H }}
          onMouseLeave={() => setSel(null)}
        >
          {[0, 50, 100].map((p) => (
            <span
              key={p}
              aria-hidden
              className={`absolute right-0 left-0 border-t ${t.hairline}`}
              style={{ top: `${p}%` }}
            />
          ))}
          {block.kind === "bar" ? (
            <div className="absolute inset-0 flex items-end justify-between gap-px">
              {data.map((d, i) => (
                <span
                  key={i}
                  className="group flex h-full min-w-0 flex-1 items-end justify-center"
                  onMouseEnter={() => setSel(i)}
                  onTouchStart={() => setSel(i)}
                >
                  <span
                    className={`w-[min(5px,70%)] rounded-full transition-[height,background-color] duration-(--motion-medium) ease-(--ease-out) ${i === shown ? t.barStrong : t.bar}`}
                    style={{ height: `${Math.max(d.y > 0 ? 2 : 0.5, (d.y / top) * 100)}%` }}
                  />
                </span>
              ))}
            </div>
          ) : (
            <svg
              viewBox="0 0 100 100"
              preserveAspectRatio="none"
              className="absolute inset-0 size-full overflow-visible"
              aria-hidden
            >
              <polyline
                points={pts.map(([x, y]) => `${x},${y}`).join(" ")}
                fill="none"
                stroke="currentColor"
                strokeOpacity={0.8}
                strokeWidth={1.6}
                vectorEffect="non-scaling-stroke"
                strokeLinejoin="round"
              />
              <rect
                x="0"
                y="0"
                width="100"
                height="100"
                fill="transparent"
                onMouseMove={(e) => {
                  const r = (e.currentTarget as SVGRectElement).getBoundingClientRect();
                  setSel(Math.round(((e.clientX - r.left) / r.width) * (data.length - 1)));
                }}
              />
            </svg>
          )}
          {block.kind === "line" && shown !== null && (
            <span
              aria-hidden
              className={`absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full ${t.barStrong}`}
              style={{ left: `${pts[shown][0]}%`, top: `${pts[shown][1]}%` }}
            />
          )}
        </div>
        <div
          aria-hidden
          className={`flex flex-col justify-between text-[15px] ${t.subtle}`}
          style={{ height: H, marginTop: -9, marginBottom: 9 }}
        >
          {ticks.map((v) => (
            <span key={v} className="leading-none">
              {formatValue(v, block.unit)}
            </span>
          ))}
        </div>
      </div>
      <div
        aria-hidden
        className={`mt-2.5 flex justify-between pr-[3.2rem] text-[14px] ${t.subtle}`}
      >
        {data.map((d, i) =>
          labelAt.has(i) ? (
            <span key={i} className="shrink-0">
              {d.x}
            </span>
          ) : null,
        )}
      </div>
      <p id={`${id}-read`} aria-live="polite" className={`mt-1.5 min-h-5 text-[13px] ${t.muted}`}>
        {shown !== null ? `${data[shown].x}: ${formatValue(data[shown].y, block.unit)}` : ""}
      </p>
    </figure>
  );
}

const DAYS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
const iso = (y: number, m: number, d: number) =>
  `${y}-${String(m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

/** A month grid you can page through. Marked days show a dot; choosing one lists what is on it. */
export function CalendarView({ block }: { block: CalendarBlock }) {
  const t = useTokens();
  const [y0, m0] = block.month.split("-").map(Number);
  const [cursor, setCursor] = useState({ y: y0, m: m0 - 1 });
  const [picked, setPicked] = useState<string | null>(null);
  const first = new Date(Date.UTC(cursor.y, cursor.m, 1));
  const days = new Date(Date.UTC(cursor.y, cursor.m + 1, 0)).getUTCDate();
  const lead = first.getUTCDay();
  const byDate = useMemo(() => {
    const map = new Map<string, CalendarBlock["marked"]>();
    for (const m of block.marked) map.set(m.date, [...(map.get(m.date) ?? []), m]);
    return map;
  }, [block.marked]);
  const title = first.toLocaleDateString("en-US", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
  const step = (d: number) => {
    const n = new Date(Date.UTC(cursor.y, cursor.m + d, 1));
    setCursor({ y: n.getUTCFullYear(), m: n.getUTCMonth() });
    setPicked(null);
  };
  const today = new Date().toISOString().slice(0, 10);
  const cells: (number | null)[] = [
    ...Array<null>(lead).fill(null),
    ...Array.from({ length: days }, (_, i) => i + 1),
  ];
  while (cells.length % 7) cells.push(null);
  const weeks = Array.from({ length: cells.length / 7 }, (_, w) => cells.slice(w * 7, w * 7 + 7));
  const items = picked ? (byDate.get(picked) ?? []) : [];
  return (
    <div>
      <div className="mb-2 flex items-center justify-between">
        <button
          type="button"
          aria-label="Previous month"
          onClick={() => step(-1)}
          className={`${t.btn.ghost} size-8 rounded-full`}
        >
          <ChevronLeft size={16} />
        </button>
        <span aria-live="polite" className="text-[15px]">
          {title}
        </span>
        <button
          type="button"
          aria-label="Next month"
          onClick={() => step(1)}
          className={`${t.btn.ghost} size-8 rounded-full`}
        >
          <ChevronRight size={16} />
        </button>
      </div>
      <div role="grid" aria-label={title} className="text-center text-[13px]">
        <div role="row" className="grid grid-cols-7">
          {DAYS.map((d) => (
            <span key={d} role="columnheader" className={`pb-1 ${t.subtle}`}>
              {d}
            </span>
          ))}
        </div>
        {weeks.map((week, w) => (
          <div key={w} role="row" className="grid grid-cols-7 gap-y-1">
            {week.map((day, k) => {
              if (day === null) return <span key={k} role="gridcell" aria-hidden />;
              const date = iso(cursor.y, cursor.m, day);
              const marks = byDate.get(date);
              const on = picked === date;
              return (
                <span
                  key={k}
                  role="gridcell"
                  aria-selected={on}
                  className="grid place-items-center"
                >
                  <button
                    type="button"
                    aria-pressed={on}
                    aria-label={`${date}${marks ? `, ${marks.length} event${marks.length > 1 ? "s" : ""}` : ""}`}
                    onClick={() => setPicked(on ? null : date)}
                    className={`relative grid size-8 place-items-center rounded-full transition-colors duration-(--motion-quick) focus-visible:outline-2 ${t.focus} ${on ? "bg-[#1c1c1e] text-white" : date === today ? `${t.well} font-medium` : t.wellHover}`}
                  >
                    {day}
                    {marks && (
                      <span
                        aria-hidden
                        className={`absolute bottom-0.5 size-1 rounded-full ${on ? "bg-white" : t.barStrong}`}
                      />
                    )}
                  </button>
                </span>
              );
            })}
          </div>
        ))}
      </div>
      {picked && (
        <ul className={`mt-3 space-y-1 border-t pt-3 text-[14px] ${t.hairline}`} aria-live="polite">
          {items.length ? (
            items.map((m, i) => <li key={i}>{m.label ?? "Marked"}</li>)
          ) : (
            <li className={t.muted}>Nothing on {picked}.</li>
          )}
        </ul>
      )}
    </div>
  );
}
