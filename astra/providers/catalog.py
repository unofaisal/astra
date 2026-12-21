"""Live model discovery: ask a provider which models it serves right now.

Providers add and retire models constantly, so a hardcoded list is stale by
construction. Nearly every provider astra supports exposes the
OpenAI-compatible ``GET {base_url}/models``; this module calls it, cleans the
result, and caches it.

Design rules (what makes this safe to put behind a settings dropdown):

  * It NEVER raises. A UI that is mid-way through switching providers must
    always get *something* usable, so every failure becomes a ``ModelList``
    with ``source`` saying how trustworthy it is:
        "live"      just fetched from the provider
        "cached"    fetched earlier, still within the TTL
        "stale"     the fetch failed, so an older successful result is served
        "fallback"  nothing live is available; the curated short list is used
    and ``error`` carrying a human-readable reason (never the API key).
  * Results are cached per (provider, base URL, key fingerprint) because
    different keys can see different models. The key itself is never stored,
    only a short hash of it. Concurrent requests for the same key share one
    network call.
  * Without an API key no request is made at all (except for local,
    keyless servers such as vLLM), rather than sending an unauthenticated
    request that can only fail.
  * The filter that hides obviously non-chat models (embeddings, speech,
    image generation, ...) is deliberately conservative, and the list can
    still be incomplete — callers should always let users type a model id.
"""

from __future__ import annotations

import asyncio
import hashlib
import logging
import time
from dataclasses import dataclass
from typing import Any, Optional
from urllib.parse import urlparse

import httpx

from .registry import get_provider

logger = logging.getLogger(__name__)

# Substrings that mark a model as not usable for chat completions.
_NON_CHAT = (
    "embed",
    "whisper",
    "tts",
    "dall-e",
    "moderation",
    "rerank",
    "transcribe",
    "gpt-image",
    "sora",
    "imagen",
    "veo-",
    "davinci",
    "babbage",
    "-realtime",
    "stable-diffusion",
)

_LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1", "0.0.0.0"}


@dataclass
class ModelList:
    provider: str
    models: list[str]
    source: str  # "live" | "cached" | "stale" | "fallback"
    error: Optional[str] = None
    fetched_at: Optional[float] = None  # when `models` was fetched live (None for fallback)

    def to_dict(self) -> dict[str, Any]:
        return {
            "provider": self.provider,
            "models": self.models,
            "source": self.source,
            "error": self.error,
            "fetched_at": self.fetched_at,
        }


def is_chat_model(model_id: str) -> bool:
    low = model_id.lower()
    return not any(s in low for s in _NON_CHAT)


def parse_models(provider: str, payload: Any) -> list[str]:
    """Extract chat-model ids from a /models response.

    Handles the shapes seen in the wild: ``{"data": [{"id": ...}]}`` (most),
    a bare list (Together), string items, and Google's ``models/`` id prefix.
    Newest first when the provider reports creation times, else A→Z.
    """
    items = payload.get("data", []) if isinstance(payload, dict) else payload
    if not isinstance(items, list):
        return []
    rows: list[tuple[str, Optional[float]]] = []
    for it in items:
        if isinstance(it, str):
            mid, created = it, None
        elif isinstance(it, dict):
            mid = it.get("id") or it.get("name")
            created = it.get("created")
        else:
            continue
        if not isinstance(mid, str) or not mid.strip():
            continue
        mid = mid.strip()
        if provider == "google" and mid.startswith("models/"):
            mid = mid[len("models/") :]  # the chat endpoint takes the bare id
        if not is_chat_model(mid):
            continue
        rows.append((mid, float(created) if isinstance(created, (int, float)) else None))
    seen: set[str] = set()
    rows = [r for r in rows if not (r[0] in seen or seen.add(r[0]))]
    if rows and all(c is not None for _, c in rows):
        rows.sort(key=lambda r: (-(r[1] or 0), r[0].lower()))
    else:
        rows.sort(key=lambda r: r[0].lower())
    return [m for m, _ in rows]


def _fingerprint(api_key: str) -> str:
    return hashlib.sha256((api_key or "").encode()).hexdigest()[:16]


