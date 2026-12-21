"""Natural voice calls: browser, phone (SIP) or any client that can join a LiveKit room.
LiveKit handles turns, barge-in and resuming after false interruptions; OpenRouter does the models."""

import asyncio
import asyncio
import base64
import logging
import logging
import json
import os
from pathlib import Path

import httpx
from livekit import rtc
from livekit.agents import (Agent, AgentServer, AgentSession, APIConnectionError, JobContext, StopResponse,
                            TurnHandlingOptions, cli, function_tool, inference, stt)
from livekit.plugins import openai, silero

logger = logging.getLogger("astra.voice")
BASE = "https://openrouter.ai/api/v1"
PROMPT = (
    "You are on a live voice call. Answer in one to three short spoken sentences, with no lists or markdown. "
    "If the caller asks you to hold on, say 'Sure' and wait. If you did not catch something, ask. "
    "Never claim an action was done unless a tool result says so."
)


def settings() -> dict:
    data = {
        "voice_local_model": "base",
        "voice_input": "transcribe",  # or "multimodal": a chat model that accepts audio
        "voice_stt_model": "openai/whisper-1",
        "voice_llm_model": "google/gemini-2.5-flash",
        "voice_tts_model": "mistralai/voxtral-mini-tts-2603",
        "voice_tts_voice": "",
        "voice_allow_tools": False,
        "voice_turns": "smart",
    }
    path = Path(os.environ.get("ASTRA_SETTINGS_FILE", "astra_settings.json"))
    if path.is_file():
        data.update({k: v for k, v in json.loads(path.read_text()).items() if k in data})
    return data


class LocalSTT(stt.STT):
    """Speech recognition on this computer (faster-whisper): free, and needs no OpenRouter balance."""

    def __init__(self, model) -> None:
        super().__init__(capabilities=stt.STTCapabilities(streaming=False, interim_results=False))
        self._model = model

    async def _recognize_impl(self, buffer, *, language=None, conn_options=None):
        import asyncio

        import numpy as np

        frame = rtc.combine_audio_frames(buffer)

        def work() -> str:
            pcm = np.frombuffer(frame.data, dtype=np.int16).reshape(-1, frame.num_channels)[:, 0].astype(np.float32) / 32768
            if frame.sample_rate != 16000:  # plain resampling is enough for speech
                pcm = np.interp(np.linspace(0, len(pcm) - 1, int(len(pcm) * 16000 / frame.sample_rate)), np.arange(len(pcm)), pcm).astype(np.float32)
            audio = pcm
            segments, _ = self._model.transcribe(audio, beam_size=1, vad_filter=False)
            return " ".join(s.text.strip() for s in segments)

        text = await asyncio.to_thread(work)
        return stt.SpeechEvent(type=stt.SpeechEventType.FINAL_TRANSCRIPT,
                               alternatives=[stt.SpeechData(language=language or "en", text=text.strip())])


class MultimodalSTT(stt.STT):
    """Hears speech with any OpenRouter chat model that accepts audio input."""

    def __init__(self, model: str, key: str) -> None:
        super().__init__(capabilities=stt.STTCapabilities(streaming=False, interim_results=False))
        self._name, self._http = model, httpx.AsyncClient(base_url=BASE, headers={"Authorization": f"Bearer {key}"}, timeout=30)

    async def _recognize_impl(self, buffer, *, language=None, conn_options=None):
        wav = rtc.combine_audio_frames(buffer).to_wav_bytes()
        audio = {"data": base64.b64encode(wav).decode(), "format": "wav"}
        content = [{"type": "text", "text": "Write exactly what is said. Output only the words, or nothing if there is no speech."},
                   {"type": "input_audio", "input_audio": audio}]
        try:
            res = await self._http.post("/chat/completions", json={"model": self._name, "messages": [{"role": "user", "content": content}]})
            res.raise_for_status()
            text = res.json()["choices"][0]["message"]["content"] or ""
        except (httpx.HTTPError, KeyError) as exc:
            raise APIConnectionError() from exc
        return stt.SpeechEvent(type=stt.SpeechEventType.FINAL_TRANSCRIPT,
                               alternatives=[stt.SpeechData(language=language or "en", text=text.strip())])


