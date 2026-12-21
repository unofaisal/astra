"""What OpenRouter actually offers for voice, and a check that the chosen models work."""

import time

import httpx

BASE = "https://openrouter.ai/api/v1"
_cache = {}


async def _list(query: str) -> list:
    hit = _cache.get(query)
    if hit and time.monotonic() - hit[0] < 600:
        return hit[1]
    async with httpx.AsyncClient(timeout=15) as http:
        res = await http.get(f"{BASE}/models?{query}")
        res.raise_for_status()
    rows = [{"id": m["id"], "name": m.get("name") or m["id"], "voices": m.get("supported_voices") or []} for m in res.json()["data"]]
    _cache[query] = (time.monotonic(), rows)
    return rows


async def catalog() -> dict:
    out = {}
    for name, query in (("stt", "output_modalities=transcription"), ("tts", "output_modalities=speech"), ("hearing", "input_modalities=audio")):
        try:
            out[name] = await _list(query)
        except (httpx.HTTPError, KeyError, ValueError):
            out[name] = []
    return out
