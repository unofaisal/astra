import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { keys } from "@/lib/query";
import type { AgentConfig } from "@/lib/types";

/** The backend's saved runtime config (provider, default model, key status). */
export function useConfig() {
  return useQuery({
    queryKey: keys.config,
    queryFn: async () => (await api.getConfig()) as AgentConfig,
    staleTime: 30_000,
  });
}
