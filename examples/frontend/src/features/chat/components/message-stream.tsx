import { Fragment, useEffect, useMemo, useRef } from "react";
import { useChatContext } from "@/features/chat/use-chat";
import { groupTurnsForDisplay } from "@/features/chat/transform";
import { EmptyState } from "@/features/chat/components/empty-state";
import { Message } from "@/features/chat/components/message";
import { ReadReceipt } from "@/features/chat/components/read-receipt";

export function MessageStream({
  onStarter,
  onRegenerate,
  projectName,
}: {
  onStarter: (text: string) => void;
  onRegenerate: () => void;
  projectName?: string | null;
}) {
  const chat = useChatContext();
  const bottomRef = useRef<HTMLDivElement>(null);

  // Consecutive assistant-role turns (multi-round tool-calling, or a
  // clarification pause immediately followed by its resume) are merged
  // into one display group here — see groupTurnsForDisplay's docstring.
  // This runs identically whether chat.turns came from live streaming
  // or a reloaded session, so the chain reads the same way either way.
  const groups = useMemo(() => groupTurnsForDisplay(chat.turns), [chat.turns]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [groups]);

  if (groups.length === 0) {
    return <EmptyState onPick={onStarter} projectName={projectName} />;
  }

  const lastAssistantIdx = [...groups].reverse().findIndex((t) => t.role === "assistant");
  const lastAssistantRealIdx = lastAssistantIdx === -1 ? -1 : groups.length - 1 - lastAssistantIdx;

  const lastUserIdx = [...groups].reverse().findIndex((t) => t.role === "user");
  const lastUserRealIdx = lastUserIdx === -1 ? -1 : groups.length - 1 - lastUserIdx;
  // Under your latest message while the agent works: "Sending" until it has started, then "Read".
  const receipt =
    chat.isStreaming && lastUserRealIdx !== -1
      ? lastUserRealIdx === groups.length - 1
        ? "sending"
        : "read"
      : null;

  return (
    <div className="mx-auto w-full max-w-[512px] flex-1 space-y-3.5 px-4 py-4">
      {groups.map((turn, i) => (
        <Fragment key={turn.id}>
          <Message
            turn={turn}
            isLastAssistant={i === lastAssistantRealIdx && !chat.isStreaming}
            liveBrowser={i === lastAssistantRealIdx}
            onRegenerate={onRegenerate}
          />
          {receipt && i === lastUserRealIdx && <ReadReceipt state={receipt} />}
        </Fragment>
      ))}
      <div ref={bottomRef} />
    </div>
  );
}
