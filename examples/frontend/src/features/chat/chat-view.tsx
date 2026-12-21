import { Button } from "@/components/ui/button";
import { Mic } from "lucide-react";
import { useVoice } from "@/features/chat/use-voice";
import { VoicePanel } from "@/features/chat/voice-panel";
import { uploadFile } from "@/lib/api";
import { useState } from "react";
import { Composer } from "@/features/chat/components/composer";
import { MessageStream } from "@/features/chat/components/message-stream";
import { useChatContext } from "@/features/chat/use-chat";
import { useProjects } from "@/features/projects/use-projects";
import { useConfig } from "@/features/settings/use-config";
import { useModels } from "@/features/settings/use-models";
import { ChatHeader } from "./chat-header";

/** One single-agent chat: header, the conversation, and the input dock. */
export function ChatView() {
  const chat = useChatContext();
  const { data: config } = useConfig();
  const { data: projects = [] } = useProjects();
  const live = useModels({ provider: config?.provider ?? "", enabled: !!config });
  // A model chosen for THIS chat only; the saved default applies otherwise.
  const [override, setOverride] = useState<{ sessionKey: string; model: string } | null>(null);
  const sessionKey = chat.activeSessionId ?? "new";
  const chosen = override && override.sessionKey === sessionKey ? override.model : null;
  const model = chosen ?? config?.model ?? "";

  const projectId = chat.activeProjectId ?? chat.draftProjectId;
  const projectName = projects.find((p) => p.project_id === projectId)?.name ?? null;

  const voice = useVoice((text) => chat.sendMessage(text, { model: chosen }));
  return (
    <div className="flex h-full min-w-0 flex-1 flex-col">
      <ChatHeader />
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        {chat.loadingSession ? (
          <div className="px-4 py-10 text-center text-xs text-subtle" role="status">
            Loading…
          </div>
        ) : (
          <MessageStream
            projectName={projectName}
            onStarter={(text) => chat.sendMessage(text, { model: chosen })}
            onRegenerate={chat.regenerate}
          />
        )}
      </div>
      {chat.error && (
        <div
          role="alert"
          className="mx-auto mb-2 flex w-full max-w-[512px] items-center gap-2 px-4"
        >
          <p className="flex-1 rounded-xl border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger">
            {chat.error}
          </p>
        </div>
      )}
      {voice.state !== "off" && <VoicePanel voice={voice} />}
      {voice.state === "off" && (
        <div className="mx-auto flex w-full max-w-[512px] justify-end px-4 pb-1">
          <Button variant="ghost" size="sm" onClick={voice.start}>
            <Mic size={16} />
            Talk
          </Button>
        </div>
      )}
      {(voice.state === "off" || chat.pendingClarification) && (
      <Composer
        onSend={(text, attachments) => chat.sendMessage(text, { model: chosen, attachments })}
        onAttach={uploadFile}
        onAnswerClarification={chat.answerClarification}
        onStop={chat.stop}
        isStreaming={chat.isStreaming}
        clarification={chat.pendingClarification}
        model={model}
        models={live.models}
        onModelChange={(m) => setOverride({ sessionKey, model: m })}
      />
      )}
    </div>
  );
}
