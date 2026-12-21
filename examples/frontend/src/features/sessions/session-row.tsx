import { useState } from "react";
import { FolderInput, MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { InlineRename } from "@/components/ui/inline-rename";
import { relativeTime } from "@/features/chat/transform";
import type { SessionRow, Snippet } from "@/lib/types";
import { MoveToProjectDialog } from "./move-to-project-dialog";
import { useSessionActions } from "./use-session-actions";

export type ListedSession = SessionRow & { snippet?: Snippet };

/**
 * One chat in a list (a project page, "all chats"): open it, rename it in
 * place, move it to a project, or delete it.
 */
export function SessionListRow({
  session,
  projectName,
  onOpen,
}: {
  session: ListedSession;
  projectName?: string | null;
  onOpen: () => void;
}) {
  const { renameSession, deleteSession } = useSessionActions();
  const [renaming, setRenaming] = useState(false);
  const [moving, setMoving] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const title = session.title || "Untitled chat";
  const subtitle = session.snippet?.text || session.preview;

  if (confirming) {
    return (
      <div
        role="alert"
        className="glass flex flex-wrap items-center gap-3 rounded-2xl px-4 py-3 text-sm"
      >
        <span className="min-w-0 flex-1 text-fg">
          Delete <b className="font-medium">{title}</b>? Its messages can't be recovered.
        </span>
        <Button
          size="sm"
          variant="danger"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            const ok = await deleteSession(session.session_id);
            if (!ok) setBusy(false);
          }}
        >
          Delete
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirming(false)}>
          Cancel
        </Button>
      </div>
    );
  }

  return (
    <div className="group glass relative rounded-2xl transition-colors hover:bg-hover">
      {renaming ? (
        <div className="px-4 py-3">
          <InlineRename
            value={session.title ?? ""}
            placeholder="Chat name"
            label="Chat name"
            onCancel={() => setRenaming(false)}
            onSave={async (name) => {
              setRenaming(false);
              await renameSession(session.session_id, name);
            }}
          />
        </div>
      ) : (
        <button
          type="button"
          onClick={onOpen}
          className="flex w-full items-center gap-3 rounded-2xl py-3 pr-12 pl-4 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
        >
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2">
              <span className="truncate text-[15px] text-fg">{title}</span>
              {session.awaiting_clarification && <Badge tone="attention">needs you</Badge>}
            </span>
            {subtitle && (
              <span className="mt-0.5 block truncate text-xs text-muted">{subtitle}</span>
            )}
            <span className="mt-1 flex items-center gap-2 text-2xs text-subtle">
              {projectName && (
                <span className="rounded-sm bg-fg/10 px-1.5 py-0.5 text-muted">{projectName}</span>
              )}
              <span>
                {session.message_count} message{session.message_count === 1 ? "" : "s"}
              </span>
            </span>
          </span>
          <span className="shrink-0 font-mono text-2xs text-subtle">
            {relativeTime(session.last_active)}
          </span>
        </button>
      )}

      {!renaming && (
        <div className="absolute top-1/2 right-2 -translate-y-1/2">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={`Options for ${title}`}
                className="rounded-md p-1.5 text-muted opacity-0 transition-opacity hover:bg-fg/10 hover:text-fg focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70 group-hover:opacity-100 data-[state=open]:opacity-100"
              >
                <MoreHorizontal size={16} />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {/* Defer: the menu returns focus to its trigger as it closes, which would steal it back from the field. */}
              <DropdownMenuItem onSelect={() => setTimeout(() => setRenaming(true), 0)}>
                <Pencil size={14} />
                Rename
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setTimeout(() => setMoving(true), 0)}>
                <FolderInput size={14} />
                Move to project…
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onSelect={() => setConfirming(true)}
                className="text-danger focus:text-danger"
              >
                <Trash2 size={14} />
                Delete
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}

      {moving && (
        <MoveToProjectDialog
          sessionId={session.session_id}
          currentProjectId={session.project_id}
          open={moving}
          onOpenChange={setMoving}
        />
      )}
    </div>
  );
}
