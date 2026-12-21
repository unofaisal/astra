# tests/test_model_catalog.py
"""Live model discovery: parsing, caching, and graceful degradation. All
network is faked with httpx.MockTransport."""
import asyncio
import json

import httpx
import pytest

from astra.providers.catalog import ModelCatalog, is_chat_model, parse_models

FALLBACK = {"openai": ["curated-a", "curated-b"], "google": ["curated-g"]}


class Server:
    """A fake provider: records requests, answers from `.respond`."""

    def __init__(self, respond):
        self.respond = respond
        self.requests: list[httpx.Request] = []

    def transport(self):
        def handler(request):
            self.requests.append(request)
            return self.respond(request)

        return httpx.MockTransport(handler)


def catalog(server, **kw):
    return ModelCatalog(fallback=FALLBACK, transport=server.transport(), **kw)


def ok(payload):
    return lambda req: httpx.Response(200, json=payload)


# ── parsing ────────────────────────────────────────────────────────


def test_parse_openai_shape_filters_and_sorts_newest_first():
    payload = {
        "data": [
            {"id": "gpt-4o", "created": 100},
            {"id": "text-embedding-3-small", "created": 300},
            {"id": "gpt-5", "created": 200},
            {"id": "whisper-1", "created": 50},
            {"id": "dall-e-3", "created": 10},
            {"id": "gpt-4o", "created": 100},  # duplicate
        ]
    }
    assert parse_models("openai", payload) == ["gpt-5", "gpt-4o"]


def test_parse_without_created_sorts_alphabetically():
    assert parse_models("groq", {"data": [{"id": "b"}, {"id": "A"}, {"id": "c"}]}) == ["A", "b", "c"]


def test_parse_bare_list_and_string_items_and_junk():
    assert parse_models("together", [{"id": "m2"}, {"id": "m1"}]) == ["m1", "m2"]
    assert parse_models("x", {"data": ["z", "y", 5, None, {"nope": 1}, {"id": ""}]}) == ["y", "z"]
    assert parse_models("x", {"data": "not a list"}) == []
    assert parse_models("x", None) == []


def test_parse_google_strips_models_prefix():
    payload = {"data": [{"id": "models/gemini-2.5-pro"}, {"id": "models/text-embedding-004"}]}
    assert parse_models("google", payload) == ["gemini-2.5-pro"]


def test_non_chat_filter_is_conservative():
    assert not is_chat_model("text-embedding-3-large")
    assert not is_chat_model("gpt-4o-mini-tts")
    assert is_chat_model("gpt-4o-audio-preview")
    assert is_chat_model("llama-guard-3-8b")
    assert is_chat_model("deepseek-reasoner")


# ── fetching ───────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_live_fetch_sends_bearer_to_models_endpoint():
    srv = Server(ok({"data": [{"id": "m1"}]}))
    r = await catalog(srv).get("openai", api_key="sk-secret")
    assert (r.source, r.models, r.error) == ("live", ["m1"], None)
    req = srv.requests[0]
    assert str(req.url) == "https://api.openai.com/v1/models"
    assert req.headers["authorization"] == "Bearer sk-secret"


@pytest.mark.asyncio
async def test_anthropic_uses_native_headers_and_large_page():
    srv = Server(ok({"data": [{"id": "claude-x"}]}))
    r = await catalog(srv).get("anthropic", api_key="sk-ant")
    assert r.models == ["claude-x"]
    req = srv.requests[0]
    assert req.headers["x-api-key"] == "sk-ant" and req.headers["anthropic-version"]
    assert "authorization" not in req.headers
    assert req.url.params["limit"] == "1000"


@pytest.mark.asyncio
async def test_base_url_override_is_used():
    srv = Server(ok({"data": [{"id": "m"}]}))
    await catalog(srv).get("openai", api_key="k", base_url="https://proxy.example/v1/")
    assert str(srv.requests[0].url) == "https://proxy.example/v1/models"


@pytest.mark.asyncio
async def test_no_key_means_no_network_call():
    srv = Server(ok({"data": [{"id": "m"}]}))
    r = await catalog(srv).get("openai", api_key=None)
    assert srv.requests == []
    assert r.source == "fallback" and r.models == ["curated-a", "curated-b"]
    assert "API key" in r.error


@pytest.mark.asyncio
async def test_local_server_needs_no_key():
    srv = Server(ok({"data": [{"id": "local-llama"}]}))
    r = await catalog(srv).get("vllm", api_key=None)
    assert r.source == "live" and r.models == ["local-llama"]


@pytest.mark.asyncio
async def test_bad_base_url_scheme_rejected_without_a_request():
    srv = Server(ok({"data": []}))
    r = await catalog(srv).get("openai", api_key="k", base_url="file:///etc/passwd")
    assert srv.requests == [] and r.source == "fallback" and "http" in r.error


