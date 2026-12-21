import { useCallback } from "react";
import { toast } from "sonner";
import { apiErrorText } from "@/lib/api";
import { useChatContext } from "@/features/chat/use-chat";
import { useAppLocation } from "@/features/location/use-app-location";
import { useDeleteSession, useMoveSession, useRenameSession } from "./use-sessions";

/**
 * Rename, move and delete a chat — and keep everything that shows it in
 * step: the cached lists (the mutations invalidate them), the chat open on
 * screen, and the URL. Failures become toasts with the server's reason
 * (for example "this chat is replying right now").
 */
export function useSessionActions() {
  const chat = useChatContext();
  const { sessionId: urlSession, goChat } = useAppLocation();
  const rename = useRenameSession();
  const move = useMoveSession();
  const remove = useDeleteSession();

  const renameSession = useCallback(
    async (sessionId: string, title: string) => {
      try {
        await rename.mutateAsync({ sessionId, title });
        chat.setMeta(sessionId, { title });
        return true;
      } catch (err) {
        toast.error(apiErrorText(err));
        return false;
      }
    },
    [rename, chat],
  );

  const moveSession = useCallback(
    async (sessionId: string, projectId: string | null, projectName?: string) => {
      try {
        await move.mutateAsync({ sessionId, projectId });
        chat.setMeta(sessionId, { projectId });
        toast.success(
          projectId ? `Moved to ${projectName ?? "the project"}` : "Removed from its project",
        );
        return true;
      } catch (err) {
        toast.error(apiErrorText(err));
        return false;
      }
    },
    [move, chat],
  );

  const deleteSession = useCallback(
    async (sessionId: string) => {
      try {
        await remove.mutateAsync(sessionId);
        chat.dropSession(sessionId);
        if (urlSession === sessionId) goChat({}, { replace: true });
        return true;
      } catch (err) {
        toast.error(apiErrorText(err));
        return false;
      }
    },
    [remove, chat, urlSession, goChat],
  );

  return { renameSession, moveSession, deleteSession };
}
