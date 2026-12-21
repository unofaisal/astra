import { useEffect, useMemo, useState } from "react";
import { Check, Loader2, Pencil, Plus, Trash2 } from "lucide-react";
import { api, apiErrorText } from "@/lib/api";
import { agentHue } from "@/features/groups/group-util";
import type { AgentConfig, AgentFields, AgentSpec } from "@/lib/types";
import { useGroupsContext } from "@/features/groups/use-groups";
import { useModels } from "@/features/settings/use-models";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TextArea } from "@/components/ui/textarea";
import { Field, Select } from "@/components/ui/form-fields";

// Same rule as the backend (astra/group/directory.py NAME_RE): it has to be
// something you can @mention.
const NAME_RE = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/;
const RESERVED = new Set(["everyone", "all", "__user__"]);

type ToolMode = "all" | "only" | "except";

type Draft = {
  name: string;
  description: string;
  content: string;
  model: string; // "" = app default
  reasoning_effort: string; // "" = default
  toolMode: ToolMode;
  toolList: string[];
  max_tool_turns: number;
  is_enabled: boolean;
};

const BLANK: Draft = {
  name: "",
  description: "",
  content: "",
  model: "",
  reasoning_effort: "",
  toolMode: "all",
  toolList: [],
  max_tool_turns: 4,
  is_enabled: true,
};

function toDraft(a: AgentSpec): Draft {
  // Normalise tools/disallowed_tools (both may be set when created through
  // the API) into one of the three modes the editor can express.
  const deny = new Set(a.disallowed_tools || []);
  let toolMode: ToolMode = "all";
  let toolList: string[] = [];
  if (a.tools !== null) {
    toolMode = "only";
    toolList = a.tools.filter((t) => !deny.has(t));
  } else if (deny.size > 0) {
    toolMode = "except";
    toolList = [...deny];
  }
  return {
    name: a.name,
    description: a.description,
    content: a.content,
    model: a.model || "",
    reasoning_effort: a.reasoning_effort || "",
    toolMode,
    toolList,
    max_tool_turns: a.max_tool_turns,
    is_enabled: a.is_enabled,
  };
}

function toFields(d: Draft, original?: AgentSpec): AgentFields {
  return {
    content: d.content,
    description: d.description.trim(),
    model: d.model || null,
    reasoning_effort: d.reasoning_effort || null,
    tools: d.toolMode === "only" ? d.toolList : null,
    disallowed_tools: d.toolMode === "except" ? d.toolList : [],
    max_tool_turns: d.max_tool_turns,
    timeout_seconds: original?.timeout_seconds ?? null, // not editable here; preserved
    is_enabled: d.is_enabled,
  };
}

function nameError(name: string): string | null {
  if (!name) return null;
  if (!NAME_RE.test(name)) return "Start with a letter; use letters, digits, _ or - (max 32).";
  if (RESERVED.has(name.toLowerCase())) return `"${name}" is reserved.`;
  return null;
}

function Avatar({ name }: { name: string }) {
  return (
    <span
      className="agent-avatar flex size-9 shrink-0 items-center justify-center rounded-md font-mono text-sm uppercase"
      style={{ "--h": agentHue(name) } as React.CSSProperties}
    >
      {name.slice(0, 1)}
    </span>
  );
}

function AgentRow({
  agent,
  onEdit,
  onDelete,
}: {
  agent: AgentSpec;
  onEdit: () => void;
  onDelete: () => void;
}) {
  return (
    <div className="flex items-center gap-3 rounded-md border border-border bg-elevated/60 p-3">
      <Avatar name={agent.name} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="truncate text-sm text-fg">@{agent.name}</span>
          {!agent.is_enabled && <Badge tone="attention">disabled</Badge>}
          {agent.model && <Badge>{agent.model}</Badge>}
        </div>
        <p className="truncate text-xs text-muted">{agent.description || "No description"}</p>
      </div>
      <Button variant="ghost" size="icon-sm" onClick={onEdit} aria-label={`Edit ${agent.name}`}>
        <Pencil size={14} />
      </Button>
      <Button variant="ghost" size="icon-sm" onClick={onDelete} aria-label={`Delete ${agent.name}`}>
        <Trash2 size={14} />
      </Button>
    </div>
  );
}

