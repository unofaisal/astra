import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { keys } from "@/lib/query";
import type { SearchResults } from "@/lib/types";
import { useDebouncedValue } from "@/hooks/use-debounced-value";

export const MIN_QUERY = 2;

/** Search chats, group chats and projects as the person types. */
export function useSearch(rawQuery: string) {
  const q = useDebouncedValue(rawQuery.trim(), 220);
  const enabled = q.length >= MIN_QUERY;
  const query = useQuery({
    queryKey: keys.search(q),
    queryFn: async () => (await api.search(q)) as SearchResults,
    enabled,
    placeholderData: keepPreviousData, // keep the old results on screen while the next ones load
    staleTime: 30_000,
  });
  return {
    ...query,
    enabled,
    // True while the person has typed something we haven't searched for yet.
    pending: rawQuery.trim() !== q && rawQuery.trim().length >= MIN_QUERY,
  };
}
