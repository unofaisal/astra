import { X } from "lucide-react";
import { useUi } from "@/app/ui-store";
import { useAppLocation } from "@/features/location/use-app-location";
import { useMcpServers } from "@/features/mcp/use-mcp-servers";
import { useSessionRows } from "@/features/sessions/use-sessions";
import { deriveAttention, type AttentionItem } from "./attention";
import { usePanels } from "./panel-store";

/**
 * "Things that need you" — light cards above the panels, like Hark's
 * notifications, but only ever about real state: a run waiting on your
 * answer, a tool server whose login expired. Dismissing one hides it until
 * its situation changes.
 */
export function AttentionList() {
  const { goChat } = useAppLocation();
  const openAccount = useUi((s) => s.openAccount);
  const dismissed = usePanels((s) => s.dismissed);
  const dismiss = usePanels((s) => s.dismiss);
  const sessions = useSessionRows({ limit: 50 }).data ?? [];
  const servers = useMcpServers().data?.servers ?? [];

  const items = deriveAttention({ sessions, servers, dismissed });
  if (items.length === 0) return null;

  const act = (item: AttentionItem) => {
    if (item.target.type === "chat") goChat({ session: item.target.sessionId });
    else openAccount(item.target.view);
  };

  return (
    <ul className="flex flex-none flex-col gap-2.5" aria-label="Needs your attention">
      {items.map((item) => (
        <li
          key={item.key}
          className="group flex flex-wrap items-center gap-2 rounded-[28px] bg-paper px-[18px] py-4 text-[15.5px] leading-tight text-paper-fg shadow-panel animate-enter"
        >
          <button
            type="button"
            onClick={() => act(item)}
            className="rounded-[10px] border border-paper-border bg-white px-2.5 py-1.5 transition-colors hover:bg-black/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-black/40"
          >
            {item.action}
          </button>
          <span>
            {item.before} <b className="font-medium">{item.subject}</b>
            {item.after && ` ${item.after}`}
          </span>
          <button
            type="button"
            aria-label={`Dismiss: ${item.action} ${item.subject}`}
            onClick={() => dismiss(item.key, item.signature)}
            className="ml-auto rounded-full p-1 text-black/40 hover:bg-black/5 hover:text-black/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-black/40"
          >
            <X size={14} />
          </button>
        </li>
      ))}
    </ul>
  );
}
