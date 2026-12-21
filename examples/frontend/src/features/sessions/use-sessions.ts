import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { keys } from "@/lib/query";
import type { SessionRow } from "@/lib/types";

/** Recent chats (light rows), newest first. */
export function useSessionRows({
  limit = 50,
  projectId,
}: { limit?: number; projectId?: string } = {}) {
  return useQuery({
    queryKey: keys.sessionRows({ limit, projectId }),
    queryFn: async () =>
      (await api.listSessionRows({ limit, project_id: projectId })) as SessionRow[],
  });
}

/** Anything that changes a chat changes the lists derived from chats. */
function useInvalidateChats() {
  const qc = useQueryClient();
  return () => {
    qc.invalidateQueries({ queryKey: keys.sessions });
    qc.invalidateQueries({ queryKey: keys.projects });
  };
}

export function useRenameSession() {
  const invalidate = useInvalidateChats();
  return useMutation({
    mutationFn: ({ sessionId, title }: { sessionId: string; title: string }) =>
      api.patchSession(sessionId, { title }) as Promise<SessionRow>,
    onSuccess: invalidate,
  });
}

export function useMoveSession() {
  const invalidate = useInvalidateChats();
  return useMutation({
    mutationFn: ({ sessionId, projectId }: { sessionId: string; projectId: string | null }) =>
      api.patchSession(sessionId, { project_id: projectId }) as Promise<SessionRow>,
    onSuccess: invalidate,
  });
}

export function useDeleteSession() {
  const invalidate = useInvalidateChats();
  return useMutation({
    mutationFn: (sessionId: string) => api.deleteSession(sessionId),
    onSuccess: invalidate,
  });
}
