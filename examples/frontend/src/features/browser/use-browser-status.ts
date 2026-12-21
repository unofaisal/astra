import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { keys } from "@/lib/query";

export type BrowserStatus = {
  enabled: boolean;
  installed: boolean;
  available: boolean;
  active_sessions: number;
  allow_private: boolean;
};

/** Can the server's agent use a browser? (Playwright installed and not switched off.) */
export function useBrowserStatus() {
  return useQuery({
    queryKey: keys.browser,
    queryFn: async () => (await api.browserStatus()) as BrowserStatus,
    retry: false,
    staleTime: 60_000,
  });
}
