import { useEffect, useRef, useState } from "react";
import { Room, RoomEvent, Track } from "livekit-client";
import { toast } from "sonner";
import { BASE_URL } from "@/lib/api";
import { useChatContext } from "@/features/chat/use-chat";

export type VoiceState = "off" | "connecting" | "listening" | "thinking" | "speaking";

/** Voice mode for the open chat: speech becomes a normal message, and the reply is read aloud as it streams. */
export function useVoice(send: (text: string) => void) {
  const chat = useChatContext();
  const room = useRef<Room | null>(null);
  const reply = useRef<{ after: number; spoken: number; started: boolean } | null>(null);
  const [state, setState] = useState<VoiceState>("off");
  const [heard, setHeard] = useState("");
  const [queued, setQueued] = useState<string | null>(null);
  const [muted, setMuted] = useState(false);
  const busy = useRef(false);
  busy.current = chat.isStreaming;
  const stopChat = useRef(chat.stop);
  stopChat.current = chat.stop;

  const publish = (topic: "say" | "hush", text = "") =>
    room.current?.localParticipant.publishData(new TextEncoder().encode(text), { reliable: true, topic });

  const stop = () => {
    const r = room.current;
    room.current = null;
    reply.current = null;
    setQueued(null);
    setState("off");
    void r?.disconnect();
  };
  useEffect(() => stop, []);

  const start = async () => {
    setState("connecting");
    setHeard("");
    setMuted(false);
    const r = new Room();
    room.current = r;
    try {
      const res = await fetch(`${BASE_URL}/voice/session`, { method: "POST" });
      const body = await res.json();
      if (!res.ok) throw new Error(body.detail ?? "Could not start voice.");
      r.on(RoomEvent.TrackSubscribed, (track) => {
        if (track.kind === Track.Kind.Audio) document.body.append(track.attach());
      });
      r.on(RoomEvent.TrackUnsubscribed, (track) => track.detach().forEach((el) => el.remove()));
      r.on(RoomEvent.ParticipantAttributesChanged, (_, p) => {
        const s = p.attributes["lk.agent.state"];
        if (s === "listening" || s === "thinking" || s === "speaking") setState(s);
      });
      r.on(RoomEvent.DataReceived, (data, _p, _k, topic) => {
        if (topic === "heard") return setHeard(new TextDecoder().decode(data));
        if (topic === "diag") return void toast.error(new TextDecoder().decode(data));
        if (topic !== "turn") return;
        const text = new TextDecoder().decode(data);
        setHeard(text);
        reply.current = null;
        void publish("hush");
        if (busy.current) stopChat.current();
        setQueued(text);
      });
      r.on(RoomEvent.Disconnected, () => room.current === r && stop());
      const wait = setTimeout(() => {
        if (room.current === r && r.remoteParticipants.size === 0) {
          toast.error("The voice agent did not answer. Open Settings, Agent tools, Voice calls to see why.");
          stop();
        }
      }, 20000);
      r.once(RoomEvent.Disconnected, () => clearTimeout(wait));
      await r.connect(body.url, body.token);
      await r.localParticipant.setMicrophoneEnabled(true);
      await r.startAudio();
    } catch (e) {
      toast.error((e as Error).message);
      stop();
    }
  };

  // Send what was said once any earlier reply has stopped.
  useEffect(() => {
    if (queued === null || chat.isStreaming) return;
    reply.current = { after: chat.turns.length, spoken: 0, started: false };
    setQueued(null);
    send(queued);
  }, [queued, chat.isStreaming]);

  // Read the reply sentence by sentence while it streams.
  useEffect(() => {
    const p = reply.current;
    if (!p) return;
    if (chat.isStreaming) p.started = true;
    const text = chat.turns
      .slice(p.after)
      .filter((t) => t.role === "assistant")
      .map((t) => t.content)
      .join(" ");
    const rest = text.slice(p.spoken);
    const done = p.started && !chat.isStreaming;
    const end = done ? rest.length : (/^[\s\S]*[.!?]\s/.exec(rest)?.[0].length ?? 0);
    if (end) {
      p.spoken += end;
      const say = rest.slice(0, end).replace(/```[\s\S]*?(```|$)/g, " code is on screen. ").replace(/[*#`_>|]/g, "").trim();
      if (say) void publish("say", say.slice(0, 4000));
    }
    if (done) reply.current = null;
  }, [chat.turns, chat.isStreaming]);

  const toggleMute = () => {
    void room.current?.localParticipant.setMicrophoneEnabled(muted);
    setMuted(!muted);
  };

  return { state, heard, muted, start, stop, toggleMute };
}
