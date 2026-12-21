"""Checks each model chosen for voice calls against OpenRouter, one step at a time."""

import base64

import httpx

BASE = "https://openrouter.ai/api/v1"


async def run(key: str, cfg: dict) -> list:
    steps, audio = [], None
    async with httpx.AsyncClient(base_url=BASE, headers={"Authorization": f"Bearer {key}"}, timeout=40) as http:
        async def step(name, call):
            try:
                steps.append({"stage": name, "name": name, "ok": True, "detail": await call()})
            except Exception as exc:  # shown to the person, not hidden
                resp = getattr(exc, "response", None)
                body = getattr(resp, "text", "")
                hint = {402: " Your OpenRouter account has no credits for this model. Add credits, or choose a free model.",
                        401: " OpenRouter rejected the key. Check it in Model & API.",
                        404: " OpenRouter does not know this model name. Pick one from the list."}.get(getattr(resp, "status_code", 0), "")
                if "balance for audio" in body:
                    hint = " OpenRouter needs at least $0.50 in your account for audio input, even for free models. Choose 'On this computer (free)' to avoid this."
                steps.append({"stage": name, "name": name, "ok": False, "detail": f"{exc} {body[:300]}".strip() + hint})

        async def speak():
            nonlocal audio
            body = {"model": cfg["voice_tts_model"], "input": "Hello, this is a test.", "response_format": "mp3"}
            if cfg["voice_tts_voice"]:
                body["voice"] = cfg["voice_tts_voice"]
            r = await http.post("/audio/speech", json=body)
            r.raise_for_status()
            audio = r.content
            return f"{len(audio)} bytes of audio"

        async def hear():
            if audio is None:
                raise RuntimeError("Skipped: needs the speaking test to pass first.")
            data = base64.b64encode(audio).decode()
            if cfg["voice_input"] == "local":
                import asyncio, io

                import av
                import numpy as np
                from faster_whisper import WhisperModel

                def work() -> str:
                    model = WhisperModel(cfg["voice_local_model"], device="cpu", compute_type="int8")
                    rs, parts = av.AudioResampler(format="flt", layout="mono", rate=16000), []
                    with av.open(io.BytesIO(audio)) as box:
                        for fr in box.decode(audio=0):
                            parts += [np.asarray(f.to_ndarray()).reshape(-1) for f in rs.resample(fr)]
                    segs, _ = model.transcribe(np.concatenate(parts).astype(np.float32), beam_size=1)
                    return " ".join(s.text.strip() for s in segs)

                return f"Heard: {await asyncio.to_thread(work)!r}"
            if cfg["voice_input"] == "multimodal":  # the same path a call uses: a chat model that accepts audio
                r = await http.post("/chat/completions", json={"model": cfg["voice_llm_model"], "max_tokens": 60, "messages": [{"role": "user", "content": [
                    {"type": "text", "text": "Write exactly what is said."}, {"type": "input_audio", "input_audio": {"data": data, "format": "mp3"}}]}]})
                r.raise_for_status()
                return f"Heard: {r.json()['choices'][0]['message']['content']!r}"
            r = await http.post("/audio/transcriptions", json={"model": cfg["voice_stt_model"], "input_audio": {"data": data, "format": "mp3"}})
            r.raise_for_status()
            return f"Heard: {r.json().get('text', '')!r}"

        async def think():
            r = await http.post("/chat/completions", json={"model": cfg["voice_llm_model"], "messages": [{"role": "user", "content": "Say hi."}], "max_tokens": 20})
            r.raise_for_status()
            return "Answered"

        await step("Speaking model", speak)
        await step("Hearing (multimodal model)" if cfg["voice_input"] == "multimodal" else "Hearing (on this computer)" if cfg["voice_input"] == "local" else "Transcription model", hear)
        await step("Conversation model", think)
    return steps
