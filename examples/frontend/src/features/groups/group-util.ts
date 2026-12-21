import type { ActivityItem } from "@/lib/types";
import type { GroupToolCall } from "@/lib/types";

export const USER_AUTHOR = "__user__";

/** Mirrors the backend's mention grammar (astra/group/selection.py). */
const MENTION_RE = /@([A-Za-z][A-Za-z0-9_-]{0,63})/g;
const BROADCAST = ["everyone", "all"];

export type MentionOption = { name: string; description: string };
export type MentionQuery = { start: number; query: string };

/** The "@partial" token ending at the caret, if the caret is inside one. */
export function findMentionQuery(text: string, caret: number): MentionQuery | null {
  const before = text.slice(0, caret);
  const m = /(^|[\s(])@([A-Za-z0-9_-]{0,32})$/.exec(before);
  if (!m) return null;
  return { start: before.length - m[2].length - 1, query: m[2] };
}

/** Replace the partial token with "@name " and say where the caret goes. */
export function applyMention(
  text: string,
  caret: number,
  q: MentionQuery,
  name: string,
): { text: string; caret: number } {
  const after = text.slice(caret);
  const tail = after.startsWith(" ") ? after : ` ${after}`;
  return { text: `${text.slice(0, q.start)}@${name}${tail}`, caret: q.start + name.length + 2 };
}

/** Prefix matches first, then substring matches; empty query = everything. */
export function filterMentions(options: MentionOption[], query: string): MentionOption[] {
  const q = query.toLowerCase();
  if (!q) return options;
  const starts = options.filter((o) => o.name.toLowerCase().startsWith(q));
  const contains = options.filter(
    (o) => !o.name.toLowerCase().startsWith(q) && o.name.toLowerCase().includes(q),
  );
  return [...starts, ...contains];
}

/** Split text into plain and @mention runs. Only real participants (or
 * @everyone/@all) count, exactly like the backend's parse_mentions. */
export function splitMentions(text: string, names: string[]): { text: string; mention: boolean }[] {
  const known = new Set([...names.map((n) => n.toLowerCase()), ...BROADCAST]);
  const out: { text: string; mention: boolean }[] = [];
  let last = 0;
  for (const m of text.matchAll(MENTION_RE)) {
    const idx = m.index ?? 0;
    if (!known.has(m[1].toLowerCase())) continue;
    if (idx > last) out.push({ text: text.slice(last, idx), mention: false });
    out.push({ text: m[0], mention: true });
    last = idx + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), mention: false });
  return out;
}

/** Stable per-agent hue (0–359). The palette itself lives in styles.css
 * (.agent-avatar / .agent-name) so theming stays in one file. */
export function agentHue(name: string): number {
  let h = 2166136261;
  const s = name.toLowerCase();
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % 360;
}

/** The backend records a failed speaker turn as an ordinary message whose
 * content starts with "(error: …)" or "(quota exceeded: …)". */
export function failureKind(content: string | null | undefined): "error" | "quota" | null {
  if (!content) return null;
  if (content.startsWith("(error:")) return "error";
  if (content.startsWith("(quota exceeded:")) return "quota";
  return null;
}

/** Group tool calls are stored flattened (name, args, text summary); map
 * them onto the existing activity-timeline items so they render with the
 * same dropdown single-agent chats use. */
export function toolCallsToItems(messageId: string, calls: GroupToolCall[]): ActivityItem[] {
  return calls.map((c, i) => {
    let args: unknown = c.arguments;
    try {
      args = JSON.parse(c.arguments);
    } catch {
      /* leave as the raw string */
    }
    return {
      type: "tool" as const,
      id: `${messageId}-tool-${i}`,
      call: {
        callId: `${messageId}-${i}`,
        toolName: c.tool_name,
        args,
        status: c.ok ? ("success" as const) : ("error" as const),
        result: c.ok ? c.summary : undefined,
        error: c.ok ? undefined : c.summary,
      },
    };
  });
}

export const ENDED_REASON_TEXT: Record<string, string> = {
  max_rounds:
    "This group reached its round limit, so it won't reply any more. Raise ASTRA_GROUP_MAX_ROUNDS on the backend to continue.",
  terminated: "This group's termination condition was met.",
  stopped: "This group stopped after a speaker turn failed.",
  error: "This group stopped after a speaker turn failed.",
  stalled: "No one was left to reply to the last message.",
};
