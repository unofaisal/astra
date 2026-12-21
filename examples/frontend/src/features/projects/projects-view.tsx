import { useState } from "react";
import { ArrowLeft, FolderOpen, MessageSquarePlus, Pencil, Plus, Users } from "lucide-react";
import { useUi } from "@/app/ui-store";
import { Button } from "@/components/ui/button";
import { relativeTime } from "@/features/chat/transform";
import { Composer } from "@/features/chat/components/composer";
import { useChatContext } from "@/features/chat/use-chat";
import { useGroupsContext } from "@/features/groups/use-groups";
import { useAppLocation } from "@/features/location/use-app-location";
import { SessionListRow } from "@/features/sessions/session-row";
import { useSessionRows } from "@/features/sessions/use-sessions";
import { useProject, useProjects } from "./use-projects";

/** The input dock on the projects pages: type here to begin a chat (inside the project, if one is open). */
function StartChatDock({ projectId }: { projectId: string | null }) {
  const chat = useChatContext();
  const { goChat } = useAppLocation();
  return (
    <Composer
      onSend={(text) => {
        chat.startChat(text, { projectId });
        goChat({});
      }}
      onStop={() => {}}
      isStreaming={false}
      placeholder={projectId ? "Start a chat in this project" : "Start a new chat"}
    />
  );
}

function Skeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="space-y-2" role="status" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="glass h-[68px] rounded-2xl shimmer" />
      ))}
    </div>
  );
}

function SectionTitle({
  children,
  action,
}: {
  children: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <div className="mb-2 flex items-center justify-between">
      <h2 className="text-xs font-medium uppercase tracking-[0.14em] text-muted">{children}</h2>
      {action}
    </div>
  );
}

// ── the list of projects ────────────────────────────────────────────

