import { useEffect } from "react";
import { toast } from "sonner";
import { useChatContext } from "@/features/chat/use-chat";
import { useGroupsContext } from "@/features/groups/use-groups";
import { useAppLocation } from "@/features/location/use-app-location";

/**
 * Keeps the URL and the open conversation in step, in both directions:
 *
 *   URL → state   opening `/?c=<id>` (a link, refresh, back button) selects
 *                 that chat; `/?g=<id>` opens that group; a bare `/` is a new chat.
 *   state → URL   when the open chat or group changes (a click, or a brand
 *                 new chat getting its id from the first message), the URL
 *                 is updated — with `replace`, so Back doesn't step through
 *                 every intermediate state.
 */
export function useChatSync() {
  const { view, sessionId, groupId, goChat } = useAppLocation();
  const chat = useChatContext();
  const groups = useGroupsContext();

  // URL → state
  useEffect(() => {
    if (view !== "chat") return;
    if (groupId) {
      if (groups.activeGroupId !== groupId) {
        groups.openGroup(groupId).catch(() => {
          toast.error("That group no longer exists.");
          goChat({}, { replace: true });
        });
      }
      return;
    }
    if (groups.activeGroupId) groups.closeGroup();
    if (sessionId) {
      if (chat.activeSessionId !== sessionId) {
        chat.selectSession(sessionId).catch(() => {
          toast.error("Couldn't open that chat.");
          goChat({}, { replace: true });
        });
      }
    } else if (chat.activeSessionId) {
      chat.newSession();
    }
    // Only the URL drives this; reading the current state inside is deliberate.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, sessionId, groupId]);

  // state → URL
  useEffect(() => {
    if (view !== "chat") return;
    if (groups.activeGroupId) {
      if (groupId !== groups.activeGroupId)
        goChat({ group: groups.activeGroupId }, { replace: true });
      return;
    }
    if (chat.activeSessionId && !groupId && chat.activeSessionId !== sessionId) {
      goChat({ session: chat.activeSessionId }, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat.activeSessionId, groups.activeGroupId]);
}
