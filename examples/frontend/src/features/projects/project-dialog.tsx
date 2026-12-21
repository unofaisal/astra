import { useState } from "react";
import { Check, Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { useUi } from "@/app/ui-store";
import { apiErrorText } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Field } from "@/components/ui/form-fields";
import { Input } from "@/components/ui/input";
import { TextArea } from "@/components/ui/textarea";
import { useAppLocation } from "@/features/location/use-app-location";
import type { Project } from "@/lib/types";
import {
  MAX_INSTRUCTIONS,
  MAX_NAME,
  diffProject,
  validateProject,
  type ProjectDraft,
} from "./project-form";
import { useCreateProject, useDeleteProject, useProjects, useUpdateProject } from "./use-projects";

function ProjectForm({ project, onDone }: { project: Project | null; onDone: () => void }) {
  const { goProjects, projectId: openProjectId } = useAppLocation();
  const create = useCreateProject();
  const update = useUpdateProject();
  const remove = useDeleteProject();
  const original: ProjectDraft = {
    name: project?.name ?? "",
    description: project?.description ?? "",
    instructions: project?.instructions ?? "",
  };
  const [draft, setDraft] = useState<ProjectDraft>(original);
  const [touched, setTouched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteChats, setDeleteChats] = useState(false);
  const busy = create.isPending || update.isPending || remove.isPending;

  const problems = validateProject(draft);
  const changes = project ? diffProject(original, draft) : draft;
  const canSave =
    !busy && Object.keys(problems).length === 0 && (!project || Object.keys(changes).length > 0);
  const set = (patch: Partial<ProjectDraft>) => setDraft((d) => ({ ...d, ...patch }));

  const save = async () => {
    setTouched(true);
    if (Object.keys(problems).length > 0) return;
    setError(null);
    try {
      if (project) {
        await update.mutateAsync({ projectId: project.project_id, ...changes });
        toast.success("Project updated");
      } else {
        const created = await create.mutateAsync({
          name: draft.name.trim(),
          description: draft.description.trim(),
          instructions: draft.instructions.trim(),
        });
        goProjects(created.project_id);
      }
      onDone();
    } catch (err) {
      setError(apiErrorText(err));
    }
  };

  const destroy = async () => {
    if (!project) return;
    setError(null);
    try {
      await remove.mutateAsync({ projectId: project.project_id, deleteChats });
      toast.success(
        deleteChats ? "Project and its chats deleted" : "Project deleted; its chats were kept",
      );
      if (openProjectId === project.project_id) goProjects();
      onDone();
    } catch (err) {
      setError(apiErrorText(err));
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-5">
        <Field label="Name">
          <Input
            value={draft.name}
            maxLength={MAX_NAME + 20}
            autoFocus
            onChange={(e) => set({ name: e.target.value })}
            placeholder="Q4 planning"
            aria-invalid={touched && !!problems.name}
          />
          {touched && problems.name && <p className="mt-1 text-2xs text-danger">{problems.name}</p>}
        </Field>

        <Field label="Description" hint="What this project is for. Shown in lists.">
          <Input
            value={draft.description}
            onChange={(e) => set({ description: e.target.value })}
            placeholder="Roadmap, budgets and hiring for next quarter"
          />
          {problems.description && (
            <p className="mt-1 text-2xs text-danger">{problems.description}</p>
          )}
        </Field>

        <Field
          label="Instructions"
          hint="Added to the system prompt of every chat in this project — tone, context, rules."
        >
          <TextArea
            value={draft.instructions}
            onChange={(e) => set({ instructions: e.target.value })}
            rows={7}
            placeholder="You are helping the finance team. Answer in short bullet points and always state your assumptions."
          />
          <p
            className={`mt-1 text-right text-2xs ${draft.instructions.length > MAX_INSTRUCTIONS ? "text-danger" : "text-subtle"}`}
          >
            {draft.instructions.length} / {MAX_INSTRUCTIONS}
          </p>
          {problems.instructions && <p className="text-2xs text-danger">{problems.instructions}</p>}
        </Field>

        {project && (
          <div className="rounded-md border border-border p-3">
            {!confirmDelete ? (
              <button
                type="button"
                onClick={() => setConfirmDelete(true)}
                className="flex items-center gap-2 text-xs text-danger hover:underline"
              >
                <Trash2 size={13} />
                Delete this project…
              </button>
            ) : (
              <div className="space-y-2.5 text-xs">
                <p className="text-fg">
                  Delete <b className="font-medium">{project.name}</b>? It has{" "}
                  {project.session_count} chat
                  {project.session_count === 1 ? "" : "s"}.
                </p>
                <label className="flex cursor-pointer items-start gap-2 text-muted">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={deleteChats}
                    onChange={(e) => setDeleteChats(e.target.checked)}
                  />
                  <span>Also delete its chats. Otherwise they stay, just outside any project.</span>
                </label>
                <div className="flex gap-2">
                  <Button size="sm" variant="danger" onClick={destroy} disabled={busy}>
                    {remove.isPending && <Loader2 size={12} className="animate-spin" />}
                    {deleteChats ? "Delete project and chats" : "Delete project"}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setConfirmDelete(false)}
                    disabled={busy}
                  >
                    Keep it
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}
        {error && (
          <p role="alert" className="text-xs text-danger">
            {error}
          </p>
        )}
      </div>
      <div className="flex justify-end gap-2 border-t border-border px-5 py-3">
        <Button variant="ghost" onClick={onDone} disabled={busy}>
          Cancel
        </Button>
        <Button onClick={save} disabled={!canSave}>
          {create.isPending || update.isPending ? (
            <Loader2 size={14} className="animate-spin" />
          ) : (
            <Check size={14} />
          )}
          {project ? "Save changes" : "Create project"}
        </Button>
      </div>
    </div>
  );
}

/** New / edit project, opened from anywhere through the UI store. */
export function ProjectDialog() {
  const state = useUi((s) => s.projectDialog);
  const close = useUi((s) => s.closeProjectDialog);
  const { data: projects = [] } = useProjects();
  const editing =
    state?.mode === "edit"
      ? (projects.find((p) => p.project_id === state.projectId) ?? null)
      : null;

  return (
    <Dialog open={state !== null} onOpenChange={(o) => !o && close()}>
      {state && (
        <DialogContent
          title={state.mode === "create" ? "New project" : "Edit project"}
          description={
            state.mode === "create"
              ? "A project groups related chats and gives them shared instructions."
              : "Instruction changes apply from the next message in each chat."
          }
        >
          {state.mode === "edit" && !editing ? (
            <p className="p-5 text-sm text-muted">This project no longer exists.</p>
          ) : (
            <ProjectForm key={editing?.project_id ?? "new"} project={editing} onDone={close} />
          )}
        </DialogContent>
      )}
    </Dialog>
  );
}
