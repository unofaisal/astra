import { Plug, Plus } from "lucide-react";
import { useUi } from "@/app/ui-store";
import { useMcpServers } from "@/features/mcp/use-mcp-servers";
import { PanelEmpty, PanelFrame, PanelRow } from "./panel-frame";

const DOT: Record<string, string> = {
  connected: "bg-success",
  error: "bg-danger",
  signing_in: "bg-attention",
  disabled: "bg-subtle",
};

/** The tool servers (MCP) your agents can use, and whether they are healthy. */
export function ConnectionsPanel() {
  const openAccount = useUi((s) => s.openAccount);
  const { data, isPending, isError } = useMcpServers();
  const servers = data?.servers ?? [];

  return (
    <PanelFrame id="connections" icon={<Plug size={20} strokeWidth={1.8} />} title="Connections">
      {isPending ? (
        <div
          className="h-10 rounded-xl bg-fg/8 shimmer"
          role="status"
          aria-label="Loading"
          aria-busy="true"
        />
      ) : isError ? (
        <PanelEmpty>This backend can't manage tool connections yet.</PanelEmpty>
      ) : !data?.available ? (
        <PanelEmpty>MCP support isn't installed on the server.</PanelEmpty>
      ) : servers.length === 0 ? (
        <PanelEmpty>
          Connect a tool server — search, files, tickets, a database — and your agents can use it.
        </PanelEmpty>
      ) : (
        servers.map((s) => (
          <PanelRow key={s.name} onClick={() => openAccount("mcp")}>
            <span
              className={`size-2 shrink-0 rounded-full ${DOT[s.status] ?? "bg-subtle"}`}
              aria-hidden
            />
            <span className="min-w-0 flex-1 truncate">{s.name}</span>
            <span className="shrink-0 text-xs text-muted">
              {s.status === "connected"
                ? `${s.tools.filter((t) => t.enabled).length} tools`
                : s.status === "signing_in"
                  ? "signing in"
                  : s.needs_sign_in
                    ? "sign in"
                    : s.status}
            </span>
          </PanelRow>
        ))
      )}
      {!isPending && !isError && data?.available && (
        <button
          type="button"
          onClick={() => openAccount("mcp")}
          className="mt-3 flex items-center gap-1.5 text-xs text-muted hover:text-fg"
        >
          <Plus size={13} />
          {servers.length === 0 ? "Add a server" : "Manage"}
        </button>
      )}
    </PanelFrame>
  );
}
