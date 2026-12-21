import { useCallback, useMemo } from "react";
import { useLocation, useMatch, useNavigate, useSearchParams } from "react-router-dom";

export type AppView = "chat" | "projects";

export type ChatTarget = { session?: string | null; group?: string | null };

/** The query string for a chat location: `?c=<session>` or `?g=<group>`, never both. */
export function buildChatSearch({ session, group }: ChatTarget): string {
  const p = new URLSearchParams();
  if (group) p.set("g", group);
  else if (session) p.set("c", session);
  const s = p.toString();
  return s ? `?${s}` : "";
}

/**
 * Where the app is, read from the URL (the URL is the source of truth, so
 * refresh and back/forward work):
 *
 *   /                      a chat — `?c=<sessionId>` or a group — `?g=<groupId>`
 *   /projects              the projects list
 *   /projects/<projectId>  one project and its chats
 */
export function useAppLocation() {
  const location = useLocation();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const projectMatch = useMatch("/projects/:projectId");

  const view: AppView = location.pathname.startsWith("/projects") ? "projects" : "chat";
  const sessionId = view === "chat" ? params.get("c") : null;
  const groupId = view === "chat" ? params.get("g") : null;
  const projectId = projectMatch?.params.projectId ?? null;

  const goChat = useCallback(
    (target: ChatTarget = {}, opts: { replace?: boolean } = {}) =>
      navigate({ pathname: "/", search: buildChatSearch(target) }, { replace: opts.replace }),
    [navigate],
  );
  const goProjects = useCallback(
    (id?: string | null) => navigate(id ? `/projects/${encodeURIComponent(id)}` : "/projects"),
    [navigate],
  );

  return useMemo(
    () => ({ view, sessionId, groupId, projectId, goChat, goProjects }),
    [view, sessionId, groupId, projectId, goChat, goProjects],
  );
}
