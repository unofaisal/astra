import { Fragment, useState } from "react";
import { AlertCircle, Check, Copy, Paperclip, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import type { Turn } from "@/lib/types";
import { IconButton } from "@/components/ui/icon-button";
import { ActivityDropdown } from "@/features/chat/components/activity-timeline";
import { fileUrl } from "@/lib/api";
import { Markdown } from "@/features/chat/components/markdown-lazy";
import { visibleItems } from "@/features/chat/display";
import { BrowserCard } from "@/features/browser/browser-card";
import { useDisplay } from "@/features/settings/display-store";
import { ChatCards } from "@/features/ui/chat-cards";
import { layoutExtras } from "@/features/ui/layout";

export function TypingIndicator() {
  return (
    <div className="flex items-center gap-1 py-2" aria-label="Waiting for first token">
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          className="size-1.5 rounded-full bg-accent"
          style={{ animation: `pulse-dot 0.9s ease-in-out ${i * 0.15}s infinite` }}
        />
      ))}
    </div>
  );
}

/** An assistant reply segment: a rounded glass bubble, as in the Hark feed. */
function Bubble({ children }: { children: React.ReactNode }) {
  return (
    <div className="w-full rounded-3xl bg-bubble px-4 py-3.5 text-[15.5px] leading-snug text-fg [&>*:first-child]:mt-0 [&>*:last-child]:mb-0">
      {children}
    </div>
  );
}

function Actions({
  onCopy,
  onRegenerate,
  copied,
  align = "start",
}: {
  onCopy: () => void;
  onRegenerate?: () => void;
  copied: boolean;
  align?: "start" | "end";
}) {
  return (
    <div
      className={`mt-1 flex items-center gap-0.5 opacity-100 md:opacity-0 md:transition-opacity md:duration-(--motion-quick) md:group-hover:opacity-100 ${
        align === "end" ? "justify-end" : ""
      }`}
    >
      <IconButton label={copied ? "Copied" : "Copy"} size="sm" onClick={onCopy}>
        {copied ? <Check size={14} className="text-success" /> : <Copy size={14} />}
      </IconButton>
      {onRegenerate && (
        <IconButton label="Regenerate" size="sm" onClick={onRegenerate}>
          <RotateCcw size={14} />
        </IconButton>
      )}
    </div>
  );
}

export function Message({
  turn,
  isLastAssistant,
  liveBrowser = false,
  onRegenerate,
}: {
  turn: Turn;
  isLastAssistant: boolean;
  /** This reply is the newest one in the chat, so its browser view may stream live. */
  liveBrowser?: boolean;
  onRegenerate?: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const showReasoning = useDisplay((s) => s.showReasoning);
  const showToolTraces = useDisplay((s) => s.showToolTraces);
  const copy = async () => {
    await navigator.clipboard.writeText(turn.content);
    setCopied(true);
    toast.success("Copied message");
    setTimeout(() => setCopied(false), 1400);
  };

  if (turn.role === "user") {
    return (
      <article className="group flex justify-end animate-enter">
        <div className="max-w-[360px]">
          <div className="rounded-[22px] bg-bubble-user px-4 py-2.5 text-[15.5px] leading-snug text-fg/75">
            {turn.attachments && turn.attachments.length > 0 && (
              <div className="mb-2 flex flex-wrap gap-1.5">
                {turn.attachments.map((a, i) =>
                  a.id && a.mime_type?.startsWith("image/") ? (
                    <a key={i} href={fileUrl(a.id)} target="_blank" rel="noopener noreferrer" title={a.file_name}>
                      <img src={fileUrl(a.id)} alt={a.file_name || "attached image"} loading="lazy" className="max-h-32 max-w-full rounded-lg object-cover" />
                    </a>
                  ) : (
                    <span
                      key={i}
                      className="flex items-center gap-1 rounded-sm bg-hover px-1.5 py-0.5 text-xs text-muted"
                    >
                      <Paperclip size={11} />
                      {a.file_name || "attachment"}
                    </span>
                  ),
                )}
              </div>
            )}
            <div className="whitespace-pre-wrap">{turn.content}</div>
          </div>
          <Actions onCopy={copy} copied={copied} align="end" />
        </div>
      </article>
    );
  }

  const segments = turn.segments || [];
  const waiting = turn.streaming && segments.length === 0;
  const lastSegmentIdx = segments.length - 1;
  // Defensive fallback: if segments somehow ended up empty while there
  // IS finished content (a future reducer change forgets to mirror an
  // update into segments, an older cached/restored turn predates the
  // segments field, etc.) — show the raw content rather than silently
  // rendering nothing. This exact gap (content updated, segments not)
  // is what caused responses to disappear entirely before.
  // The browser's live view is one card per reply, under the first step that used the
  // browser. It is the work itself rather than a trace of it, so hiding reasoning or
  // tool traces (Settings → Appearance) leaves it in place.
  const extras = layoutExtras(segments);
  // Only the newest live view in the newest reply connects to the stream; older ones keep their last picture.
  const lastBrowserId = [...extras.values()].flat().filter((e) => e.kind === "browser").at(-1)?.id;
  const showContentFallback = !turn.streaming && segments.length === 0 && turn.content;

  return (
    <article className="group animate-enter">
      <div className="space-y-2">
        {/* The interleaved chain: a thought/tool dropdown, then maybe a
            standalone paragraph of response text (no dropdown, no extra
            avatar), then maybe another dropdown below that text, and so
            on — in the exact order the model actually produced them. See
            lib/chat/segments.ts for how this sequence is built. */}
        {segments.map((seg, i) => {
          const isLastSegment = i === lastSegmentIdx;
          // Only the segment currently being written into should show
          // as "active" (pulsing dot, shimmer) — earlier, already-closed
          // segments stay static even while the turn overall is still
          // streaming.
          const segmentStreaming = turn.streaming && isLastSegment;
          if (seg.type !== "activity") {
            return (
              <Bubble key={seg.id}>
                <Markdown content={seg.content} />
              </Bubble>
            );
          }
          const items = visibleItems(seg.items, { showReasoning, showToolTraces });
          return (
            <Fragment key={seg.id}>
              {items.length > 0 && <ActivityDropdown items={items} streaming={segmentStreaming} />}
              {(extras.get(i) ?? []).map((e) =>
                e.kind === "browser" ? (
                  <BrowserCard key={e.id} calls={e.calls} streaming={Boolean(turn.streaming)} live={liveBrowser && e.id === lastBrowserId} />
                ) : (
                  <ChatCards key={e.id} calls={[e.call]} />
                ),
              )}
              {/* Everything this step did is hidden: still show that the agent is working. */}
              {items.length === 0 && segmentStreaming && !extras.get(i)?.length && (
                <Bubble>
                  <TypingIndicator />
                </Bubble>
              )}
            </Fragment>
          );
        })}
        {showContentFallback && (
          <Bubble>
            <Markdown content={turn.content} />
          </Bubble>
        )}

        {turn.isError && (
          <div className="mb-2 flex items-center gap-2 rounded-md border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger">
            <AlertCircle size={13} />
            This response ended with an error.
          </div>
        )}
        {waiting && (
          <Bubble>
            <TypingIndicator />
          </Bubble>
        )}
        {!turn.streaming && turn.content && (
          <Actions
            onCopy={copy}
            copied={copied}
            onRegenerate={isLastAssistant ? onRegenerate : undefined}
          />
        )}
      </div>
    </article>
  );
}
