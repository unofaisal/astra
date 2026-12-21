import { Mic, MicOff, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { useVoice } from "@/features/chat/use-voice";

const LABEL = { off: "", connecting: "Connecting", listening: "Listening", thinking: "Thinking", speaking: "Speaking" };

export function VoicePanel({ voice }: { voice: ReturnType<typeof useVoice> }) {
  const { state, muted, heard } = voice;
  const motion = state === "speaking" ? "motion-safe:animate-pulse scale-110" : state === "thinking" || state === "connecting" ? "motion-safe:animate-spin" : "";
  return (
    <section aria-label="Voice mode" className="mx-auto mb-3 flex w-full max-w-[512px] flex-col items-center gap-3 px-4 py-3">
      <div
        aria-hidden="true"
        className={`size-20 rounded-full bg-gradient-to-br from-sky-300 via-indigo-400 to-fuchsia-400 shadow-lg transition-transform ${motion} ${muted ? "opacity-40 grayscale" : ""}`}
      />
      <p role="status" className="text-sm font-medium">{muted ? "Microphone off" : LABEL[state]}</p>
      <p className="line-clamp-2 min-h-5 text-center text-xs text-subtle">{heard || "Start talking. You can interrupt at any time."}</p>
      <div className="flex gap-3">
        <Button variant="ghost" size="sm" onClick={voice.toggleMute} aria-pressed={muted}>
          {muted ? <MicOff size={16} /> : <Mic size={16} />}
          {muted ? "Unmute" : "Mute"}
        </Button>
        <Button variant="ghost" size="sm" onClick={voice.stop}>
          <X size={16} />
          End voice
        </Button>
      </div>
    </section>
  );
}
