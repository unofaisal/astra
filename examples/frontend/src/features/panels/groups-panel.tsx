import { Plus, Users } from "lucide-react";
import { useUi } from "@/app/ui-store";
import { relativeTime } from "@/features/chat/transform";
import { useGroupsContext } from "@/features/groups/use-groups";
import { useAppLocation } from "@/features/location/use-app-location";
import { PanelEmpty, PanelFrame, PanelRow } from "./panel-frame";

/** Group chats: several agents and you in one thread. */
export function GroupsPanel() {
  const { goChat } = useAppLocation();
  const openGroupDialog = useUi((s) => s.openGroupDialog);
  const { groups, groupsLoading, available } = useGroupsContext();

  return (
    <PanelFrame id="groups" icon={<Users size={20} strokeWidth={1.8} />} title="Group chats">
      {!available ? (
        <PanelEmpty>This backend doesn't support group chats yet.</PanelEmpty>
      ) : groupsLoading ? (
        <div
          className="h-10 rounded-xl bg-fg/8 shimmer"
          role="status"
          aria-label="Loading"
          aria-busy="true"
        />
      ) : groups.length === 0 ? (
        <PanelEmpty>
          Put several agents in one conversation. Create agents first, then start a group.
        </PanelEmpty>
      ) : (
        groups.slice(0, 5).map((g) => (
          <PanelRow key={g.group_id} onClick={() => goChat({ group: g.group_id })}>
            <span className="min-w-0 flex-1">
              <span className="block truncate">{g.title || "Untitled group"}</span>
              <span className="block truncate text-xs text-muted">{g.participants.join(", ")}</span>
            </span>
            <span className="shrink-0 font-mono text-2xs text-subtle">
              {relativeTime(g.last_active)}
            </span>
          </PanelRow>
        ))
      )}
      {available && (
        <button
          type="button"
          onClick={() => openGroupDialog({ mode: "create" })}
          className="mt-3 flex items-center gap-1.5 text-xs text-muted hover:text-fg"
        >
          <Plus size={13} />
          New group
        </button>
      )}
    </PanelFrame>
  );
}
