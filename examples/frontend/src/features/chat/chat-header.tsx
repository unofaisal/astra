import { useState } from "react";
import { Activity, Download, FolderInput, MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { useUi } from "@/app/ui-store";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { IconButton } from "@/components/ui/icon-button";
import { InlineRename } from "@/components/ui/inline-rename";
import { downloadText, exportFileName, turnsToMarkdown } from "@/features/chat/export-markdown";
import { useChatContext } from "@/features/chat/use-chat";
import { useAppLocation } from "@/features/location/use-app-location";
import { useProjects } from "@/features/projects/use-projects";
import { MoveToProjectDialog } from "@/features/sessions/move-to-project-dialog";
import { useSessionActions } from "@/features/sessions/use-session-actions";
import { ConversationHeader } from "@/features/shell/conversation-header";

/** The open chat's title (double-click to rename), its project, and its actions. */
export function ChatHeader() {
  const chat = useChatContext();
  const { goProjects } = useAppLocation();
  const { data: projects = [] } = useProjects();
  const { renameSession, deleteSession } = useSessionActions();
  const toggleInspector = useUi((s) => s.toggleInspector);
  const inspectorOpen = useUi((s) => s.inspectorOpen);
  const [renaming, setRenaming] = useState(false);
  const [moving, setMoving] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const id = chat.activeSessionId;
  const projectId = chat.activeProjectId ?? chat.draftProjectId;
  const project = projects.find((p) => p.project_id === projectId);
  const title = chat.activeTitle || (id ? "Untitled chat" : "New chat");

  const exportChat = () => {
    if (chat.turns.length === 0) return toast.message("Nothing to export yet");
    downloadText(exportFileName(chat.activeTitle), turnsToMarkdown(chat.turns, chat.activeTitle));
    toast.success("Downloaded Markdown");
  };

  return (
    <>
      <ConversationHeader
        title={
          renaming && id ? (
            <InlineRename
              value={chat.activeTitle ?? ""}
              placeholder="Chat name"
              label="Chat name"
              onCancel={() => setRenaming(false)}
              onSave={async (name) => {
                setRenaming(false);
                await renameSession(id, name);
              }}
            />
          ) : (
            <h1 className="truncate" title={id ? "Double-click to rename" : undefined} onDoubleClick={() => id && setRenaming(true)}>
              {title}
            </h1>
          )
        }
        subtitle={
          project ? (
            <button type="button" onClick={() => goProjects(project.project_id)} className="hover:text-fg hover:underline">
              in {project.name}
            </button>
          ) : undefined
        }
        actions={
          <>
            {id && (
              <IconButton label="Move to project" onClick={() => setMoving(true)}>
                <FolderInput size={16} />
              </IconButton>
            )}
            <IconButton label="Run details" active={inspectorOpen} onClick={toggleInspector}>
              <Activity size={16} />
            </IconButton>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <IconButton label="Chat options">
                  <MoreHorizontal size={16} />
                </IconButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {id && (
                  <DropdownMenuItem onSelect={() => setTimeout(() => setRenaming(true), 0)}>
                    <Pencil size={14} />
                    Rename
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onSelect={exportChat}>
                  <Download size={14} />
                  Export as Markdown
                </DropdownMenuItem>
                {id && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={() => setDeleting(true)} className="text-danger focus:text-danger">
                      <Trash2 size={14} />
                      Delete chat
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        }
      />
      {id && moving && (
        <MoveToProjectDialog sessionId={id} currentProjectId={projectId} open={moving} onOpenChange={setMoving} />
      )}
      {id && (
        <ConfirmDialog
          open={deleting}
          onOpenChange={setDeleting}
          title="Delete this chat?"
          description={`“${title}” and all its messages will be removed. This can't be undone.`}
          onConfirm={async () => {
            if (!(await deleteSession(id))) throw new Error("delete failed");
          }}
        />
      )}
    </>
  );
}
