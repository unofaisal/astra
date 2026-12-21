import { useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, Download, Info, Pencil, Users, X } from "lucide-react";
import { toast } from "sonner";
import { APP_NAME } from "@/lib/brand";
import { useUi } from "@/app/ui-store";
import { apiErrorText } from "@/lib/api";
import {
  ENDED_REASON_TEXT,
  USER_AUTHOR,
  agentHue,
  type MentionOption,
} from "@/features/groups/group-util";
import type { GroupDetail } from "@/lib/types";
import { useGroupsContext } from "@/features/groups/use-groups";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Composer } from "@/features/chat/components/composer";
import { AgentAvatar, GroupMessageView, SpeakingRow } from "@/features/groups/group-message";
import { InlineRename } from "@/components/ui/inline-rename";
import { ConversationHeader } from "@/features/shell/conversation-header";

function exportGroup(group: GroupDetail) {
  const lines = [
    `# ${group.title || "Group chat"}`,
    "",
    `Participants: ${group.participants.join(", ")}`,
    "",
  ];
  for (const m of group.messages) {
    lines.push(`### ${m.author === USER_AUTHOR ? "You" : m.author}`, "");
    for (const tc of m.tool_calls || [])
      lines.push(`> \`${tc.tool_name}\` — ${tc.ok ? "ok" : "error"}`, "");
    lines.push(m.content || "", "");
  }
  const blob = new Blob([lines.join("\n")], { type: "text/markdown" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${(group.title || "group-chat").replace(/[^a-z0-9]+/gi, "-")}.md`;
  a.click();
  URL.revokeObjectURL(url);
}

export function GroupView() {
  const groups = useGroupsContext();
  const openGroupDialog = useUi((s) => s.openGroupDialog);
  const group = groups.active;
  const bottomRef = useRef<HTMLDivElement>(null);
  const sending = groups.activeGroupId !== null && groups.sendingIds.includes(groups.activeGroupId);
  const [renaming, setRenaming] = useState(false);

  // A rename belongs to one group; never carry it over to another.
  useEffect(() => setRenaming(false), [groups.activeGroupId]);

  // @-autocomplete offers the group's own participants (plus everyone),
  // each with the description from the agent directory.
  const mentionOptions = useMemo<MentionOption[]>(() => {
    if (!group) return [];
    const byName = new Map(groups.agents.map((a) => [a.name.toLowerCase(), a]));
    return [
      { name: "everyone", description: "Everyone replies, one after another" },
      ...group.participants.map((name) => ({
        name,
        description: byName.get(name.toLowerCase())?.description ?? "",
      })),
    ];
  }, [group, groups.agents]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [group?.messages.length, groups.speaking, sending]);

  const title =
    group?.title ||
    (group?.messages.find((m) => m.author === USER_AUTHOR)?.content?.slice(0, 60) ?? null);
  useEffect(() => {
    document.title = title ? `${title} · ${APP_NAME}` : APP_NAME;
  }, [title]);

  const notice = groups.notice;
  const endedText = group?.ended_reason
    ? (ENDED_REASON_TEXT[group.ended_reason] ?? `This group has stopped (${group.ended_reason}).`)
    : null;
  const defaultResponder = group?.participants[0];

  return (
    <div className="relative flex min-w-0 flex-1 flex-col">
      <ConversationHeader
        title={
          renaming && group ? (
            <InlineRename
              value={group.title ?? title ?? ""}
              placeholder="Group name"
              label="Group name"
              onCancel={() => setRenaming(false)}
              onSave={(name) => {
                setRenaming(false);
                groups
                  .updateGroup(group.group_id, { title: name })
                  .catch((err) => toast.error(apiErrorText(err)));
              }}
            />
          ) : (
            <h1
              className="truncate text-sm text-fg"
              title="Double-click to rename"
              onDoubleClick={() => group && !sending && setRenaming(true)}
            >
              {title || "New group"}
            </h1>
          )
        }
        subtitle={
          group && (
            <span className="flex items-center gap-1.5">
              {group.participants.slice(0, 5).map((p) => (
                <AgentAvatar key={p} name={p} size="sm" />
              ))}
              <span className="truncate">
                {group.participants.length > 5
                  ? `${group.participants.slice(0, 5).join(", ")} +${group.participants.length - 5}`
                  : group.participants.join(", ")}
              </span>
            </span>
          )
        }
        actions={
          group && (
            <>
              <IconButton label="Rename group" disabled={sending} onClick={() => setRenaming(true)}>
                <Pencil size={16} />
              </IconButton>
              <IconButton
                label="Members"
                onClick={() => openGroupDialog({ mode: "members", groupId: group.group_id })}
              >
                <Users size={16} />
              </IconButton>
              <IconButton
                label="Export as Markdown"
                onClick={() => {
                  if (group.messages.length === 0) {
                    toast.message("Nothing to export yet");
                    return;
                  }
                  exportGroup(group);
                  toast.success("Downloaded Markdown");
                }}
              >
                <Download size={16} />
              </IconButton>
            </>
          )
        }
      />

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        {groups.activeLoading && (
          <div className="px-4 py-10 text-center text-xs text-subtle">Loading…</div>
        )}

        {group && group.messages.length === 0 && !sending && (
          <div className="mx-auto flex w-full max-w-xl flex-1 flex-col justify-center px-5 py-10 animate-enter">
            <div className="mb-4 flex -space-x-1.5">
              {group.participants.slice(0, 6).map((p) => (
                <span key={p} className="rounded-md ring-2 ring-bg">
                  <AgentAvatar name={p} />
                </span>
              ))}
            </div>
            <h2 className="font-display text-3xl leading-tight tracking-tight text-fg">
              Start the conversation
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-muted">
              Address someone with <span className="font-mono text-fg">@name</span> or everyone with{" "}
              <span className="font-mono text-fg">@everyone</span>. Without a mention,{" "}
              <span className="font-mono text-fg">@{defaultResponder}</span> replies.
            </p>
            <ul className="mt-5 space-y-2">
              {group.participants.map((p) => {
                const a = groups.agents.find((x) => x.name.toLowerCase() === p.toLowerCase());
                return (
                  <li key={p} className="flex items-center gap-2.5 text-sm">
                    <AgentAvatar name={p} size="sm" />
                    <span
                      className="agent-name font-mono text-xs"
                      style={{ "--h": agentHue(p) } as React.CSSProperties}
                    >
                      @{p}
                    </span>
                    <span className="truncate text-xs text-muted">{a?.description}</span>
                  </li>
                );
              })}
            </ul>
          </div>
        )}

        {group && group.messages.length > 0 && (
          <div className="mx-auto w-full max-w-[512px] flex-1 space-y-4 px-4 py-4">
            {group.messages.map((m) => (
              <GroupMessageView key={m.message_id} message={m} participants={group.participants} />
            ))}
            {sending && <SpeakingRow name={groups.speaking} />}
            {endedText && (
              <div className="flex items-start gap-2 rounded-md border border-border bg-elevated/60 px-3 py-2 text-xs text-muted">
                <Info size={13} className="mt-0.5 shrink-0" />
                {endedText}
              </div>
            )}
            <div ref={bottomRef} />
          </div>
        )}
      </div>

      {notice && (
        <div className="mx-auto mb-2 w-full max-w-3xl px-4">
          <div
            role="alert"
            className={`flex items-start gap-2 rounded-md border px-3 py-2 text-xs ${
              notice.kind === "error"
                ? "border-danger/30 bg-danger/10 text-danger"
                : "border-border bg-elevated text-muted"
            }`}
          >
            {notice.kind === "error" ? (
              <AlertCircle size={13} className="mt-0.5 shrink-0" />
            ) : (
              <Info size={13} className="mt-0.5 shrink-0" />
            )}
            <span className="min-w-0 flex-1 whitespace-pre-wrap">{notice.text}</span>
            {notice.action === "members" && group && (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => openGroupDialog({ mode: "members", groupId: group.group_id })}
              >
                Edit members
              </Button>
            )}
            {notice.retryText && (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  const text = notice.retryText!;
                  groups.dismissNotice();
                  groups.sendMessage(text);
                }}
              >
                Retry
              </Button>
            )}
            <button
              type="button"
              aria-label="Dismiss"
              onClick={groups.dismissNotice}
              className="shrink-0 rounded-sm p-0.5 opacity-70 hover:opacity-100"
            >
              <X size={13} />
            </button>
          </div>
        </div>
      )}

      <Composer
        onSend={groups.sendMessage}
        onStop={groups.stop}
        isStreaming={sending}
        mentions={mentionOptions}
        placeholder={
          group ? `Message ${group.title || "the group"} — @ to mention…` : "Message the group…"
        }
      />
    </div>
  );
}
