import { QueryClient } from "@tanstack/react-query";

/**
 * Server state (lists the backend owns: chats, projects, MCP servers,
 * search) goes through TanStack Query: cached, de-duplicated and refetched
 * after mutations. Live streaming state (a chat that is replying right now)
 * does NOT — it is not cache state — and stays in its own reducers.
 */
export function createQueryClient({ retry = 1 }: { retry?: number | false } = {}) {
  return new QueryClient({
    defaultOptions: {
      queries: { staleTime: 15_000, retry, refetchOnWindowFocus: true },
    },
  });
}

/** One place for every query key, so invalidation can't drift from usage. */
export const keys = {
  sessions: ["sessions"] as const,
  sessionRows: (params: { limit?: number; projectId?: string } = {}) => ["sessions", "rows", params] as const,
  projects: ["projects"] as const,
  project: (id: string) => ["projects", id] as const,
  search: (q: string) => ["search", q] as const,
  mcp: ["mcp"] as const,
  health: ["health"] as const,
  usage: (days: number) => ["usage", days] as const,
  config: ["config"] as const,
  browser: ["browser"] as const,
  panels: ["panels"] as const,
  weather: (lat: number, lon: number, unit: string) => ["weather", lat, lon, unit] as const,
};
