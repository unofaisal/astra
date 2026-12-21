import { useCallback, useEffect, useRef, useState } from "react";
import { api, apiErrorText } from "@/lib/api";
import type { McpOverview, McpServer, McpTestResult } from "@/lib/types";

type Headers = Record<string, string | null>;
type AuthChoice = "none" | "headers" | "oauth";

/** What the agents can see: changes when a server is added/removed/toggled or its tools change. */
const toolSignature = (servers: McpServer[]) =>
  servers
    .map(
      (s) =>
        `${s.name}:${s.status}:${s.tools
          .filter((t) => t.enabled)
          .map((t) => t.name)
          .join(",")}`,
    )
    .join("|");

/**
 * MCP server list + actions. Every mutating call returns the server's fresh
 * view from the backend and replaces it in place, so the list never drifts
 * from what the backend actually holds.
 *
 * `onToolsChanged` fires after anything that can change which tools exist
 * (add / remove / enable / per-tool switches / refresh / trust), so agent
 * tool pickers elsewhere can reload their list.
 *
 * Actions throw on failure with a message fit for the UI; callers show it
 * next to the control that was used.
 */
export function useMcp(onToolsChanged?: () => void) {
  const [state, setState] = useState<{
    loaded: boolean;
    supported: boolean; // false on a backend that predates /mcp
    available: boolean;
    allowPrivate: boolean;
    servers: McpServer[];
    error: string | null;
  }>({
    loaded: false,
    supported: true,
    available: true,
    allowPrivate: true,
    servers: [],
    error: null,
  });

  const lastSignature = useRef("");
  const reload = useCallback(async () => {
    try {
      const o = (await api.listMcp()) as McpOverview;
      // A server finishing its sign-in (or dropping) changes the available
      // tools without any call of ours: tell the agent pickers.
      const sig = toolSignature(o.servers);
      if (lastSignature.current !== "" && sig !== lastSignature.current) onToolsChanged?.();
      lastSignature.current = sig === "" ? "none" : sig;
      setState({
        loaded: true,
        supported: true,
        available: o.available,
        allowPrivate: o.allow_private_hosts,
        servers: o.servers,
        error: null,
      });
    } catch (err) {
      const text = apiErrorText(err);
      setState((s) => ({
        ...s,
        loaded: true,
        supported: !/not found/i.test(text),
        error: text,
      }));
    }
  }, [onToolsChanged]);

  useEffect(() => {
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const apply = useCallback(
    (server: McpServer) => {
      setState((s) => ({
        ...s,
        servers: s.servers.some((x) => x.name === server.name)
          ? s.servers.map((x) => (x.name === server.name ? server : x))
          : [...s.servers, server],
      }));
      onToolsChanged?.();
    },
    [onToolsChanged],
  );

  const test = useCallback(
    async (url: string, headers: Headers, name?: string): Promise<McpTestResult> => {
      try {
        return (await api.testMcp({ url, headers, name })) as McpTestResult;
      } catch (err) {
        return { ok: false, error: apiErrorText(err), tools: [] };
      }
    },
    [],
  );

  return {
    ...state,
    reload,
    test,
    /** Resolves with the login page to open when the server needs a sign-in
     * (the connection then finishes by itself once the person approves),
     * or null when it connected right away. */
    add: async (
      name: string,
      url: string,
      headers: Headers,
      auth: AuthChoice,
    ): Promise<string | null> => {
      const r = (await api.addMcp({ name, url, headers, auth })) as
        McpServer | { status: "sign_in_required"; authorization_url: string };
      if (r.status === "sign_in_required") {
        await reload();
        return (r as { authorization_url: string }).authorization_url;
      }
      apply(r as McpServer);
      return null;
    },
    /** Sign in again to a saved server; resolves with the login page to open. */
    authorize: async (name: string): Promise<string | null> => {
      const r = (await api.authorizeMcp(name)) as
        McpServer | { status: "sign_in_required"; authorization_url: string };
      if (r.status === "sign_in_required") {
        await reload();
        return (r as { authorization_url: string }).authorization_url;
      }
      apply(r as McpServer);
      return null;
    },
    update: async (name: string, url: string, headers: Headers) =>
      apply((await api.updateMcp(name, { url, headers })) as McpServer),
    setEnabled: async (name: string, enabled: boolean) =>
      apply((await api.patchMcp(name, { enabled })) as McpServer),
    setDeniedTools: async (name: string, denied_tools: string[]) =>
      apply((await api.patchMcp(name, { denied_tools })) as McpServer),
    refresh: async (name: string) => apply((await api.refreshMcp(name)) as McpServer),
    trust: async (name: string) => apply((await api.trustMcp(name)) as McpServer),
    remove: async (name: string) => {
      await api.deleteMcp(name);
      setState((s) => ({ ...s, servers: s.servers.filter((x) => x.name !== name) }));
      onToolsChanged?.();
    },
  };
}

export type McpApi = ReturnType<typeof useMcp>;