const BUILT_IN = "built-in";

/** MCP tools are named "<server>__<tool>": group them by server so a whole
 * server can be given to (or withheld from) an agent in one click. */
function groupTools(names: string[]): [string, string[]][] {
  const groups = new Map<string, string[]>();
  for (const n of names) {
    const i = n.indexOf("__");
    const key = i > 0 ? n.slice(0, i) : BUILT_IN;
    groups.set(key, [...(groups.get(key) ?? []), n]);
  }
  return [...groups.entries()].sort(([a], [b]) =>
    a === BUILT_IN ? -1 : b === BUILT_IN ? 1 : a.localeCompare(b),
  );
}

function ToolPicker({
  mode,
  list,
  all,
  onMode,
  onList,
}: {
  mode: ToolMode;
  list: string[];
  all: string[];
  onMode: (m: ToolMode) => void;
  onList: (l: string[]) => void;
}) {
  const [filter, setFilter] = useState("");
  const shown = all.filter((t) => t.toLowerCase().includes(filter.toLowerCase()));
  const toggle = (t: string) =>
    onList(list.includes(t) ? list.filter((x) => x !== t) : [...list, t]);

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1.5">
        {(
          [
            ["all", "All tools"],
            ["only", "Only these"],
            ["except", "All except"],
          ] as [ToolMode, string][]
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => onMode(id)}
            className={`rounded-md border px-3 py-1.5 text-xs transition-colors duration-(--motion-quick) ${
              mode === id
                ? "border-ring/50 bg-hover text-fg"
                : "border-border text-muted hover:bg-elevated hover:text-fg"
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      {mode !== "all" && (
        <div className="rounded-md border border-border bg-bg">
          <div className="border-b border-border p-2">
            <Input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder={`Filter ${all.length} tools`}
              className="h-8 text-xs"
            />
          </div>
          <div className="max-h-56 overflow-y-auto p-1">
            {all.length === 0 && (
              <p className="px-2 py-2 text-xs text-subtle">No tools reported by the backend.</p>
            )}
            {groupTools(shown).map(([group, names]) => (
              <div key={group} className="mb-1">
                <div className="flex items-center justify-between px-2 pt-1.5 pb-0.5">
                  <span className="font-mono text-2xs uppercase tracking-wider text-subtle">
                    {group} <span className="normal-case">· {names.length}</span>
                  </span>
                  <span className="flex gap-2 text-2xs">
                    <button
                      type="button"
                      className="text-muted hover:text-fg"
                      onClick={() => onList([...new Set([...list, ...names])])}
                    >
                      all
                    </button>
                    <button
                      type="button"
                      className="text-muted hover:text-fg"
                      onClick={() => onList(list.filter((t) => !names.includes(t)))}
                    >
                      none
                    </button>
                  </span>
                </div>
                {names.map((t) => (
                  <label
                    key={t}
                    className="flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-xs text-muted hover:bg-hover hover:text-fg"
                  >
                    <input type="checkbox" checked={list.includes(t)} onChange={() => toggle(t)} />
                    <span className="font-mono">
                      {group === BUILT_IN ? t : t.slice(group.length + 2)}
                    </span>
                  </label>
                ))}
              </div>
            ))}
            {/* Tools saved on the agent that no longer exist stay visible so they can be removed. */}
            {list
              .filter((t) => !all.includes(t))
              .map((t) => (
                <label
                  key={t}
                  className="flex items-center gap-2 px-2 py-1.5 text-xs text-attention"
                >
                  <input type="checkbox" checked onChange={() => toggle(t)} />
                  <span className="font-mono">{t}</span>
                  <span>(not registered — its MCP server may have been removed)</span>
                </label>
              ))}
          </div>
          <p className="border-t border-border px-3 py-1.5 text-2xs text-subtle">
            {mode === "only"
              ? `${list.length} tool${list.length === 1 ? "" : "s"} allowed. With none selected the agent can't use tools.`
              : `${list.length} tool${list.length === 1 ? "" : "s"} blocked.`}
          </p>
        </div>
      )}
    </div>
  );
}

