import { BarChart3 } from "lucide-react";
import { useUi } from "@/app/ui-store";
import { compactNumber, formatCost, totalTokens, useUsage } from "@/features/usage/use-usage";
import { PanelEmpty, PanelFrame } from "./panel-frame";

/** Seven days of tokens as bars: enough to see "busy" vs "quiet" at a glance. */
export function Sparkline({ values, label }: { values: number[]; label: string }) {
  const max = Math.max(...values, 1);
  return (
    <div role="img" aria-label={label} className="flex h-10 items-end gap-1">
      {values.map((v, i) => (
        <div
          key={i}
          className="flex-1 rounded-[3px] bg-fg/70"
          style={{
            height: `${Math.max(v === 0 ? 4 : 10, (v / max) * 100)}%`,
            opacity: v === 0 ? 0.25 : 1,
          }}
        />
      ))}
    </div>
  );
}

export function UsagePanel() {
  const openAccount = useUi((s) => s.openAccount);
  const { data, isPending, isError } = useUsage(7);

  return (
    <PanelFrame
      id="usage"
      icon={<BarChart3 size={20} strokeWidth={1.8} />}
      title="Usage, last 7 days"
    >
      {isPending ? (
        <div
          className="h-24 rounded-xl bg-fg/8 shimmer"
          role="status"
          aria-label="Loading"
          aria-busy="true"
        />
      ) : isError || !data ? (
        <PanelEmpty>Usage isn't available from this backend yet.</PanelEmpty>
      ) : (
        <button
          type="button"
          onClick={() => openAccount("usage")}
          className="block w-full text-left"
        >
          <div className="grid grid-cols-3 gap-2">
            <div className="rounded-[14px] bg-fg/9 p-3 text-sm text-muted">
              Tokens
              <b className="mt-1.5 block text-[25px] font-normal leading-none text-fg">
                {compactNumber(totalTokens(data.totals))}
              </b>
            </div>
            <div className="rounded-[14px] bg-fg/9 p-3 text-sm text-muted">
              Cost
              <b className="mt-1.5 block text-[25px] font-normal leading-none text-fg">
                {formatCost(data.totals.estimated_cost)}
              </b>
            </div>
            <div className="rounded-[14px] bg-fg/9 p-3 text-sm text-muted">
              Chats
              <b className="mt-1.5 block text-[25px] font-normal leading-none text-fg">
                {data.totals.chats}
              </b>
            </div>
          </div>
          <div className="mt-3">
            <Sparkline
              values={data.daily.map(totalTokens)}
              label="Tokens per day, oldest to newest"
            />
          </div>
        </button>
      )}
    </PanelFrame>
  );
}
