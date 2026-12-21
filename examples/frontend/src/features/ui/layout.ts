import type { Segment, ToolCall } from "@/lib/types";
import { isBrowserTool } from "@/features/browser/browser-util";
import { isUiCall } from "@/features/ui/chat-cards";

/** Something drawn in the chat in place of a tool row: the browser's live view, or a card the agent showed. */
export type Extra =
  { kind: "browser"; id: string; calls: ToolCall[] } | { kind: "ui"; id: string; call: ToolCall };

/**
 * Where each live view and card goes, in the order things happened. A live
 * view covers a run of browser steps; a card, or a paragraph of reply text,
 * ends the run, so what the agent does after a form is submitted gets its own
 * live view below the form instead of changing the one above it.
 * Keyed by segment index; within a segment, in call order.
 */
export function layoutExtras(segments: Segment[]): Map<number, Extra[]> {
  const out = new Map<number, Extra[]>();
  let run: (Extra & { kind: "browser" }) | null = null;
  segments.forEach((seg, i) => {
    if (seg.type !== "activity") {
      run = null;
      return;
    }
    for (const it of seg.items) {
      if (it.type !== "tool") continue;
      if (isBrowserTool(it.call.toolName)) {
        if (!run) {
          run = { kind: "browser", id: `browser:${it.call.callId}`, calls: [] };
          out.set(i, [...(out.get(i) ?? []), run]);
        }
        run.calls.push(it.call);
      } else if (isUiCall(it.call)) {
        run = null;
        out.set(i, [
          ...(out.get(i) ?? []),
          { kind: "ui", id: `ui:${it.call.callId}`, call: it.call },
        ]);
      }
    }
  });
  return out;
}
