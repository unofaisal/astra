import { MessageSquare } from "lucide-react";
import { relativeTime } from "@/features/chat/transform";
import { useAppLocation } from "@/features/location/use-app-location";
import { useSessionRows } from "@/features/sessions/use-sessions";
import { PanelEmpty, PanelFrame, PanelRow } from "./panel-frame";

/** Your latest chats, one click from continuing them. */
export function RecentPanel() {
  const { goChat, goProjects } = useAppLocation();
  const { data, isPending, isError, refetch } = useSessionRows({ limit: 6 });

  return (
    <PanelFrame
      id="recent"
      icon={<MessageSquare size={20} strokeWidth={1.8} />}
      title="Recent chats"
    >
      {isPending ? (
        <div className="space-y-2" role="status" aria-busy="true" aria-label="Loading chats">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-10 rounded-xl bg-fg/8 shimmer" />
          ))}
        </div>
      ) : isError ? (
        <PanelEmpty>
          Couldn't load your chats.{" "}
          <button type="button" className="underline hover:text-fg" onClick={() => refetch()}>
            Try again
          </button>
        </PanelEmpty>
      ) : data.length === 0 ? (
        <PanelEmpty>No chats yet. Say something below to start one.</PanelEmpty>
      ) : (
        <>
          {data.map((s) => (
            <PanelRow key={s.session_id} onClick={() => goChat({ session: s.session_id })}>
              <span className="min-w-0 flex-1">
                <span className="block truncate">{s.title || "Untitled chat"}</span>
                {s.preview && (
                  <span className="block truncate text-xs text-muted">{s.preview}</span>
                )}
              </span>
              <span className="shrink-0 font-mono text-2xs text-subtle">
                {relativeTime(s.last_active)}
              </span>
            </PanelRow>
          ))}
          <button
            type="button"
            onClick={() => goProjects()}
            className="mt-3 text-xs text-muted underline-offset-2 hover:text-fg hover:underline"
          >
            All chats and projects
          </button>
        </>
      )}
    </PanelFrame>
  );
}