# ── caching ────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_second_call_is_cached_and_refresh_bypasses():
    srv = Server(ok({"data": [{"id": "m1"}]}))
    c = catalog(srv)
    assert (await c.get("openai", api_key="k")).source == "live"
    again = await c.get("openai", api_key="k")
    assert again.source == "cached" and len(srv.requests) == 1
    assert (await c.get("openai", api_key="k", refresh=True)).source == "live"
    assert len(srv.requests) == 2


@pytest.mark.asyncio
async def test_cache_is_per_key_and_never_stores_the_key():
    srv = Server(ok({"data": [{"id": "m1"}]}))
    c = catalog(srv)
    await c.get("openai", api_key="key-one")
    await c.get("openai", api_key="key-two")
    assert len(srv.requests) == 2
    assert "key-one" not in repr(c._cache) and "key-two" not in repr(c._cache)


@pytest.mark.asyncio
async def test_ttl_expiry_refetches():
    now = [1000.0]
    srv = Server(ok({"data": [{"id": "m1"}]}))
    c = catalog(srv, ttl=60, clock=lambda: now[0])
    await c.get("openai", api_key="k")
    now[0] += 61
    assert (await c.get("openai", api_key="k")).source == "live"
    assert len(srv.requests) == 2


@pytest.mark.asyncio
async def test_concurrent_callers_share_one_request():
    gate = asyncio.Event()

    class SlowTransport(httpx.AsyncBaseTransport):
        calls = 0

        async def handle_async_request(self, request):
            SlowTransport.calls += 1
            await gate.wait()
            return httpx.Response(200, json={"data": [{"id": "m1"}]})

    c = ModelCatalog(fallback=FALLBACK, transport=SlowTransport())
    tasks = [asyncio.create_task(c.get("openai", api_key="k")) for _ in range(5)]
    await asyncio.sleep(0.05)
    gate.set()
    results = await asyncio.gather(*tasks)
    assert SlowTransport.calls == 1
    assert all(r.models == ["m1"] for r in results)


# ── degradation ────────────────────────────────────────────────────


@pytest.mark.parametrize(
    "status,needle",
    [(401, "rejected the API key"), (403, "rejected the API key"), (404, "model-list endpoint"), (429, "rate-limiting"), (500, "HTTP 500")],
)
@pytest.mark.asyncio
async def test_http_errors_fall_back_with_a_reason(status, needle):
    srv = Server(lambda req: httpx.Response(status, json={"error": "x"}))
    r = await catalog(srv).get("openai", api_key="sk-secret")
    assert r.source == "fallback" and r.models == ["curated-a", "curated-b"]
    assert needle in r.error
    assert "sk-secret" not in json.dumps(r.to_dict())  # the key never leaks into an error


@pytest.mark.asyncio
async def test_network_failure_and_timeout_messages():
    def boom(req):
        raise httpx.ConnectError("dns")

    r = await catalog(Server(boom)).get("openai", api_key="k")
    assert r.source == "fallback" and "reach" in r.error

    def slow(req):
        raise httpx.ReadTimeout("slow")

    r = await catalog(Server(slow)).get("openai", api_key="k")
    assert "Timed out" in r.error


@pytest.mark.asyncio
async def test_garbage_response_falls_back():
    srv = Server(lambda req: httpx.Response(200, text="<html>not json</html>"))
    r = await catalog(srv).get("openai", api_key="k")
    assert r.source == "fallback" and "format" in r.error


@pytest.mark.asyncio
async def test_empty_chat_list_falls_back():
    srv = Server(ok({"data": [{"id": "text-embedding-3-small"}]}))
    r = await catalog(srv).get("openai", api_key="k")
    assert r.source == "fallback" and "no chat models" in r.error


@pytest.mark.asyncio
async def test_stale_result_beats_fallback_when_the_provider_goes_down():
    state = {"up": True}

    def respond(req):
        if state["up"]:
            return httpx.Response(200, json={"data": [{"id": "fresh"}]})
        return httpx.Response(503)

    now = [0.0]
    c = catalog(Server(respond), ttl=10, clock=lambda: now[0])
    assert (await c.get("openai", api_key="k")).models == ["fresh"]
    state["up"] = False
    now[0] += 11  # cache expired, provider is down
    r = await c.get("openai", api_key="k")
    assert r.source == "stale" and r.models == ["fresh"] and "503" in r.error
    assert r.fetched_at == 0.0


@pytest.mark.asyncio
async def test_unknown_provider_name_resolves_like_the_registry():
    r = await catalog(Server(ok({"data": [{"id": "m"}]}))).get("not-a-provider", api_key="k")
    assert r.provider == "openrouter"  # the registry's documented default