def _explain(exc: Exception) -> str:
    """A reason fit for a UI. Never includes headers or the key."""
    if isinstance(exc, httpx.HTTPStatusError):
        code = exc.response.status_code
        if code in (401, 403):
            return "The provider rejected the API key."
        if code == 404:
            return "This provider doesn't offer a model-list endpoint."
        if code == 429:
            return "The provider is rate-limiting model-list requests."
        return f"The provider answered HTTP {code}."
    if isinstance(exc, httpx.TimeoutException):
        return "Timed out reaching the provider."
    if isinstance(exc, httpx.HTTPError):
        return "Couldn't reach the provider."
    if isinstance(exc, ValueError):
        return "The provider's model list wasn't in a recognised format."
    return "Couldn't load the model list."


class ModelCatalog:
    def __init__(
        self,
        *,
        ttl: float = 600.0,
        timeout: float = 10.0,
        fallback: Optional[dict[str, list[str]]] = None,
        transport: Optional[httpx.AsyncBaseTransport] = None,
        clock=time.time,
    ) -> None:
        """ttl: seconds a successful fetch is served from cache.
        fallback: curated provider -> models, used when nothing live exists.
        transport: injectable for tests."""
        self.ttl = ttl
        self.timeout = timeout
        self.fallback = fallback or {}
        self._transport = transport
        self._clock = clock
        self._cache: dict[tuple[str, str, str], tuple[float, list[str]]] = {}
        self._inflight: dict[tuple[str, str, str], asyncio.Task] = {}
        self._max_entries = 64

    def _fallback_list(self, provider: str, error: Optional[str]) -> ModelList:
        return ModelList(provider, list(self.fallback.get(provider, [])), "fallback", error)

    async def get(
        self,
        provider: str,
        *,
        api_key: Optional[str] = None,
        base_url: Optional[str] = None,
        refresh: bool = False,
    ) -> ModelList:
        name = (provider or "").strip().lower()
        cfg = get_provider(name)
        name = cfg.name  # canonical (unknown names resolve to the default provider)
        url = (base_url or cfg.base_url).rstrip("/")
        key = (api_key or "").strip()

        host = (urlparse(url).hostname or "").lower()
        if urlparse(url).scheme not in ("http", "https"):
            return self._fallback_list(name, "The base URL must start with http:// or https://.")
        if not key and host not in _LOCAL_HOSTS:
            return self._fallback_list(name, "Enter an API key to load this provider's live model list.")

        ckey = (name, url, _fingerprint(key))
        now = self._clock()
        hit = self._cache.get(ckey)
        if hit and not refresh and now - hit[0] < self.ttl:
            return ModelList(name, list(hit[1]), "cached", None, hit[0])

        # One network call per key, however many callers ask at once.
        task = self._inflight.get(ckey)
        if task is None:
            task = asyncio.ensure_future(self._fetch(name, url, key))
            self._inflight[ckey] = task
            task.add_done_callback(lambda _t, k=ckey: self._inflight.pop(k, None))
        try:
            models = await asyncio.shield(task)
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001 - every failure degrades to a usable list
            reason = _explain(exc)
            logger.info("model list for %s unavailable: %s (%s)", name, reason, type(exc).__name__)
            if hit:
                return ModelList(name, list(hit[1]), "stale", reason, hit[0])
            return self._fallback_list(name, reason)

        if not models:
            reason = "The provider returned no chat models."
            if hit:
                return ModelList(name, list(hit[1]), "stale", reason, hit[0])
            return self._fallback_list(name, reason)

        if len(self._cache) >= self._max_entries:
            self._cache.pop(min(self._cache, key=lambda k: self._cache[k][0]))
        self._cache[ckey] = (now, models)
        return ModelList(name, list(models), "live", None, now)

    async def _fetch(self, name: str, base_url: str, api_key: str) -> list[str]:
        if name == "anthropic":
            # Anthropic's native list endpoint: its own auth headers, and a
            # default page size of 20 unless asked for more.
            headers = {"x-api-key": api_key, "anthropic-version": "2023-06-01"}
            params: dict[str, Any] = {"limit": 1000}
        else:
            headers = {"Authorization": f"Bearer {api_key or 'EMPTY'}"}
            params = {}
        async with httpx.AsyncClient(timeout=self.timeout, transport=self._transport, follow_redirects=False) as client:
            resp = await client.get(f"{base_url}/models", headers=headers, params=params)
            resp.raise_for_status()
            return parse_models(name, resp.json())
