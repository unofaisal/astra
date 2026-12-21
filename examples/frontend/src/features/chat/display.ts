import type { ActivityItem } from "@/lib/types";

export type TraceVisibility = { showReasoning: boolean; showToolTraces: boolean };

/** The thought and tool rows the person wants to see (see settings/display-store). */
export function visibleItems(items: ActivityItem[], v: TraceVisibility): ActivityItem[] {
  if (v.showReasoning && v.showToolTraces) return items;
  return items.filter((it) => (it.type === "thought" ? v.showReasoning : v.showToolTraces));
}
