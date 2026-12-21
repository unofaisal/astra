import { useState } from "react";
import { Check, FolderOpen, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { useProjects } from "@/features/projects/use-projects";
import { useSessionActions } from "./use-session-actions";

/** Pick the project a chat belongs to (or none). */
export function MoveToProjectDialog({
  sessionId,
  currentProjectId,
  open,
  onOpenChange,
}: {
  sessionId: string;
  currentProjectId: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { data: projects = [], isPending } = useProjects();
  const { moveSession } = useSessionActions();
  const [choice, setChoice] = useState<string | null>(currentProjectId);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setBusy(true);
    const name = projects.find((p) => p.project_id === choice)?.name;
    const ok = await moveSession(sessionId, choice, name);
    setBusy(false);
    if (ok) onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Move to project" description="A chat can be in one project at a time.">
        <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto p-5">
          {isPending && <p className="text-xs text-subtle">Loading projects…</p>}
          <Option
            selected={choice === null}
            onSelect={() => setChoice(null)}
            title="No project"
            hint="Keep it with your other chats"
          />
          {projects.map((p) => (
            <Option
              key={p.project_id}
              selected={choice === p.project_id}
              onSelect={() => setChoice(p.project_id)}
              title={p.name}
              hint={`${p.session_count} chat${p.session_count === 1 ? "" : "s"}`}
            />
          ))}
          {!isPending && projects.length === 0 && (
            <p className="px-1 pt-2 text-xs text-muted">
              You have no projects yet. Create one from the Projects page.
            </p>
          )}
        </div>
        <div className="flex justify-end gap-2 border-t border-border px-5 py-3">
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={save} disabled={busy || choice === currentProjectId}>
            {busy ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
            Move
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Option({
  selected,
  onSelect,
  title,
  hint,
}: {
  selected: boolean;
  onSelect: () => void;
  title: string;
  hint: string;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onSelect}
      className={`flex w-full items-center gap-3 rounded-md border px-3 py-2.5 text-left transition-colors ${
        selected ? "border-ring/50 bg-hover" : "border-border hover:bg-elevated"
      }`}
    >
      <FolderOpen size={16} className="shrink-0 text-muted" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm text-fg">{title}</span>
        <span className="block text-2xs text-muted">{hint}</span>
      </span>
      {selected && <Check size={14} className="text-accent" />}
    </button>
  );
}