function ProjectsHome() {
  const { goProjects, goChat } = useAppLocation();
  const openProjectDialog = useUi((s) => s.openProjectDialog);
  const openGroupDialog = useUi((s) => s.openGroupDialog);
  const projects = useProjects();
  const sessions = useSessionRows({ limit: 50 });
  const { groups, available: groupsAvailable } = useGroupsContext();
  const [filter, setFilter] = useState<"all" | "unfiled">("all");

  const nameOf = new Map((projects.data ?? []).map((p) => [p.project_id, p.name]));
  const chats = (sessions.data ?? []).filter((s) => filter === "all" || s.project_id === null);

  return (
    <div className="mx-auto w-full max-w-[560px] flex-1 space-y-8 px-4 pt-[96px] pb-6">
      <section aria-label="Projects">
        <SectionTitle
          action={
            <Button size="sm" variant="ghost" onClick={() => openProjectDialog({ mode: "create" })}>
              <Plus size={14} />
              New project
            </Button>
          }
        >
          Projects
        </SectionTitle>
        {projects.isPending ? (
          <Skeleton />
        ) : projects.isError ? (
          <p className="glass rounded-2xl px-4 py-3 text-sm text-danger" role="alert">
            Couldn't load projects.{" "}
            <button type="button" className="underline" onClick={() => projects.refetch()}>
              Try again
            </button>
          </p>
        ) : projects.data.length === 0 ? (
          <div className="glass rounded-2xl px-5 py-8 text-center">
            <FolderOpen size={22} className="mx-auto mb-2 text-muted" />
            <p className="text-sm text-fg">No projects yet</p>
            <p className="mx-auto mt-1 max-w-xs text-xs text-muted">
              Group related chats, and give them shared instructions, in a project.
            </p>
            <Button
              size="sm"
              className="mt-4"
              onClick={() => openProjectDialog({ mode: "create" })}
            >
              <Plus size={14} />
              Create a project
            </Button>
          </div>
        ) : (
          <ul className="space-y-2">
            {projects.data.map((p) => (
              <li key={p.project_id}>
                <button
                  type="button"
                  onClick={() => goProjects(p.project_id)}
                  className="glass flex w-full items-center gap-3 rounded-2xl px-4 py-3 text-left transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
                >
                  <FolderOpen size={18} className="shrink-0 text-muted" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[17px] font-medium text-fg">{p.name}</span>
                    {p.description && (
                      <span className="block truncate text-xs text-muted">{p.description}</span>
                    )}
                  </span>
                  <span className="shrink-0 text-right text-2xs text-subtle">
                    {p.session_count} chat{p.session_count === 1 ? "" : "s"}
                    {p.session_count > 0 && (
                      <span className="block font-mono">{relativeTime(p.last_active)}</span>
                    )}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label="Chats">
        <SectionTitle
          action={
            <div role="tablist" className="flex gap-1 text-2xs">
              {(["all", "unfiled"] as const).map((f) => (
                <button
                  key={f}
                  role="tab"
                  type="button"
                  aria-selected={filter === f}
                  onClick={() => setFilter(f)}
                  className={`rounded-full px-2.5 py-1 transition-colors ${filter === f ? "bg-fg text-bg" : "text-muted hover:text-fg"}`}
                >
                  {f === "all" ? "All" : "No project"}
                </button>
              ))}
            </div>
          }
        >
          Chats
        </SectionTitle>
        {sessions.isPending ? (
          <Skeleton />
        ) : sessions.isError ? (
          <p className="glass rounded-2xl px-4 py-3 text-sm text-danger" role="alert">
            Couldn't load chats.{" "}
            <button type="button" className="underline" onClick={() => sessions.refetch()}>
              Try again
            </button>
          </p>
        ) : chats.length === 0 ? (
          <p className="px-1 text-sm text-muted">
            {filter === "unfiled"
              ? "Every chat is in a project."
              : "No chats yet. Start one below."}
          </p>
        ) : (
          <ul className="space-y-2">
            {chats.map((s) => (
              <li key={s.session_id}>
                <SessionListRow
                  session={s}
                  projectName={s.project_id ? nameOf.get(s.project_id) : null}
                  onOpen={() => goChat({ session: s.session_id })}
                />
              </li>
            ))}
          </ul>
        )}
      </section>

      {groupsAvailable && (
        <section aria-label="Group chats">
          <SectionTitle
            action={
              <Button size="sm" variant="ghost" onClick={() => openGroupDialog({ mode: "create" })}>
                <Plus size={14} />
                New group
              </Button>
            }
          >
            Group chats
          </SectionTitle>
          {groups.length === 0 ? (
            <p className="px-1 text-sm text-muted">Put several agents in one conversation.</p>
          ) : (
            <ul className="space-y-2">
              {groups.map((g) => (
                <li key={g.group_id}>
                  <button
                    type="button"
                    onClick={() => goChat({ group: g.group_id })}
                    className="glass flex w-full items-center gap-3 rounded-2xl px-4 py-3 text-left transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
                  >
                    <Users size={16} className="shrink-0 text-muted" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[15px] text-fg">
                        {g.title || "Untitled group"}
                      </span>
                      <span className="block truncate text-xs text-muted">
                        {g.participants.join(", ")}
                      </span>
                    </span>
                    <span className="shrink-0 font-mono text-2xs text-subtle">
                      {relativeTime(g.last_active)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}

// ── one project ─────────────────────────────────────────────────────

function ProjectPage({ projectId }: { projectId: string }) {
  const { goProjects, goChat } = useAppLocation();
  const openProjectDialog = useUi((s) => s.openProjectDialog);
  const chat = useChatContext();
  const { data: project, isPending, isError, error } = useProject(projectId);
  const [showInstructions, setShowInstructions] = useState(false);

  return (
    <div className="mx-auto w-full max-w-[560px] flex-1 space-y-5 px-4 pt-[96px] pb-6">
      <button
        type="button"
        onClick={() => goProjects()}
        className="flex items-center gap-1.5 text-xs text-muted hover:text-fg"
      >
        <ArrowLeft size={14} />
        All projects
      </button>

      {isPending ? (
        <Skeleton rows={4} />
      ) : isError || !project ? (
        <div className="glass rounded-2xl px-5 py-8 text-center" role="alert">
          <p className="text-sm text-fg">This project couldn't be opened</p>
          <p className="mt-1 text-xs text-muted">
            {/not found/i.test(String((error as Error)?.message))
              ? "It may have been deleted."
              : "Try again in a moment."}
          </p>
          <Button size="sm" variant="secondary" className="mt-4" onClick={() => goProjects()}>
            Back to projects
          </Button>
        </div>
      ) : (
        <>
          <header>
            <div className="flex items-start gap-3">
              <h1 className="min-w-0 flex-1 font-display text-[30px] leading-tight tracking-tight text-fg">
                {project.name}
              </h1>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => openProjectDialog({ mode: "edit", projectId })}
              >
                <Pencil size={13} />
                Edit
              </Button>
            </div>
            {project.description && (
              <p className="mt-1 text-sm text-muted">{project.description}</p>
            )}
            {project.instructions ? (
              <div className="glass mt-4 rounded-2xl px-4 py-3">
                <button
                  type="button"
                  aria-expanded={showInstructions}
                  onClick={() => setShowInstructions((v) => !v)}
                  className="text-xs font-medium uppercase tracking-[0.14em] text-muted hover:text-fg"
                >
                  Instructions {showInstructions ? "−" : "+"}
                </button>
                <p
                  className={`mt-1.5 whitespace-pre-wrap text-sm leading-relaxed text-fg/85 ${showInstructions ? "" : "line-clamp-2"}`}
                >
                  {project.instructions}
                </p>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => openProjectDialog({ mode: "edit", projectId })}
                className="mt-3 text-xs text-muted underline-offset-2 hover:text-fg hover:underline"
              >
                Add instructions that apply to every chat here
              </button>
            )}
          </header>

          <section aria-label="Chats in this project">
            <SectionTitle
              action={
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label="New chat in this project"
                  onClick={() => {
                    chat.newSession(projectId);
                    goChat({});
                  }}
                >
                  <MessageSquarePlus size={14} />
                  New chat
                </Button>
              }
            >
              {project.sessions.length} chat{project.sessions.length === 1 ? "" : "s"}
            </SectionTitle>
            {project.sessions.length === 0 ? (
              <p className="glass rounded-2xl px-4 py-6 text-center text-sm text-muted">
                No chats yet. Start one below, or move an existing chat here from its menu.
              </p>
            ) : (
              <ul className="space-y-2">
                {project.sessions.map((s) => (
                  <li key={s.session_id}>
                    <SessionListRow session={s} onOpen={() => goChat({ session: s.session_id })} />
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}

/** The Projects tab: the list, or one project when the URL names it. */
export function ProjectsView() {
  const { projectId } = useAppLocation();
  return (
    <div className="flex h-full min-w-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        {projectId ? <ProjectPage projectId={projectId} /> : <ProjectsHome />}
      </div>
      <StartChatDock projectId={projectId} />
    </div>
  );
}
