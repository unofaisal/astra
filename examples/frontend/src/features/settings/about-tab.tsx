import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, XCircle } from "lucide-react";
import { APP_NAME } from "@/lib/brand";
import { BASE_URL, api } from "@/lib/api";
import { keys } from "@/lib/query";
import type { Health } from "@/lib/types";

function Line({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-4 rounded-2xl bg-fg/8 px-4 py-3 text-sm">
      <span className="w-28 shrink-0 text-xs text-muted">{label}</span>
      <span className="min-w-0 flex-1 truncate text-fg">{children}</span>
    </div>
  );
}

/** Which backend this is talking to, and whether it answers. */
export function AboutTab() {
  const health = useQuery({
    queryKey: keys.health,
    queryFn: async () => (await api.health()) as Health,
    refetchInterval: 30_000,
    retry: 1,
  });
  const ok = health.data?.status === "ok";

  return (
    <div className="space-y-2.5">
      <Line label="Backend">
        <span className="font-mono text-xs">{BASE_URL}</span>
      </Line>
      <Line label="Status">
        {health.isPending ? (
          "Checking…"
        ) : ok ? (
          <span className="inline-flex items-center gap-1.5 text-success">
            <CheckCircle2 size={14} /> Connected
          </span>
        ) : (
          <span className="inline-flex items-center gap-1.5 text-danger">
            <XCircle size={14} /> Not reachable
          </span>
        )}
      </Line>
      {health.data?.version && <Line label="Backend version">{health.data.version}</Line>}
      <Line label="Interface">{APP_NAME}</Line>
      <p className="px-1 pt-2 text-2xs leading-relaxed text-subtle">
        To point {APP_NAME} at another backend, set{" "}
        <code className="font-mono">VITE_ASTRA_API_URL</code> when building.
      </p>
    </div>
  );
}
