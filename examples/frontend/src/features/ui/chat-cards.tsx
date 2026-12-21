import type { ToolCall } from "@/lib/types";
import { CardView } from "@/features/ui/card";
import { sanitizeCard, type CardSpec } from "@/features/ui/spec";

/** The tool the agent calls to put a card in the chat. */
export const UI_TOOL = "ui_show";

export const isUiCall = (c: ToolCall) => c.toolName === UI_TOOL;

/** The cards in one `ui_show` call (a single `card`, or a `cards` list), made safe and given ids unique to the call. */
export function cardsOf(call: ToolCall): CardSpec[] {
  const a = (call.args && typeof call.args === "object" ? call.args : {}) as Record<
    string,
    unknown
  >;
  const raw = Array.isArray(a.cards) ? a.cards : a.card ? [a.card] : [];
  return raw.flatMap((r, i) => {
    const c = sanitizeCard(r);
    if (!c) return [];
    const own = c.id ? `:${c.id}` : `:${i}`;
    return [{ ...c, id: `${call.callId}${own}` }];
  });
}

/** Cards the agent showed, drawn where it showed them. They are the answer, not a trace, so hiding traces leaves them. */
export function ChatCards({ calls }: { calls: ToolCall[] }) {
  const cards = calls.flatMap(cardsOf);
  if (cards.length === 0) return null;
  return (
    <div className="flex flex-col gap-3" data-testid="chat-cards">
      {cards.map((c) => (
        <CardView key={c.id} spec={c} />
      ))}
    </div>
  );
}