class ChatVoice(Agent):
    """Voice mode in the chat: only listens and speaks. The chat screen runs the message, so history,
    tools and approvals behave exactly as they do when typing."""

    def __init__(self, room: rtc.Room) -> None:
        self._room = room
        super().__init__(instructions=PROMPT)

    async def on_user_turn_completed(self, turn_ctx, new_message) -> None:
        text = (new_message.text_content or "").strip()
        if text:
            await self._room.local_participant.publish_data(text[:12000], topic="turn")
        raise StopResponse()


class Assistant(Agent):
    def __init__(self, allow_tools: bool) -> None:
        self._session_id = None
        super().__init__(instructions=PROMPT, tools=[function_tool(self.ask_astra)] if allow_tools else [])

    async def ask_astra(self, request: str) -> str:
        """Give a task to the Astra agent, which has tools. Say you are on it before calling."""
        url = os.environ.get("ASTRA_URL", "http://127.0.0.1:8000")
        try:
            async with httpx.AsyncClient(timeout=180) as http:
                res = await http.post(f"{url}/chat", json={"message": request, "session_id": self._session_id})
                res.raise_for_status()
        except httpx.HTTPError:
            return "Astra could not be reached or took too long. The task may still be running."
        body = res.json()
        self._session_id = body.get("session_id")
        return body.get("final_text") or body.get("error") or "Astra needs input on screen."

    async def on_user_turn_completed(self, turn_ctx, new_message) -> None:
        # Keep long calls fast: only recent history goes to the model.
        turn_ctx.truncate(max_items=40)


def prewarm(proc) -> None:
    proc.userdata["vad"] = silero.VAD.load()  # once per worker, not on the call's event loop
    cfg = settings()
    if cfg["voice_input"] == "local":
        from faster_whisper import WhisperModel

        proc.userdata["whisper"] = WhisperModel(cfg["voice_local_model"], device="cpu", compute_type="int8")


server = AgentServer(port=0)  # a free port, so a restart never collides with the previous agent


server.setup_fnc = prewarm


@server.rtc_session(agent_name="astra")
async def entrypoint(ctx: JobContext) -> None:
    cfg, key = settings(), os.environ["OPENROUTER_API_KEY"]
    ears = (LocalSTT(ctx.proc.userdata["whisper"]) if cfg["voice_input"] == "local" else MultimodalSTT(cfg["voice_llm_model"], key) if cfg["voice_input"] == "multimodal"
            else openai.STT(model=cfg["voice_stt_model"], base_url=BASE, api_key=key, use_realtime=False))
    voice = {"voice": cfg["voice_tts_voice"] or "alloy"}
    in_chat = ctx.job.metadata == "chat"
    session = AgentSession(
        vad=ctx.proc.userdata["vad"],
        stt=ears,
        llm=openai.LLM(model=cfg["voice_llm_model"], base_url=BASE, api_key=key),
        tts=openai.TTS(model=cfg["voice_tts_model"], base_url=BASE, api_key=key, response_format="mp3", **voice),
        turn_handling=TurnHandlingOptions(
            turn_detection=inference.TurnDetector(version="v1-mini") if cfg["voice_turns"] == "smart" else "vad",
            preemptive_generation={"enabled": not in_chat},
            interruption={"mode": "vad", "min_duration": 0.5, "resume_false_interruption": True},
        ),
    )
    def tell(topic: str, text: str) -> None:
        logger.info("%s: %s", topic, text)
        asyncio.ensure_future(ctx.room.local_participant.publish_data(text[:2000], topic=topic))

    @session.on("user_input_transcribed")
    def _heard(ev) -> None:
        if in_chat and ev.transcript:
            tell("heard", ev.transcript)

    @session.on("error")
    def _failed(ev) -> None:
        tell("diag", f"The voice agent hit an error: {getattr(ev, 'error', ev)}")

    if in_chat:
        @ctx.room.on("data_received")
        def on_data(packet: rtc.DataPacket) -> None:
            if packet.topic == "say":
                session.say(packet.data.decode(), add_to_chat_ctx=False)
            elif packet.topic == "hush":
                session.interrupt()

        await session.start(agent=ChatVoice(ctx.room), room=ctx.room)
        return
    await session.start(agent=Assistant(cfg["voice_allow_tools"]), room=ctx.room)
    await session.generate_reply(instructions="Greet the caller briefly.")


if __name__ == "__main__":
    cli.run_app(server)
