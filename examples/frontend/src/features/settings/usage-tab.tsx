import { useState } from "react";
import { useAppLocation } from "@/features/location/use-app-location";
import { useUi } from "@/app/ui-store";
import { Sparkline } from "@/features/panels/usage-panel";
import { compactNumber, formatCost, totalTokens, useUsage } from "@/features/usage/use-usage";

function Stat({ label, value, hint }: { label: string; value: string | number; hint?: string }) {
  return (
    <div className="rounded-2xl bg-fg/8 p-3.5">
      <div className="text-xs text-muted">{label}</div>
      <div className="mt-1 text-2xl text-fg tabular-nums">{value}</div>
      {hint && <div className="mt-0.5 text-2xs text-subtle">{hint}</div>}
    </div>
  );
}

const RANGES = [7, 30, 90] as const;

/** What you've used: tokens and estimated cost per day, model and chat. */
export function UsageTab() {
  const [days, setDays] = useState<(typeof RANGES)[number]>(30);
  const { data, isPending, isError, refetch } = useUsage(days);
  const { goChat } = useAppLocation();
  const closeAccount = useUi((s) => s.closeAccount);

  if (isPending)
    return (
      <p className="text-sm text-muted" role="status">
        Loading usage…
      </p>
    );
  if (isError || !data) {
    return (
      <p className="text-sm text-danger" role="alert">
        Couldn't load usage.{" "}
        <button type="button" className="underline" onClick={() => refetch()}>
          Try again
        </button>
      </p>
    );
  }
  const t = data.totals;

  return (
    <div className="space-y-6">
      <div role="tablist" aria-label="Time range" className="flex gap-1">
        {RANGES.map((r) => (
          <button
            key={r}
            role="tab"
            type="button"
            aria-selected={days === r}
            onClick={() => setDays(r)}
            className={`rounded-full px-3 py-1.5 text-xs transition-colors ${days === r ? "bg-fg text-bg" : "text-muted hover:text-fg"}`}
          >
            {r} days
          </button>
        ))}
      </div>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat
          label="Tokens"
          value={compactNumber(totalTokens(t))}
          hint={`${compactNumber(t.input_tokens)} in · ${compactNumber(t.output_tokens)} out`}
        />
        <Stat
          label="Estimated cost"
          value={formatCost(t.estimated_cost)}
          hint="From the provider's pricing"
        />
        <Stat label="Replies" value={t.messages} />
        <Stat
          label="Chats"
          value={t.chats}
          hint={data.groups.messages ? `+ ${data.groups.messages} group replies` : undefined}
        />
      </div>

      <section>
        <h3 className="mb-2 text-xs font-medium uppercase tracking-[0.14em] text-muted">
          Tokens per day
        </h3>
        <Sparkline
          values={data.daily.map(totalTokens)}
          label={`Tokens per day over the last ${days} days`}
        />
        <div className="mt-1 flex justify-between font-mono text-2xs text-subtle">
          <span>{data.from}</span>
          <span>{data.to}</span>
        </div>
      </section>

      {data.by_model.length > 0 && (
        <section>
          <h3 className="mb-2 text-xs font-medium uppercase tracking-[0.14em] text-muted">
            By model
          </h3>
          <ul className="space-y-1">
            {data.by_model.map((m) => (
              <li
                key={m.model}
                className="flex items-center gap-3 rounded-xl bg-fg/8 px-3 py-2 text-sm"
              >
                <span className="min-w-0 flex-1 truncate font-mono text-xs text-fg">{m.model}</span>
                <span className="text-xs text-muted tabular-nums">
                  {compactNumber(totalTokens(m))} tokens
                </span>
                <span className="w-14 text-right text-xs text-muted tabular-nums">
                  {formatCost(m.estimated_cost)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {data.top_chats.length > 0 && (
        <section>
          <h3 className="mb-2 text-xs font-medium uppercase tracking-[0.14em] text-muted">
            Biggest chats
          </h3>
          <ul className="space-y-1">
            {data.top_chats.map((c) => (
              <li key={c.session_id}>
                <button
                  type="button"
                  onClick={() => {
                    closeAccount();
                    goChat({ session: c.session_id });
                  }}
                  className="flex w-full items-center gap-3 rounded-xl bg-fg/8 px-3 py-2 text-left text-sm transition-colors hover:bg-fg/14"
                >
                  <span className="min-w-0 flex-1 truncate text-fg">
                    {c.title || "Untitled chat"}
                  </span>
                  <span className="text-xs text-muted tabular-nums">
                    {compactNumber(totalTokens(c))} tokens
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {t.messages === 0 && data.groups.messages === 0 && (
        <p className="text-sm text-muted">Nothing used in this period yet.</p>
      )}
    </div>
  );
}
