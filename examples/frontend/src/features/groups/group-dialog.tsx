import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, ArrowUpToLine, Check, Loader2 } from "lucide-react";
import { apiErrorText } from "@/lib/api";
import { useUi } from "@/app/ui-store";
import { useGroupsContext } from "@/features/groups/use-groups";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Field } from "@/components/ui/form-fields";
import { AgentAvatar } from "@/features/groups/group-message";

/**
 * One dialog for both "new group" and "edit members". Selection order is
 * meaningful: the first selected agent is the default responder (who
 * answers a message that @mentions no one).
 */
function GroupForm({ groupId, onDone }: { groupId: string | null; onDone: () => void }) {
  const groups = useGroupsContext();
  const openAccount = useUi((s) => s.openAccount);
  const existing = groupId ? (groups.active?.group_id === groupId ? groups.active : null) : null;
  const stored = groupId ? (groups.groups.find((g) => g.group_id === groupId) ?? existing) : null;

  const [title, setTitle] = useState(stored?.title ?? "");
  const [selected, setSelected] = useState<string[]>(stored?.participants ?? []);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // Opened by URL/refresh before the group was loaded: fill in once it is.
    if (stored && selected.length === 0 && title === "") {
      setTitle(stored.title ?? "");
      setSelected(stored.participants);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stored?.group_id]);

  const known = useMemo(
    () => new Map(groups.agents.map((a) => [a.name.toLowerCase(), a])),
    [groups.agents],
  );
  // Members that no longer exist in the directory must stay visible so they
  // can be removed — the backend refuses to save a group with a ghost.
  const missing = selected.filter((n) => !known.has(n.toLowerCase()));
  const candidates = groups.agents;

  const toggle = (name: string) =>
    setSelected((s) => (s.includes(name) ? s.filter((n) => n !== name) : [...s, name]));
  const makeDefault = (name: string) => setSelected((s) => [name, ...s.filter((n) => n !== name)]);

  const canSave = !saving && selected.length > 0 && missing.length === 0;

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      if (groupId) await groups.updateGroup(groupId, { title, participants: selected });
      else await groups.createGroup(selected, title);
      onDone();
    } catch (err) {
      setError(apiErrorText(err));
    } finally {
      setSaving(false);
    }
  };

  if (candidates.length === 0 && missing.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
        <p className="text-sm text-fg">You need at least one agent first</p>
        <p className="max-w-xs text-xs text-muted">
          Agents are the participants of a group. Create them once, then mix and match.
        </p>
        <Button
          onClick={() => {
            onDone();
            openAccount("agents");
          }}
        >
          Create an agent
        </Button>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-5">
        <Field label="Name" hint="Optional — otherwise it's named after your first message.">
          <Input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Launch planning"
          />
        </Field>

        <Field
          label="Members"
          hint="The first member is the default responder — who answers when a message mentions no one."
        >
          <div className="space-y-1.5">
            {missing.map((n) => (
              <div
                key={n}
                className="flex items-center gap-3 rounded-md border border-attention/40 bg-attention/8 px-3 py-2"
              >
                <AlertTriangle size={14} className="shrink-0 text-attention" />
                <span className="min-w-0 flex-1 text-sm text-fg">
                  @{n}
                  <span className="ml-2 text-xs text-muted">no longer exists</span>
                </span>
                <Button size="sm" variant="secondary" onClick={() => toggle(n)}>
                  Remove
                </Button>
              </div>
            ))}
            {candidates.map((a) => {
              const on = selected.includes(a.name);
              const isDefault = on && selected[0] === a.name;
              return (
                <div
                  key={a.name}
                  className={`flex items-center gap-3 rounded-md border px-3 py-2 transition-colors duration-(--motion-quick) ${
                    on ? "border-ring/40 bg-hover" : "border-border hover:bg-elevated"
                  } ${!a.is_enabled && !on ? "opacity-50" : ""}`}
                >
                  <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3">
                    <input
                      type="checkbox"
                      checked={on}
                      disabled={!a.is_enabled && !on}
                      onChange={() => toggle(a.name)}
                    />
                    <AgentAvatar name={a.name} size="sm" />
                    <span className="min-w-0">
                      <span className="flex items-center gap-2 text-sm text-fg">
                        @{a.name}
                        {isDefault && <Badge tone="accent">default</Badge>}
                        {!a.is_enabled && <Badge tone="attention">disabled</Badge>}
                      </span>
                      <span className="block truncate text-xs text-muted">{a.description}</span>
                    </span>
                  </label>
                  {on && !isDefault && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => makeDefault(a.name)}
                      title="Make default responder"
                    >
                      <ArrowUpToLine size={13} />
                      Default
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
        </Field>
        {error && <p className="text-xs text-danger">{error}</p>}
      </div>
      <div className="flex items-center justify-between gap-2 border-t border-border px-5 py-3">
        <p className="text-2xs text-subtle">
          {selected.length} member{selected.length === 1 ? "" : "s"}
        </p>
        <div className="flex gap-2">
          <Button variant="ghost" onClick={onDone} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={save} disabled={!canSave}>
            {saving ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
            {groupId ? "Save" : "Create group"}
          </Button>
        </div>
      </div>
    </div>
  );
}

export function GroupDialog() {
  const state = useUi((s) => s.groupDialog);
  const closeGroupDialog = useUi((s) => s.closeGroupDialog);
  const groupId = state?.mode === "members" ? state.groupId : null;

  return (
    <Dialog open={state !== null} onOpenChange={(o) => !o && closeGroupDialog()}>
      {state && (
        <DialogContent
          title={state.mode === "create" ? "New group" : "Group members"}
          description={
            state.mode === "create"
              ? "Pick the agents that share one conversation with you."
              : "Changes apply from the next message."
          }
        >
          <GroupForm key={groupId ?? "new"} groupId={groupId} onDone={closeGroupDialog} />
        </DialogContent>
      )}
    </Dialog>
  );
}
