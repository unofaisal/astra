import type { McpServer, SessionRow } from "@/lib/types";

export type AttentionTarget =
  { type: "chat"; sessionId: string } | { type: "account"; view: "mcp" };

/** One thing that needs the person: "[Answer] the question in <Title>". */
export type AttentionItem = {
  key: string;
  /** Changes when the situation changes, so a dismissed row can come back. */
  signature: string;
  action: string;
  before: string;
  subject: string;
  after: string;
  target: AttentionTarget;
};

const MAX_ITEMS = 4;

/**
 * What is waiting on the person, derived from state the backend already
 * has: runs paused on a question, MCP servers whose login expired or that
 * are down, and tools that changed and are blocked pending review.
 * Pure, so the rules are testable without rendering anything.
 */
export function deriveAttention({
  sessions,
  servers,
  dismissed,
}: {
  sessions: SessionRow[];
  servers: McpServer[];
  dismissed: Record<string, string>;
}): AttentionItem[] {
  const items: AttentionItem[] = [];

  for (const s of sessions) {
    if (!s.awaiting_clarification) continue;
    items.push({
      key: `clarify:${s.session_id}`,
      signature: String(s.last_active),
      action: "Answer",
      before: "the question in",
      subject: s.title || "Untitled chat",
      after: "",
      target: { type: "chat", sessionId: s.session_id },
    });
  }

  for (const sv of servers) {
    const account: AttentionTarget = { type: "account", view: "mcp" };
    if (sv.needs_sign_in) {
      items.push({
        key: `mcp-login:${sv.name}`,
        signature: sv.status,
        action: "Sign in",
        before: "to",
        subject: sv.name,
        after: "again.",
        target: account,
      });
    } else if (sv.enabled && sv.status === "error") {
      items.push({
        key: `mcp-down:${sv.name}`,
        signature: sv.error ?? sv.status,
        action: "Check",
        before: "why",
        subject: sv.name,
        after: "isn't connected.",
        target: account,
      });
    }
    if (sv.quarantined.length > 0) {
      items.push({
        key: `mcp-changed:${sv.name}`,
        signature: sv.quarantined.map((q) => q.name).join(","),
        action: "Review",
        before: "tools that changed on",
        subject: sv.name,
        after: ".",
        target: account,
      });
    }
  }

  return items.filter((i) => dismissed[i.key] !== i.signature).slice(0, MAX_ITEMS);
}
