import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { keys } from "@/lib/query";
import type { McpOverview } from "@/lib/types";

/** The MCP server list, shared by the connections panel and the attention list. */
export function useMcpServers() {
  return useQuery({
    queryKey: keys.mcp,
    queryFn: async () => (await api.listMcp()) as McpOverview,
    staleTime: 15_000,
    refetchInterval: 30_000,
    // A backend without /mcp answers 404: that is "no feature", not an error to retry.
    retry: (count, err) => count < 2 && !/not found/i.test(String((err as Error)?.message)),
  });
}
