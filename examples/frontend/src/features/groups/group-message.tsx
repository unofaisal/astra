import { useState } from "react";
import { AlertCircle, Check, Copy } from "lucide-react";
import { toast } from "sonner";
import {
  USER_AUTHOR,
  agentHue,
  failureKind,
  splitMentions,
  toolCallsToItems,
} from "@/features/groups/group-util";
import type { GroupMessage } from "@/lib/types";
import { IconButton } from "@/components/ui/icon-button";
import { ActivityDropdown } from "@/features/chat/components/activity-timeline";
import { Markdown } from "@/features/chat/components/markdown-lazy";
import { TypingIndicator } from "@/features/chat/components/message";

const hueStyle = (name: string) => ({ "--h": agentHue(name) }) as React.CSSProperties;

export function AgentAvatar({ name, size = "md" }: { name: string; size?: "sm" | "md" }) {
  return (
    <span
      className={`agent-avatar flex shrink-0 items-center justify-center font-mono uppercase ${
        size === "md" ? "size-8 rounded-md text-sm" : "size-5 rounded-sm text-2xs"
      }`}
      style={hueStyle(name)}
      aria-hidden
    >
      {name.slice(0, 1)}
    </span>
  );
}

function clock(ts: number) {
  return new Date(ts * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/** The human's message: right-aligned like single-agent chat, with the
 * @mentions that actually address a participant highlighted. */
function UserMessage({ message, participants }: { message: GroupMessage; participants: string[] }) {
  const parts = splitMentions(message.content || "", participants);
  const pending = message.message_id.startsWith("local-");
  return (
    <article className={`flex justify-end animate-enter ${pending ? "opacity-70" : ""}`}>
      <div className="max-w-lg rounded-xl rounded-br-sm border border-border bg-elevated px-4 py-3 text-sm leading-relaxed text-fg shadow-raised">
        <div className="whitespace-pre-wrap">
          {parts.map((p, i) =>
            p.mention ? (
              <span
                key={i}
                className="agent-mention rounded-xs px-1"
                style={hueStyle(p.text.slice(1))}
              >
                {p.text}
              </span>
            ) : (
              <span key={i}>{p.text}</span>
            ),
          )}
        </div>
      </div>
    </article>
  );
}

function AgentMessage({ message }: { message: GroupMessage }) {
  const [copied, setCopied] = useState(false);
  const failure = failureKind(message.content);
  const items = toolCallsToItems(message.message_id, message.tool_calls || []);
  const tokens = message.input_tokens + message.output_tokens;

  const copy = async () => {
    await navigator.clipboard.writeText(message.content || "");
    setCopied(true);
    toast.success("Copied message");
    setTimeout(() => setCopied(false), 1400);
  };

  return (
    <article className="group flex gap-3 animate-enter">
      <div className="mt-1 hidden sm:block">
        <AgentAvatar name={message.author} />
      </div>
      <div className="min-w-0 flex-1">
        <div className="mb-1 flex items-baseline gap-2">
          <span
            className="agent-name font-mono text-2xs uppercase tracking-[0.18em]"
            style={hueStyle(message.author)}
          >
            {message.author}
          </span>
          <span className="font-mono text-2xs text-subtle">{clock(message.timestamp)}</span>
          {tokens > 0 && <span className="font-mono text-2xs text-subtle">{tokens} tok</span>}
        </div>

        {items.length > 0 && <ActivityDropdown items={items} />}

        {failure ? (
          <div className="mb-2 flex items-start gap-2 rounded-md border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger">
            <AlertCircle size={13} className="mt-0.5 shrink-0" />
            <span className="whitespace-pre-wrap">
              {failure === "quota" ? "Quota exceeded for this reply." : "This reply failed."}{" "}
              <span className="text-danger/80">{message.content}</span>
            </span>
          </div>
        ) : (
          <Markdown content={message.content || ""} />
        )}

        {!failure && message.content && (
          <div className="mt-1 flex items-center gap-0.5 opacity-100 md:opacity-0 md:transition-opacity md:duration-(--motion-quick) md:group-hover:opacity-100">
            <IconButton label={copied ? "Copied" : "Copy"} size="sm" onClick={copy}>
              {copied ? <Check size={14} className="text-success" /> : <Copy size={14} />}
            </IconButton>
          </div>
        )}
      </div>
    </article>
  );
}

export function GroupMessageView({
  message,
  participants,
}: {
  message: GroupMessage;
  participants: string[];
}) {
  return message.author === USER_AUTHOR ? (
    <UserMessage message={message} participants={participants} />
  ) : (
    <AgentMessage message={message} />
  );
}

/** Shown while we wait for a speaker's whole turn to arrive. */
export function SpeakingRow({ name }: { name: string | null }) {
  return (
    <article className="flex gap-3 animate-enter" aria-live="polite">
      <div className="mt-1 hidden sm:block">
        {name ? <AgentAvatar name={name} /> : <span className="size-8" />}
      </div>
      <div>
        <div className="font-mono text-2xs uppercase tracking-[0.18em] text-subtle">
          {name ? (
            <>
              <span className="agent-name" style={hueStyle(name)}>
                {name}
              </span>{" "}
              is working…
            </>
          ) : (
            "Waiting for the group…"
          )}
        </div>
        <TypingIndicator />
      </div>
    </article>
  );
}
