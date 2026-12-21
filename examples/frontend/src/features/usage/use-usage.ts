import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { keys } from "@/lib/query";
import type { Usage } from "@/lib/types";

/** Tokens and estimated cost for the last `days` local days. */
export function useUsage(days = 30) {
  return useQuery({
    queryKey: keys.usage(days),
    queryFn: async () => (await api.getUsage(days)) as Usage,
    staleTime: 60_000,
  });
}

export const totalTokens = (b: { input_tokens: number; output_tokens: number }) =>
  b.input_tokens + b.output_tokens;

/** 1234 → "1.2k", 2_500_000 → "2.5M" */
export function compactNumber(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0).replace(/\.0$/, "")}k`;
  return `${(n / 1_000_000).toFixed(n < 10_000_000 ? 1 : 0).replace(/\.0$/, "")}M`;
}

/** "$0.00" for nothing yet, "<$0.01" for crumbs, else two decimals. */
export function formatCost(usd: number): string {
  if (usd <= 0) return "$0.00";
  if (usd < 0.01) return "<$0.01";
  return `$${usd.toFixed(2)}`;
}