function AgentEditor({ original, onDone }: { original: AgentSpec | null; onDone: () => void }) {
  const groups = useGroupsContext();
  const [draft, setDraft] = useState<Draft>(() => (original ? toDraft(original) : BLANK));
  const [provider, setProvider] = useState<string>("");
  const live = useModels({ provider, enabled: provider !== "" });
  const models = live.models;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const editing = original !== null;

  useEffect(() => {
    api
      .getConfig()
      .then((c) => setProvider((c as AgentConfig).provider))
      .catch(() => {});
  }, []);

  const patch = (p: Partial<Draft>) => setDraft((d) => ({ ...d, ...p }));
  const nameProblem = nameError(draft.name);
  const taken =
    !editing && groups.agents.some((a) => a.name.toLowerCase() === draft.name.toLowerCase());
  const canSave =
    !saving &&
    draft.name.length > 0 &&
    !nameProblem &&
    !taken &&
    draft.content.trim().length > 0 &&
    draft.max_tool_turns >= 1 &&
    draft.max_tool_turns <= 20;

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const fields = toFields(draft, original ?? undefined);
      if (editing) await groups.updateAgent(original.name, fields);
      else await groups.createAgent(draft.name, fields);
      onDone();
    } catch (err) {
      setError(apiErrorText(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="max-w-xl space-y-5">
      <Field
        label="Name"
        hint={
          editing
            ? "Names can't be changed: @mentions and group membership refer to them."
            : "This is what people type after @ to address the agent."
        }
      >
        <Input
          value={draft.name}
          disabled={editing}
          onChange={(e) => patch({ name: e.target.value.trim() })}
          placeholder="researcher"
          autoFocus={!editing}
        />
        {(nameProblem || taken) && (
          <p className="mt-1 text-2xs text-danger">
            {taken ? `An agent named "${draft.name}" already exists.` : nameProblem}
          </p>
        )}
      </Field>

      <Field label="Description" hint="Shown when picking who to @mention. One line.">
        <Input
          value={draft.description}
          onChange={(e) => patch({ description: e.target.value })}
          placeholder="Finds and summarises sources"
        />
      </Field>

      <Field
        label="System prompt"
        hint="Who this agent is and how it should behave. It also sees the whole group conversation."
      >
        <TextArea
          value={draft.content}
          onChange={(e) => patch({ content: e.target.value })}
          rows={7}
          placeholder="You are a careful researcher. Cite where each claim comes from."
        />
      </Field>

      <div className="grid gap-5 sm:grid-cols-2">
        <Field
          label="Model"
          hint={
            !provider
              ? "Uses the app's provider."
              : live.loading
                ? `Loading ${provider} models…`
                : live.source === "fallback"
                  ? `Built-in ${provider} list — the live list isn't available.`
                  : `Models ${provider} serves now. An agent can't use another provider.`
          }
        >
          <Select value={draft.model} onChange={(model) => patch({ model })}>
            <option value="">App default</option>
            {draft.model && !models.includes(draft.model) && (
              <option value={draft.model}>{draft.model}</option>
            )}
            {models.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Reasoning effort" hint="Provider-dependent.">
          <Select
            value={draft.reasoning_effort}
            onChange={(reasoning_effort) => patch({ reasoning_effort })}
          >
            <option value="">Default</option>
            <option value="low">Low</option>
            <option value="medium">Medium</option>
            <option value="high">High</option>
          </Select>
        </Field>
      </div>

      <Field label="Tools" hint="Which tools this agent may call during its turn.">
        <ToolPicker
          mode={draft.toolMode}
          list={draft.toolList}
          all={groups.tools}
          onMode={(toolMode) =>
            patch({ toolMode, toolList: toolMode === "all" ? [] : draft.toolList })
          }
          onList={(toolList) => patch({ toolList })}
        />
      </Field>

      <Field
        label="Max tool steps per reply"
        hint="Upper bound on tool-call rounds inside one reply (1–20)."
      >
        <Input
          type="number"
          min={1}
          max={20}
          value={draft.max_tool_turns}
          onChange={(e) => patch({ max_tool_turns: Number(e.target.value) })}
          className="w-28"
        />
      </Field>

      <label className="flex cursor-pointer items-start gap-2.5 text-sm text-fg">
        <input
          type="checkbox"
          className="mt-1"
          checked={draft.is_enabled}
          onChange={(e) => patch({ is_enabled: e.target.checked })}
        />
        <span>
          Enabled
          <span className="block text-2xs text-subtle">
            A disabled agent can't reply; groups that include it can't send until it is enabled or
            removed from the group.
          </span>
        </span>
      </label>

      {error && <p className="text-xs text-danger">{error}</p>}
      <div className="flex gap-2">
        <Button onClick={save} disabled={!canSave}>
          {saving ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
          {saving ? "Saving…" : editing ? "Save changes" : "Create agent"}
        </Button>
        <Button variant="ghost" onClick={onDone} disabled={saving}>
          Cancel
        </Button>
      </div>
      {editing && (
        <p className="text-2xs text-subtle">
          Changes apply from the next message in every group this agent is in.
        </p>
      )}
    </div>
  );
}

export function AgentsTab() {
  const groups = useGroupsContext();
  const [view, setView] = useState<{ mode: "list" } | { mode: "edit"; name: string | null }>({
    mode: "list",
  });
  const [deleting, setDeleting] = useState<{
    name: string;
    error: string | null;
    force: boolean;
  } | null>(null);
  const [busy, setBusy] = useState(false);

  const editing = useMemo(
    () =>
      view.mode === "edit" && view.name
        ? (groups.agents.find((a) => a.name === view.name) ?? null)
        : null,
    [view, groups.agents],
  );

  const doDelete = async (name: string, force: boolean) => {
    setBusy(true);
    try {
      await groups.deleteAgent(name, force);
      setDeleting(null);
    } catch (err) {
      const text = apiErrorText(err);
      // 409 = the agent is still a member of groups; offer to delete anyway.
      setDeleting({ name, error: text, force: text.includes("member of") });
    } finally {
      setBusy(false);
    }
  };

  if (view.mode === "edit") {
    return <AgentEditor original={editing} onDone={() => setView({ mode: "list" })} />;
  }

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <p className="max-w-md text-sm leading-relaxed text-muted">
          Agents are the participants you put into group chats. Define one once, then reuse it in
          any group — and as a target for delegated tasks.
        </p>
        <Button size="sm" onClick={() => setView({ mode: "edit", name: null })}>
          <Plus size={14} />
          New agent
        </Button>
      </div>

      {groups.agentsLoading && <p className="text-xs text-subtle">Loading…</p>}
      {!groups.agentsLoading && groups.agents.length === 0 && (
        <div className="rounded-md border border-dashed border-border px-4 py-8 text-center">
          <p className="text-sm text-fg">No agents yet</p>
          <p className="mt-1 text-xs text-muted">Create one to start a group chat.</p>
        </div>
      )}

      <div className="space-y-2">
        {groups.agents.map((a) => (
          <div key={a.name}>
            <AgentRow
              agent={a}
              onEdit={() => setView({ mode: "edit", name: a.name })}
              onDelete={() => setDeleting({ name: a.name, error: null, force: false })}
            />
            {deleting?.name === a.name && (
              <div className="mt-1 rounded-md border border-danger/30 bg-danger/5 px-3 py-2.5 text-xs">
                <p className="text-fg">
                  {deleting.error ? deleting.error : `Delete @${a.name}? This can't be undone.`}
                </p>
                {deleting.force && (
                  <p className="mt-1 text-muted">
                    Deleting anyway keeps those groups' history, but they can't send new messages
                    until @{a.name} is removed from them.
                  </p>
                )}
                <div className="mt-2 flex gap-2">
                  <Button
                    size="sm"
                    variant="danger"
                    disabled={busy}
                    onClick={() => doDelete(a.name, deleting.force)}
                  >
                    {busy && <Loader2 size={12} className="animate-spin" />}
                    {deleting.force ? "Delete anyway" : "Delete"}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => setDeleting(null)}
                  >
                    Cancel
                  </Button>
                </div>
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
