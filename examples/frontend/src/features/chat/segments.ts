import type { ActivityItem, Segment, ToolCall } from "@/lib/types";

let counter = 0;
export function genSegmentId(prefix: string) {
  counter += 1;
  return `${prefix}-${counter}`;
}

// The raw, chronological things that build up a response: a chunk of
// reasoning text, a tool call starting, a tool call resolving, or a
// chunk of response text. Both the live SSE stream and a reloaded
// session's history get reduced to a sequence of these (see
// transform.ts and use-chat.ts), then folded through appendEvent below
// — that's what guarantees live streaming and history look identical.
export type SegmentEvent =
  | { kind: "thought"; text: string }
  | { kind: "toolStart"; call: ToolCall }
  | { kind: "toolUpdate"; callId: string; patch: Partial<ToolCall> }
  | { kind: "text"; text: string };

function cloneSegments(segments: Segment[]): Segment[] {
  return segments.map((s) => (s.type === "activity" ? { ...s, items: [...s.items] } : { ...s }));
}

/**
 * Applies ONE event to the current segment list, returning a new list.
 * This is the only place the interleaving rules live:
 *   - thought: continues the current open thought item if there is one
 *     (same activity segment, last item is a thought) — otherwise
 *     starts a new thought item. Starts a whole new activity segment
 *     only if the previous segment was text (or nothing yet).
 *   - toolStart: appends a new tool item to the current activity
 *     segment, or opens a new activity segment if the previous segment
 *     was text (or nothing yet).
 *   - toolUpdate: patches the matching tool item in place, wherever it
 *     is (it's always the most recent one in practice, but this
 *     searches from the end to be safe rather than assuming).
 *   - text: continues the current open text segment if there is one —
 *     otherwise closes whatever activity segment was open and starts a
 *     new text segment. A later thought/toolStart after this will
 *     correctly open a BRAND NEW activity segment below this text,
 *     never reopening the one that was closed.
 */
export function appendSegmentEvent(segments: Segment[], event: SegmentEvent): Segment[] {
  const next = cloneSegments(segments);
  const last = next[next.length - 1];

  if (event.kind === "thought") {
    if (last && last.type === "activity") {
      const lastItem = last.items[last.items.length - 1];
      if (lastItem && lastItem.type === "thought") {
        last.items[last.items.length - 1] = { ...lastItem, content: lastItem.content + event.text };
      } else {
        last.items.push({ type: "thought", id: genSegmentId("thought"), content: event.text });
      }
    } else {
      next.push({
        type: "activity",
        id: genSegmentId("activity"),
        items: [{ type: "thought", id: genSegmentId("thought"), content: event.text }],
      });
    }
  } else if (event.kind === "toolStart") {
    if (last && last.type === "activity") {
      last.items.push({ type: "tool", id: genSegmentId("tool"), call: event.call });
    } else {
      next.push({
        type: "activity",
        id: genSegmentId("activity"),
        items: [{ type: "tool", id: genSegmentId("tool"), call: event.call }],
      });
    }
  } else if (event.kind === "toolUpdate") {
    outer: for (let i = next.length - 1; i >= 0; i--) {
      const seg = next[i];
      if (seg.type !== "activity") continue;
      for (let j = seg.items.length - 1; j >= 0; j--) {
        const item = seg.items[j];
        if (item.type === "tool" && item.call.callId === event.callId) {
          seg.items[j] = { ...item, call: { ...item.call, ...event.patch } };
          break outer;
        }
      }
    }
  } else if (event.kind === "text") {
    if (last && last.type === "text") {
      last.content += event.text;
    } else {
      next.push({ type: "text", id: genSegmentId("text"), content: event.text });
    }
  }

  return next;
}

/** Merges the segment lists of two turns being combined into one
 * display group (see transform.ts groupTurnsForDisplay). If the
 * boundary falls mid-activity or mid-text, the two sides are stitched
 * into one continuous segment instead of leaving a redundant
 * back-to-back pair — otherwise you'd see two separate activity
 * dropdowns with nothing (no text) between them, which reads as a
 * pointless split rather than one continuous chain. */
export function mergeSegmentLists(a: Segment[], b: Segment[], opts: { separate?: boolean } = {}): Segment[] {
  if (a.length === 0) return b;
  if (b.length === 0) return a;

  const merged = cloneSegments(a.slice(0, -1));
  const aLast = cloneSegments([a[a.length - 1]])[0];
  const bFirst = b[0];
  const bRest = b.slice(1);

  // `separate`: the two sides are different replies (a card answer sat between them), not one stream cut in two.
  if (opts.separate) {
    merged.push(aLast, bFirst);
  } else if (aLast.type === "activity" && bFirst.type === "activity") {
    const items: ActivityItem[] = [...aLast.items];
    const aLastItem = items[items.length - 1];
    const bFirstItem = bFirst.items[0];
    let bItemsToAppend = bFirst.items;
    if (aLastItem && bFirstItem && aLastItem.type === "thought" && bFirstItem.type === "thought") {
      items[items.length - 1] = { ...aLastItem, content: aLastItem.content + bFirstItem.content };
      bItemsToAppend = bFirst.items.slice(1);
    }
    merged.push({ ...aLast, items: [...items, ...bItemsToAppend] });
  } else if (aLast.type === "text" && bFirst.type === "text") {
    merged.push({ ...aLast, content: aLast.content + bFirst.content });
  } else {
    merged.push(aLast, bFirst);
  }
  merged.push(...cloneSegments(bRest));
  return merged;
}

/** Builds a finished segment list from a full ordered event list in one
 * shot — used by transform.ts when reconstructing segments for a
 * single historical round (reasoning, then its tool calls in order,
 * then its content, if any). */
export function buildSegmentsFromEvents(events: SegmentEvent[]): Segment[] {
  return events.reduce<Segment[]>((acc, ev) => appendSegmentEvent(acc, ev), []);
}
