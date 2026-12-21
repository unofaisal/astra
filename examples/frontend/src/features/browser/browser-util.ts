import type { Segment, ToolCall } from "@/lib/types";

/** The tools in astra/tools/browser_tools. Matched exactly: an MCP server's own tools are not ours to draw a card for. */
export const BROWSER_TOOLS = [
  "browser_navigate",
  "browser_snapshot",
  "browser_click",
  "browser_type",
  "browser_press_key",
  "browser_scroll",
  "browser_select_option",
  "browser_back",
  "browser_wait",
  "browser_close",
  "browser_handoff",
  "computer",
] as const;

const NAMES = new Set<string>(BROWSER_TOOLS);

export const isBrowserTool = (name: string) => NAMES.has(name);

/** Every browser tool call in a reply, in order, plus the segment the card belongs under (the first one that used the browser). */
export function browserActivity(segments: Segment[]): { calls: ToolCall[]; cardIndex: number } {
  const calls: ToolCall[] = [];
  let cardIndex = -1;
  segments.forEach((seg, i) => {
    if (seg.type !== "activity") return;
    for (const it of seg.items) {
      if (it.type === "tool" && isBrowserTool(it.call.toolName)) {
        calls.push(it.call);
        if (cardIndex === -1) cardIndex = i;
      }
    }
  });
  return { calls, cardIndex };
}

function host(url: unknown): string {
  if (typeof url !== "string" || !url) return "page";
  try {
    return new URL(/^[a-z]+:\/\//i.test(url) ? url : `https://${url}`).host.replace(/^www\./, "");
  } catch {
    return url.slice(0, 40);
  }
}

/** A short, human line for a call, used until (or without) the live label from the backend. */
export function describeCall(call: ToolCall): string {
  const a = (call.args && typeof call.args === "object" ? call.args : {}) as Record<
    string,
    unknown
  >;
  switch (call.toolName) {
    case "browser_navigate":
      return `Opening ${host(a.url)}`;
    case "browser_snapshot":
      return "Reading the page";
    case "browser_click":
      return "Clicking";
    case "browser_type":
      return a.submit ? "Typing and submitting" : "Typing";
    case "browser_press_key":
      return `Pressing ${String(a.key ?? "a key")}`;
    case "browser_scroll":
      return `Scrolling ${String(a.direction ?? "down")}`;
    case "browser_select_option":
      return "Choosing an option";
    case "browser_back":
      return "Going back";
    case "browser_wait":
      return "Waiting";
    case "browser_close":
      return "Closing the browser";
    case "browser_handoff":
      return "Asking you to take over";
    case "computer":
      return describeActions(a.actions);
    default:
      return call.toolName;
  }
}

/** A tool error as one short sentence. The backend sends errors as JSON ({"error": "...", "hint": ...}); the person should not see that. */
export function friendlyError(raw: string | undefined): string {
  if (!raw) return "That step failed";
  let msg = raw;
  try {
    const o = JSON.parse(raw) as { error?: unknown };
    if (typeof o.error === "string") msg = o.error;
  } catch {
    /* not JSON: use it as is */
  }
  msg = msg
    .replace(/^[A-Za-z]+\.[a-z_]+: /, "")
    .replace(/\s+/g, " ")
    .trim();
  const timeout = /^Timeout (\d+)ms exceeded/.exec(msg);
  if (timeout)
    return `The page took too long to load (over ${Math.round(Number(timeout[1]) / 1000)}s)`;
  return msg || "That step failed";
}

const VERB: Record<string, string> = {
  click: "Clicking",
  double_click: "Double-clicking",
  right_click: "Right-clicking",
  hover: "Hovering",
  type: "Typing",
  key: "Pressing a key",
  scroll: "Scrolling",
  drag: "Dragging",
  wait: "Waiting",
  goto: "Opening a page",
  back: "Going back",
  zoom: "Zooming in",
  screenshot: "Looking at the screen",
};

/** The `computer` tool takes a list of actions; say what they amount to ("Typing, then pressing Enter"). */
function describeActions(raw: unknown): string {
  const acts = Array.isArray(raw) ? (raw as Record<string, unknown>[]) : [];
  const named = acts.map((x) => {
    if (x.action === "goto") return `Opening ${host(x.url)}`;
    if (x.action === "key") return `Pressing ${String(x.key ?? "a key")}`;
    return VERB[String(x.action)] ?? "Working";
  });
  const uniq = named.filter((v, i) => named.indexOf(v) === i);
  if (uniq.length === 0) return "Looking at the screen";
  return uniq.slice(0, 3).join(", then ").replace(/, then (?=Pressing)/, " and ") + (uniq.length > 3 ? "…" : "");
}
