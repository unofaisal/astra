/** Pure helpers for the MCP server form. */

export const MCP_NAME_RE = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/;

// Second-level suffixes such as the "co" in example.co.uk.
const SECOND_LEVEL = new Set(["co", "com", "org", "net", "gov", "edu", "ac"]);

// Labels that say what a host is, not who runs it.
const GENERIC_LABELS = new Set(["www", "mcp", "api", "app", "server", "mcp-server"]);

/** A short, valid server name suggested from a URL: https://mcp.linear.app/mcp → "linear". */
export function suggestName(rawUrl: string): string {
  let host = "";
  try {
    host = new URL(rawUrl.trim()).hostname.toLowerCase();
  } catch {
    return "";
  }
  if (!host) return "";
  if (/^[\d.]+$/.test(host) || host.includes(":") || host === "localhost") return "local";
  const labels = host.split(".");
  // Drop the TLD (and a second-level suffix like "co"), drop generic labels,
  // and take the most specific label left: the name of whoever runs it.
  let core = labels.slice(0, Math.max(1, labels.length - 1));
  if (core.length > 1 && SECOND_LEVEL.has(core[core.length - 1])) core = core.slice(0, -1);
  core = core.filter((l) => !GENERIC_LABELS.has(l));
  let name = (core[core.length - 1] ?? labels[0]).replace(/[^a-z0-9_-]/g, "");
  if (!name) return "";
  if (!/^[a-z]/.test(name)) name = `mcp_${name}`;
  return name.slice(0, 32);
}

export type AuthMode = "oauth" | "none" | "bearer" | "headers";
export type HeaderRow = { name: string; value: string };

/** Which auth mode an existing server was set up with. */
export function authModeFor(
  auth: "none" | "headers" | "oauth",
  savedHeaderNames: string[],
): AuthMode {
  if (auth === "oauth") return "oauth";
  if (savedHeaderNames.length === 0) return "none";
  if (savedHeaderNames.length === 1 && savedHeaderNames[0].toLowerCase() === "authorization")
    return "bearer";
  return "headers";
}

/**
 * The headers payload for the backend.
 *  - Values are strings to set/replace.
 *  - `null` means "keep the value already saved under this name" — used when
 *    editing, because the backend never sends secret values back.
 * Headers that are not mentioned are removed.
 */
export function buildHeaders(
  mode: AuthMode,
  token: string,
  rows: HeaderRow[],
  savedHeaderNames: string[],
): Record<string, string | null> {
  const saved = new Set(savedHeaderNames.map((n) => n.toLowerCase()));
  if (mode === "none" || mode === "oauth") return {};
  if (mode === "bearer") {
    const t = token.trim().replace(/^bearer\s+/i, "");
    if (t) return { Authorization: `Bearer ${t}` };
    return saved.has("authorization") ? { Authorization: null } : {};
  }
  const out: Record<string, string | null> = {};
  for (const r of rows) {
    const name = r.name.trim();
    if (!name) continue;
    const value = r.value.trim();
    if (value) out[name] = value;
    else if (saved.has(name.toLowerCase())) out[name] = null;
  }
  return out;
}

/** Why the form can't be submitted yet, or null. */
export function formProblem(name: string, url: string, editing: boolean): string | null {
  if (!url.trim()) return "Enter the server's URL.";
  if (!/^https?:\/\//i.test(url.trim())) return "The URL must start with http:// or https://.";
  if (!editing) {
    if (!name) return "Give the server a name.";
    if (!MCP_NAME_RE.test(name))
      return "Start the name with a letter; use letters, digits, _ or - (max 32).";
  }
  return null;
}
