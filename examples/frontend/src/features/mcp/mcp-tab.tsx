import { useCallback, useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { keys } from "@/lib/query";
import {
  AlertTriangle,
  Check,
  ChevronRight,
  ExternalLink,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from "lucide-react";
import { apiErrorText } from "@/lib/api";
import {
  authModeFor,
  buildHeaders,
  formProblem,
  suggestName,
  type AuthMode,
  type HeaderRow,
} from "@/features/mcp/mcp-util";
import type { McpServer, McpTestResult } from "@/lib/types";
import { useGroupsContext } from "@/features/groups/use-groups";
import { useMcp, type McpApi } from "@/features/mcp/use-mcp";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field } from "@/components/ui/form-fields";

function hostOf(url: string): string {
  try {
    const u = new URL(url);
    return u.host + (u.pathname !== "/" ? u.pathname : "");
  } catch {
    return url;
  }
}

/** The sign-in setup check: which step works from this backend, and which doesn't. */
function StepList({ steps }: { steps: { name: string; ok: boolean; detail: string }[] }) {
  return (
    <ul className="mt-2 space-y-0.5 border-t border-current/10 pt-2 text-2xs">
      {steps.map((s, i) => (
        <li key={i} className="flex items-start gap-1.5">
          {s.ok ? (
            <Check size={11} className="mt-0.5 shrink-0 text-success" />
          ) : (
            <X size={11} className="mt-0.5 shrink-0 text-danger" />
          )}
          <span className="text-fg">
            {s.name}
            <span className="text-muted"> — {s.detail}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

function StatusDot({ status }: { status: McpServer["status"] }) {
  const tone =
    status === "connected"
      ? "bg-success"
      : status === "error"
        ? "bg-danger"
        : status === "signing_in"
          ? "bg-attention"
          : "bg-subtle";
  return (
    <span
      role="img"
      aria-label={status}
      title={status}
      className={`mt-1.5 size-2 shrink-0 rounded-full ${tone}`}
    />
  );
}

/** Open the login page in a new tab. The tab must be opened synchronously
 * inside the click (before any await) or browsers block it as a popup, so
 * callers open a blank tab first and point it at the login page later. */
function openBlankTab(): Window | null {
  try {
    return window.open("about:blank", "_blank");
  } catch {
    return null;
  }
}

function pointTab(tab: Window | null, url: string): boolean {
  if (!tab || tab.closed) return false;
  tab.location.href = url;
  return true;
}

// ── one server in the list ──────────────────────────────────────────

function ServerCard({
  server,
  mcp,
  onEdit,
}: {
  server: McpServer;
  mcp: McpApi;
  onEdit: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const readOnly = server.source === "config";

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(apiErrorText(err));
    } finally {
      setBusy(false);
    }
  };

  const enabledCount = server.tools.filter((t) => t.enabled).length;
  const summary =
    server.status === "connected"
      ? `${enabledCount} of ${server.tools.length} tool${server.tools.length === 1 ? "" : "s"} on`
      : server.status === "disabled"
        ? "Disabled"
        : server.status === "signing_in"
          ? "Waiting for sign-in"
          : server.needs_sign_in
            ? "Sign-in needed"
            : "Not connected";
  const signingIn = server.status === "signing_in";

  const signInAgain = async () => {
    const tab = openBlankTab();
    setBusy(true);
    setError(null);
    try {
      const url = await mcp.authorize(server.name);
      if (url && !pointTab(tab, url))
        setError("Your browser blocked the new tab. Use “Open sign-in page”.");
      if (!url) tab?.close();
    } catch (err) {
      tab?.close();
      setError(apiErrorText(err));
    } finally {
      setBusy(false);
    }
  };

  const setToolEnabled = (remoteName: string, enabled: boolean) =>
    run(() =>
      mcp.setDeniedTools(
        server.name,
        server.tools
          .filter((t) => (t.remote_name === remoteName ? !enabled : !t.enabled))
          .map((t) => t.remote_name),
      ),
    );
  const setAll = (enabled: boolean) =>
    run(() =>
      mcp.setDeniedTools(server.name, enabled ? [] : server.tools.map((t) => t.remote_name)),
    );

  return (
    <div className="rounded-md border border-border bg-elevated/60">
      <div className="flex items-start gap-3 p-3">
        <StatusDot status={server.status} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate text-sm text-fg">{server.name}</span>
            {readOnly && <Badge>from config</Badge>}
            {server.status === "disabled" && <Badge tone="attention">disabled</Badge>}
          </div>
          <p className="truncate text-xs text-muted" title={server.url}>
            {hostOf(server.url)} · {summary}
          </p>
        </div>
        {!readOnly && (
          <label className="mt-0.5 flex shrink-0 cursor-pointer items-center gap-1.5 text-2xs text-muted">
            <input
              type="checkbox"
              role="switch"
              checked={server.enabled}
              disabled={busy || signingIn}
              onChange={(e) => run(() => mcp.setEnabled(server.name, e.target.checked))}
            />
            On
          </label>
        )}
        {server.enabled && !signingIn && (
          <Button
            variant="ghost"
            size="icon-sm"
            disabled={busy}
            onClick={() => run(() => mcp.refresh(server.name))}
            aria-label={`Reconnect ${server.name}`}
            title="Reconnect and re-read the tool list"
          >
            {busy ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
          </Button>
        )}
        {!readOnly && (
          <>
            {server.auth !== "oauth" && (
              <Button
                variant="ghost"
                size="icon-sm"
                onClick={onEdit}
                aria-label={`Edit ${server.name}`}
              >
                <Pencil size={14} />
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={() => setConfirmDelete(true)}
              aria-label={`Remove ${server.name}`}
            >
              <Trash2 size={14} />
            </Button>
          </>
        )}
        {server.tools.length > 0 && (
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            aria-label={open ? "Hide tools" : "Show tools"}
          >
            <ChevronRight size={14} className={`transition-transform ${open ? "rotate-90" : ""}`} />
          </Button>
        )}
      </div>

      {signingIn && (
        <div className="mx-3 mb-3 rounded-md border border-attention/40 bg-attention/8 px-3 py-2.5 text-xs">
          <p className="flex items-center gap-1.5 text-fg">
            <Loader2 size={13} className="animate-spin text-attention" />
            Finish signing in to {hostOf(server.url)} in the other tab. This updates by itself.
          </p>
          <div className="mt-2 flex gap-2">
            {server.authorization_url && (
              <a
                href={server.authorization_url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-elevated px-3 text-xs text-fg hover:bg-hover"
              >
                <ExternalLink size={12} />
                Open sign-in page
              </a>
            )}
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => run(() => mcp.remove(server.name))}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}

      {server.status === "error" && (
        <div className="mx-3 mb-3 flex items-start gap-2 rounded-md border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger">
          <AlertTriangle size={13} className="mt-0.5 shrink-0" />
          <span className="flex-1">{server.error || "The connection is down."}</span>
          {server.needs_sign_in && (
            <Button size="sm" variant="secondary" disabled={busy} onClick={signInAgain}>
              Sign in again
            </Button>
          )}
        </div>
      )}

      {server.quarantined.length > 0 && (
        <div className="mx-3 mb-3 rounded-md border border-attention/40 bg-attention/8 px-3 py-2 text-xs">
          <p className="flex items-center gap-1.5 text-fg">
            <AlertTriangle size={13} className="text-attention" />
            {server.quarantined.length} tool{server.quarantined.length === 1 ? " was" : "s were"}{" "}
            blocked because {server.quarantined.length === 1 ? "its" : "their"} description changed
            after the first connection.
          </p>
          <p className="mt-1 font-mono text-2xs text-muted">
            {server.quarantined.map((q) => q.name).join(", ")}
          </p>
          <p className="mt-1 text-muted">
            A changed description is what an attack on an AI agent looks like, so these stay off
            until you say otherwise.
          </p>
          {!readOnly && (
            <Button
              size="sm"
              variant="secondary"
              className="mt-2"
              disabled={busy}
              onClick={() => run(() => mcp.trust(server.name))}
            >
              I've reviewed the changes — allow them
            </Button>
          )}
        </div>
      )}

      {error && <p className="mx-3 mb-3 text-xs text-danger">{error}</p>}

      {confirmDelete && (
        <div className="mx-3 mb-3 rounded-md border border-danger/30 bg-danger/5 px-3 py-2.5 text-xs">
          <p className="text-fg">
            Remove {server.name}? Its tools disappear for every agent that was using them.
          </p>
          <div className="mt-2 flex gap-2">
            <Button
              size="sm"
              variant="danger"
              disabled={busy}
              onClick={() => run(() => mcp.remove(server.name))}
            >
              {busy && <Loader2 size={12} className="animate-spin" />}
              Remove
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => setConfirmDelete(false)}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}

      {open && server.tools.length > 0 && (
        <div className="border-t border-border px-3 py-2">
          {!readOnly && (
            <div className="mb-1 flex items-center justify-between">
              <p className="text-2xs text-subtle">Choose which tools your agents can use.</p>
              <div className="flex gap-1">
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => setAll(true)}>
                  All
                </Button>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => setAll(false)}>
                  None
                </Button>
              </div>
            </div>
          )}
          <ul className="max-h-72 space-y-0.5 overflow-y-auto">
            {server.tools.map((t) => (
              <li key={t.name}>
                <label className="flex cursor-pointer items-start gap-2.5 rounded-sm px-1.5 py-1.5 hover:bg-hover">
                  <input
                    type="checkbox"
                    className="mt-1"
                    checked={t.enabled}
                    disabled={busy || readOnly}
                    onChange={(e) => setToolEnabled(t.remote_name, e.target.checked)}
                  />
                  <span className="min-w-0">
                    <span className="block font-mono text-xs text-fg">{t.remote_name}</span>
                    {t.description && (
                      <span className="line-clamp-2 block text-2xs text-muted">
                        {t.description}
                      </span>
                    )}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

// ── add / edit form ─────────────────────────────────────────────────

function McpEditor({
  server,
  mcp,
  onDone,
}: {
  server: McpServer | null;
  mcp: McpApi;
  onDone: () => void;
}) {
  const editing = server !== null;
  const saved = server?.headers ?? [];

  const [url, setUrl] = useState(server?.url ?? "");
  const [name, setName] = useState(server?.name ?? "");
  const [nameTouched, setNameTouched] = useState(false);
  // New servers default to "Sign in": it also works for servers that need no login.
  const [mode, setMode] = useState<AuthMode>(server ? authModeFor(server.auth, saved) : "oauth");
  const [token, setToken] = useState("");
  const [rows, setRows] = useState<HeaderRow[]>(
    server && authModeFor(server.auth, saved) === "headers"
      ? saved.map((n) => ({ name: n, value: "" }))
      : [{ name: "", value: "" }],
  );
  const [result, setResult] = useState<McpTestResult | null>(null);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Set while the person is logging in on the server's own page.
  const [waiting, setWaiting] = useState<string | null>(null);
  const [tabBlocked, setTabBlocked] = useState(false);
  const entry = waiting ? mcp.servers.find((x) => x.name === waiting) : undefined;

  useEffect(() => {
    if (!waiting) return;
    if (entry?.status === "connected") onDone();
    else if (!entry) {
      // Cancelled (here or elsewhere) or expired and cleaned up.
      setWaiting(null);
      setError("The sign-in was cancelled.");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting, entry?.status, !!entry]);

  const headers = buildHeaders(mode, token, rows, saved);
  const problem = formProblem(name, url, editing);
  const touch = () => {
    setResult(null);
    setError(null);
  };

  const changeUrl = (v: string) => {
    setUrl(v);
    if (!editing && !nameTouched) setName(suggestName(v));
    touch();
  };

  const runTest = async () => {
    setTesting(true);
    setResult(null);
    setError(null);
    setResult(await mcp.test(url.trim(), headers, server?.name));
    setTesting(false);
  };

  const save = async () => {
    // A login page needs its own tab; open it NOW, inside the click, or the
    // browser treats it as a popup and blocks it. It is pointed at the real
    // login page once the backend has produced the address.
    const tab = !editing && mode === "oauth" ? openBlankTab() : null;
    setSaving(true);
    setError(null);
    setTabBlocked(false);
    try {
      if (editing) {
        await mcp.update(server.name, url.trim(), headers);
      } else {
        const choice =
          mode === "oauth" ? "oauth" : Object.keys(headers).length > 0 ? "headers" : "none";
        const loginUrl = await mcp.add(name, url.trim(), headers, choice);
        if (loginUrl) {
          setTabBlocked(!pointTab(tab, loginUrl));
          setWaiting(name);
          return;
        }
        tab?.close(); // connected without needing a login
      }
      onDone();
    } catch (err) {
      tab?.close();
      setError(apiErrorText(err));
    } finally {
      setSaving(false);
    }
  };

  const cancelWaiting = async () => {
    const n = waiting;
    setWaiting(null);
    if (n) {
      try {
        await mcp.remove(n);
      } catch {
        /* already gone */
      }
    }
  };

  const secretPlaceholder = (has: boolean) => (has ? "Saved — leave blank to keep" : "");

  if (waiting) {
    const failed = entry?.status === "error";
    return (
      <div className="max-w-xl space-y-4">
        <div
          role="status"
          className={`rounded-md border px-4 py-4 text-sm ${
            failed ? "border-danger/30 bg-danger/10" : "border-attention/40 bg-attention/8"
          }`}
        >
          {failed ? (
            <>
              <p className="flex items-start gap-2 text-danger">
                <AlertTriangle size={15} className="mt-0.5 shrink-0" />
                {entry?.error || "The sign-in did not complete."}
              </p>
              <div className="mt-3 flex gap-2">
                <Button
                  size="sm"
                  onClick={async () => {
                    await cancelWaiting(); // clear the failed attempt, then back to the form
                  }}
                >
                  Try again
                </Button>
                <Button size="sm" variant="ghost" onClick={onDone}>
                  Close
                </Button>
              </div>
            </>
          ) : (
            <>
              <p className="flex items-center gap-2 text-fg">
                <Loader2 size={15} className="animate-spin text-attention" />
                Waiting for you to sign in to {hostOf(url)}…
              </p>
              <p className="mt-2 text-xs leading-relaxed text-muted">
                {tabBlocked
                  ? "Your browser blocked the new tab. Open the sign-in page below."
                  : "A new tab opened with the server's login page. Sign in there and approve access; this page then finishes by itself."}
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                {entry?.authorization_url && (
                  <a
                    href={entry.authorization_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-elevated px-3 text-xs text-fg hover:bg-hover"
                  >
                    <ExternalLink size={12} />
                    Open sign-in page
                  </a>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={async () => {
                    await cancelWaiting();
                    onDone();
                  }}
                >
                  Cancel
                </Button>
              </div>
            </>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-xl space-y-5">
      <p className="text-sm leading-relaxed text-muted">
        Connect a remote MCP server by its web address. Only servers reachable over HTTP can be
        added here.
      </p>

      <Field label="Server URL" hint="For example https://mcp.example.com/mcp">
        <Input
          value={url}
          onChange={(e) => changeUrl(e.target.value)}
          placeholder="https://…"
          autoFocus
          spellCheck={false}
        />
      </Field>

      <Field
        label="Name"
        hint={
          editing
            ? "The name can't change: tool names and agent tool lists use it."
            : `Prefixes the server's tools, e.g. ${name || "name"}__search.`
        }
      >
        <Input
          value={name}
          disabled={editing}
          onChange={(e) => {
            setName(e.target.value.trim());
            setNameTouched(true);
            touch();
          }}
          placeholder="linear"
        />
      </Field>

      <Field label="Authentication">
        <div className="flex flex-wrap gap-1.5">
          {(
            [
              ["oauth", "Sign in"],
              ["bearer", "Bearer token"],
              ["headers", "Custom headers"],
              ["none", "None"],
            ] as [AuthMode, string][]
          )
            .filter(([id]) => !(editing && id === "oauth"))
            .map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => {
                  setMode(id);
                  touch();
                }}
                className={`rounded-md border px-3 py-1.5 text-xs transition-colors duration-(--motion-quick) ${
                  mode === id
                    ? "border-ring/50 bg-hover text-fg"
                    : "border-border text-muted hover:bg-elevated hover:text-fg"
                }`}
              >
                {label}
              </button>
            ))}
        </div>

        {mode === "oauth" && (
          <p className="mt-2 text-xs leading-relaxed text-muted">
            You'll be sent to the server's own login page in a new tab — the same as when you add a
            connector in ChatGPT or Claude. Nothing to paste. If the server needs no login, it just
            connects.
          </p>
        )}

        {mode === "bearer" && (
          <Input
            type="password"
            autoComplete="off"
            className="mt-2"
            value={token}
            onChange={(e) => {
              setToken(e.target.value);
              touch();
            }}
            placeholder={
              secretPlaceholder(saved.some((n) => n.toLowerCase() === "authorization")) ||
              "Paste the access token"
            }
          />
        )}

        {mode === "headers" && (
          <div className="mt-2 space-y-2">
            {rows.map((r, i) => (
              <div key={i} className="flex gap-2">
                <Input
                  value={r.name}
                  onChange={(e) => {
                    setRows(rows.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)));
                    touch();
                  }}
                  placeholder="Header name"
                  className="w-2/5"
                />
                <Input
                  type="password"
                  autoComplete="off"
                  value={r.value}
                  onChange={(e) => {
                    setRows(rows.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)));
                    touch();
                  }}
                  placeholder={
                    secretPlaceholder(
                      saved.some((n) => n.toLowerCase() === r.name.trim().toLowerCase()),
                    ) || "Value"
                  }
                />
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Remove header"
                  onClick={() => {
                    setRows(
                      rows.length > 1 ? rows.filter((_, j) => j !== i) : [{ name: "", value: "" }],
                    );
                    touch();
                  }}
                >
                  <X size={14} />
                </Button>
              </div>
            ))}
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setRows([...rows, { name: "", value: "" }])}
            >
              <Plus size={13} />
              Add header
            </Button>
          </div>
        )}
        <p className="mt-1.5 text-2xs text-subtle">
          Tokens are stored on the server so it can reconnect after a restart, and are never shown
          again.
        </p>
      </Field>

      {result && (
        <div
          role="status"
          className={`rounded-md border px-3 py-2.5 text-xs ${
            result.ok || (result.kind === "sign_in" && mode === "oauth")
              ? "border-success/30 bg-success/10"
              : "border-danger/30 bg-danger/10 text-danger"
          }`}
        >
          {result.ok ? (
            <>
              <p className="flex items-center gap-1.5 text-fg">
                <Check size={13} className="text-success" />
                Connected — {result.tools.length} tool{result.tools.length === 1 ? "" : "s"} found
                {mode === "oauth" ? " (no sign-in needed)" : ""}.
              </p>
              {result.tools.length > 0 && (
                <p className="mt-1.5 flex flex-wrap gap-1">
                  {result.tools.slice(0, 12).map((t) => (
                    <Badge key={t.name}>{t.name}</Badge>
                  ))}
                  {result.tools.length > 12 && <Badge>+{result.tools.length - 12} more</Badge>}
                </p>
              )}
            </>
          ) : result.kind === "sign_in" && mode === "oauth" ? (
            <p className="flex items-start gap-1.5 text-fg">
              <Check size={13} className="mt-0.5 shrink-0 text-success" />
              The server is reachable and asks you to sign in. Press “Add &amp; sign in” to log in
              on its page.
            </p>
          ) : (
            <p className="flex flex-wrap items-start gap-x-2 gap-y-1.5">
              <span className="flex items-start gap-1.5">
                <AlertTriangle size={13} className="mt-0.5 shrink-0" />
                {result.error}
              </span>
              {result.kind === "sign_in" && !editing && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setMode("oauth");
                    touch();
                  }}
                >
                  Use sign-in
                </Button>
              )}
            </p>
          )}
          {result.steps && result.steps.length > 0 && <StepList steps={result.steps} />}
        </div>
      )}
      {error && (
        <p className="flex flex-wrap items-center gap-2 text-xs text-danger">
          {error}
          {mode !== "oauth" && !editing && /sign in/i.test(error) && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setMode("oauth");
                touch();
              }}
            >
              Use sign-in
            </Button>
          )}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={save} disabled={saving || testing || problem !== null}>
          {saving ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
          {saving
            ? "Connecting…"
            : editing
              ? "Save changes"
              : mode === "oauth"
                ? "Add & sign in"
                : "Add server"}
        </Button>
        <Button
          variant="secondary"
          onClick={runTest}
          disabled={saving || testing || formProblem(name || "x", url, true) !== null}
        >
          {testing && <Loader2 size={14} className="animate-spin" />}
          Test connection
        </Button>
        <Button variant="ghost" onClick={onDone} disabled={saving}>
          Cancel
        </Button>
        {problem && url.trim() !== "" && <span className="text-2xs text-subtle">{problem}</span>}
      </div>
      <p className="text-2xs text-subtle">
        Adding connects first and only saves if the connection works.
      </p>
    </div>
  );
}

// ── the tab ─────────────────────────────────────────────────────────

export function McpTab() {
  const groups = useGroupsContext();
  const queryClient = useQueryClient();
  // Anything that changes which tools exist also refreshes the home panels and attention rows.
  const mcp = useMcp(
    useCallback(() => {
      void groups.refreshTools();
      void queryClient.invalidateQueries({ queryKey: keys.mcp });
    }, [groups, queryClient]),
  );
  const [editor, setEditor] = useState<{ server: McpServer | null } | null>(null);

  // While someone is logging in on another tab, watch for the result.
  const waitingForLogin = mcp.servers.some((x) => x.status === "signing_in");
  useEffect(() => {
    if (!waitingForLogin) return;
    const t = setInterval(() => mcp.reload(), 1500);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waitingForLogin]);

  if (editor) {
    // Look the server up again so the form always starts from fresh data.
    const current = editor.server
      ? (mcp.servers.find((s) => s.name === editor.server!.name) ?? editor.server)
      : null;
    return <McpEditor server={current} mcp={mcp} onDone={() => setEditor(null)} />;
  }

  const canAdd = mcp.supported && mcp.available;

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <p className="max-w-md text-sm leading-relaxed text-muted">
          MCP servers give your agents extra tools — search, files, tickets, databases. Add one and
          its tools appear in the agent editor right away.
        </p>
        <Button size="sm" disabled={!canAdd} onClick={() => setEditor({ server: null })}>
          <Plus size={14} />
          Add server
        </Button>
      </div>

      {!mcp.loaded && <p className="text-xs text-subtle">Loading…</p>}

      {mcp.loaded && !mcp.supported && (
        <div className="rounded-md border border-attention/40 bg-attention/8 px-3 py-2.5 text-xs text-fg">
          This backend can't manage MCP servers yet. Update it to a version that has the /mcp
          endpoints.
        </div>
      )}
      {mcp.loaded && mcp.supported && mcp.error && (
        <div className="flex items-center gap-2 rounded-md border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger">
          <span className="flex-1">Couldn't load MCP servers: {mcp.error}</span>
          <Button size="sm" variant="secondary" onClick={mcp.reload}>
            Retry
          </Button>
        </div>
      )}
      {mcp.loaded && mcp.supported && !mcp.available && (
        <div className="rounded-md border border-attention/40 bg-attention/8 px-3 py-2.5 text-xs text-fg">
          MCP support isn't installed on the server. Install it with{" "}
          <code className="font-mono">pip install "astra[mcp]"</code> and restart the backend.
        </div>
      )}

      {mcp.loaded && mcp.supported && mcp.available && !mcp.error && mcp.servers.length === 0 && (
        <div className="rounded-md border border-dashed border-border px-4 py-8 text-center">
          <p className="text-sm text-fg">No MCP servers yet</p>
          <p className="mx-auto mt-1 max-w-xs text-xs text-muted">
            Paste a server's URL, test it, and add it. You'll see its tools and can switch off any
            you don't want.
          </p>
        </div>
      )}

      <div className="space-y-2">
        {mcp.servers.map((s) => (
          <ServerCard key={s.name} server={s} mcp={mcp} onEdit={() => setEditor({ server: s })} />
        ))}
      </div>

      {mcp.loaded && mcp.supported && !mcp.allowPrivate && (
        <p className="text-2xs text-subtle">
          This server only allows MCP servers on public addresses.
        </p>
      )}
    </div>
  );
}
