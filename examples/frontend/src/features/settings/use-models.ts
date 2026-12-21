import { useCallback, useEffect, useRef, useState } from "react";
import { api, apiErrorText } from "@/lib/api";
import type { ModelList, ModelListSource } from "@/lib/types";

type Result = {
  provider: string; // which provider these models belong to
  models: string[];
  source: ModelListSource | null;
  error: string | null;
  fetchedAt: number | null;
};

const EMPTY: Result = { provider: "", models: [], source: null, error: null, fetchedAt: null };

/**
 * The models `provider` serves right now, fetched from the backend
 * (POST /providers/models) whenever the provider — or the credentials being
 * tried — change.
 *
 *  - Never shows another provider's models: while a new provider's list is
 *    loading, `models` is empty and `loading` is true.
 *  - Out-of-order responses are discarded, so typing a key quickly can't
 *    leave an older answer on screen.
 *  - Debounced: typing an API key doesn't fire a request per keystroke.
 *  - `apiKey` / `baseUrl` are optional: leave them undefined to use the
 *    credentials the backend has saved (only valid for the saved provider).
 *    Pass `baseUrl: ""` to mean "the provider's default URL".
 */
export function useModels({
  provider,
  apiKey,
  baseUrl,
  enabled = true,
}: {
  provider: string;
  apiKey?: string;
  baseUrl?: string;
  enabled?: boolean;
}) {
  const [result, setResult] = useState<Result>(EMPTY);
  const [pending, setPending] = useState(false);
  const requestId = useRef(0);

  const run = useCallback(
    async (refresh: boolean) => {
      if (!provider) return;
      const id = ++requestId.current;
      setPending(true);
      try {
        const r = (await api.listModels({
          provider,
          api_key: apiKey || undefined,
          base_url_override: baseUrl,
          refresh,
        })) as ModelList;
        if (id !== requestId.current) return;
        setResult({
          provider,
          models: r.models,
          source: r.source,
          error: r.error,
          fetchedAt: r.fetched_at,
        });
      } catch (err) {
        if (id !== requestId.current) return;
        // The backend itself is unreachable (it never fails a lookup otherwise).
        setResult({
          provider,
          models: [],
          source: "fallback",
          error: apiErrorText(err),
          fetchedAt: null,
        });
      } finally {
        if (id === requestId.current) setPending(false);
      }
    },
    [provider, apiKey, baseUrl],
  );

  useEffect(() => {
    if (!enabled || !provider) return;
    const t = setTimeout(() => run(false), apiKey ? 500 : 150);
    return () => clearTimeout(t);
  }, [enabled, provider, apiKey, run]);

  const current = result.provider === provider;
  return {
    models: current ? result.models : [],
    source: current ? result.source : null,
    error: current ? result.error : null,
    fetchedAt: current ? result.fetchedAt : null,
    loading: enabled && !!provider && (pending || !current),
    /** Force a re-fetch, bypassing the backend's cache. */
    refresh: () => run(true),
  };
}
