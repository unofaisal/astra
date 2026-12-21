# tests/test_api_groups.py
"""Agent-directory + group-chat endpoints of examples/api/main.py, through
the real FastAPI app with OpenAIProvider.generate monkeypatched."""
import json
import os

import pytest

os.environ.setdefault("ASTRA_API_KEY", "fake")


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("ASTRA_DB_PATH", str(tmp_path / "t.db"))
    import importlib

    import examples.api.main as api_main

    importlib.reload(api_main)
    from fastapi.testclient import TestClient

    from astra.providers.openai_api import OpenAIProvider

    async def fake_generate(self, messages, tools=None, on_token=None, on_reasoning=None):
        system = messages[0]["content"] if messages and messages[0].get("role") == "system" else ""
        return {"role": "assistant", "content": f"[{system}] ok", "model": self.model}, None

    monkeypatch.setattr(OpenAIProvider, "generate", fake_generate)
    tc = TestClient(api_main.app)
    yield tc, api_main
    api_main.app.dependency_overrides.clear()


def mk(tc, name, **kw):
    body = {"name": name, "content": f"I am {name}", "description": f"{name} desc", **kw}
    r = tc.post("/agents", json=body)
    assert r.status_code == 201, r.text
    return r.json()


def sse(text):
    events = []
    for block in text.strip().split("\n\n"):
        lines = dict(l.split(": ", 1) for l in block.splitlines())
        events.append((lines["event"], json.loads(lines["data"])))
    return events


# ── agents ─────────────────────────────────────────────────────────


def test_agent_crud(client):
    tc, _ = client
    a = mk(tc, "researcher", model="gpt-4o")
    assert a["name"] == "researcher" and "user" not in a and a["version"] == 1
    assert [x["name"] for x in tc.get("/agents").json()] == ["researcher"]
    r = tc.put("/agents/RESEARCHER", json={"content": "new prompt", "description": "d2", "is_enabled": False})
    assert r.status_code == 200
    body = r.json()
    assert body["name"] == "researcher" and body["content"] == "new prompt" and body["is_enabled"] is False
    assert body["version"] == 2 and body["created_at"] == a["created_at"]
    assert tc.get("/agents/researcher").json()["description"] == "d2"
    assert tc.delete("/agents/researcher").status_code == 200
    assert tc.get("/agents/researcher").status_code == 404
    assert tc.put("/agents/ghost", json={"content": "x"}).status_code == 404


def test_agent_validation(client):
    tc, _ = client
    mk(tc, "alice")
    assert tc.post("/agents", json={"name": "ALICE", "content": "x"}).status_code == 409  # case-insensitive dup
    assert tc.post("/agents", json={"name": "bad name", "content": "x"}).status_code == 422
    assert tc.post("/agents", json={"name": "everyone", "content": "x"}).status_code == 422
    assert tc.post("/agents", json={"name": "bob", "content": "  "}).status_code == 422
    r = tc.post("/agents", json={"name": "bob", "content": "x", "tools": ["no_such_tool"]})
    assert r.status_code == 422 and "no_such_tool" in r.json()["detail"]


def test_tools_listing_feeds_allow_list(client):
    tc, _ = client
    names = tc.get("/tools").json()
    assert isinstance(names, list) and names
    r = tc.post("/agents", json={"name": "t", "content": "x", "tools": [names[0]]})
    assert r.status_code == 201


def test_delegate_resolver_reads_the_directory(client):
    tc, api_main = client
    mk(tc, "helper")
    spec = api_main._resolve_agent("helper")
    assert spec is not None and spec.content == "I am helper" and spec.is_enabled


# ── groups ─────────────────────────────────────────────────────────


def test_create_group_canonicalises_and_validates(client):
    tc, _ = client
    mk(tc, "Alice")
    mk(tc, "bob")
    r = tc.post("/groups", json={"participants": ["alice", "BOB"]})
    assert r.status_code == 201
    g = r.json()
    assert g["participants"] == ["Alice", "bob"] and g["messages"] == [] and g["title"] is None
    assert tc.post("/groups", json={"participants": []}).status_code == 422
    r = tc.post("/groups", json={"participants": ["alice", "ghost"]})
    assert r.status_code == 422 and "ghost" in r.json()["detail"]
    # persisted: visible in the list before any message is sent
    assert [x["group_id"] for x in tc.get("/groups").json()] == [g["group_id"]]


def test_send_routes_by_mention_and_persists(client):
    tc, _ = client
    mk(tc, "alice")
    mk(tc, "bob")
    gid = tc.post("/groups", json={"participants": ["alice", "bob"]}).json()["group_id"]

    r = tc.post(f"/groups/{gid}/send", json={"message": "@bob what do you think?"})
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "done" and body["speakers"] == ["bob"]
    msgs = body["group"]["messages"]
    assert [m["author"] for m in msgs] == ["__user__", "bob"]
    assert "I am bob" in msgs[1]["content"]
    assert body["group"]["title"] == "@bob what do you think?"  # auto-titled from the first message

    # no mention -> default responder (first participant)
    r = tc.post(f"/groups/{gid}/send", json={"message": "hello"})
    assert r.json()["speakers"] == ["alice"]

    # @everyone -> everyone, in participant order
    r = tc.post(f"/groups/{gid}/send", json={"message": "@everyone status?"})
    assert r.json()["speakers"] == ["alice", "bob"]

    # the stored transcript is the source of truth
    stored = tc.get(f"/groups/{gid}").json()
    assert stored["message_count"] == 7 and stored["round"] == 4


def test_stream_event_order_and_payload(client):
    tc, _ = client
    mk(tc, "alice")
    mk(tc, "bob")
    gid = tc.post("/groups", json={"participants": ["alice", "bob"]}).json()["group_id"]
    r = tc.post(f"/groups/{gid}/stream", json={"message": "@everyone go"})
    assert r.status_code == 200
    ev = sse(r.text)
    assert [e for e, _ in ev] == ["turn_start", "turn_end", "turn_start", "turn_end", "result"]
    assert ev[0][1] == {"speaker": "alice"}
    end = ev[1][1]
    assert end["speaker"] == "alice" and end["message"]["author"] == "alice"
    assert end["message"]["message_id"] and "I am alice" in end["message"]["content"]
    assert ev[3][1]["message"]["author"] == "bob"
    assert ev[-1][1]["status"] == "done" and ev[-1][1]["speakers"] == ["alice", "bob"]
    # what streamed is what was stored
    stored = tc.get(f"/groups/{gid}").json()["messages"]
    assert [m["message_id"] for m in stored[1:]] == [ev[1][1]["message"]["message_id"], ev[3][1]["message"]["message_id"]]


def test_empty_message_and_unknown_group(client):
    tc, _ = client
    mk(tc, "alice")
    gid = tc.post("/groups", json={"participants": ["alice"]}).json()["group_id"]
    assert tc.post(f"/groups/{gid}/send", json={"message": "   "}).status_code == 422
    assert tc.post(f"/groups/{gid}/stream", json={"message": ""}).status_code == 422
    assert tc.post("/groups/nope/send", json={"message": "hi"}).status_code == 404
    assert tc.get("/groups/nope").status_code == 404


def test_group_is_owner_scoped(client):
    tc, api_main = client
    mk(tc, "alice")
    gid = tc.post("/groups", json={"participants": ["alice"]}).json()["group_id"]
    api_main.app.dependency_overrides[api_main.current_user] = lambda: "someone-else"
    assert tc.get(f"/groups/{gid}").status_code == 404
    assert tc.post(f"/groups/{gid}/send", json={"message": "hi"}).status_code == 404
    assert tc.delete(f"/groups/{gid}").status_code == 404
    assert tc.get("/groups").json() == []
    assert tc.get("/agents").json() == []


def test_patch_group_title_and_members(client):
    tc, _ = client
    mk(tc, "alice")
    mk(tc, "bob")
    gid = tc.post("/groups", json={"participants": ["alice"]}).json()["group_id"]
    r = tc.patch(f"/groups/{gid}", json={"title": "  Planning  ", "participants": ["bob", "alice"]})
    assert r.status_code == 200
    assert r.json()["title"] == "Planning" and r.json()["participants"] == ["bob", "alice"]
    assert tc.patch(f"/groups/{gid}", json={"participants": ["ghost"]}).status_code == 422
    # default responder follows the new order
    assert tc.post(f"/groups/{gid}/send", json={"message": "hi"}).json()["speakers"] == ["bob"]


def test_delete_agent_in_use_is_blocked_unless_forced(client):
    tc, _ = client
    mk(tc, "alice")
    mk(tc, "bob")
    gid = tc.post("/groups", json={"participants": ["alice", "bob"], "title": "Team"}).json()["group_id"]
    r = tc.delete("/agents/bob")
    assert r.status_code == 409 and "Team" in r.json()["detail"]
    assert tc.get("/agents/bob").status_code == 200  # untouched
    assert tc.delete("/agents/bob?force=true").status_code == 200
    # the group can no longer send, and says exactly why
    r = tc.post(f"/groups/{gid}/send", json={"message": "hi"})
    assert r.status_code == 409 and "bob" in r.json()["detail"]
    # ...but its history is still readable
    assert tc.get(f"/groups/{gid}").status_code == 200


def test_disabled_agent_blocks_send_until_reenabled(client):
    tc, _ = client
    mk(tc, "alice")
    gid = tc.post("/groups", json={"participants": ["alice"]}).json()["group_id"]
    tc.put("/agents/alice", json={"content": "x", "is_enabled": False})
    r = tc.post(f"/groups/{gid}/send", json={"message": "hi"})
    assert r.status_code == 409 and "disabled" in r.json()["detail"]
    tc.put("/agents/alice", json={"content": "x", "is_enabled": True})
    assert tc.post(f"/groups/{gid}/send", json={"message": "hi"}).status_code == 200


def test_agent_edits_apply_to_next_message(client):
    tc, _ = client
    mk(tc, "alice")
    gid = tc.post("/groups", json={"participants": ["alice"]}).json()["group_id"]
    assert "I am alice" in tc.post(f"/groups/{gid}/send", json={"message": "1"}).json()["group"]["messages"][-1]["content"]
    tc.put("/agents/alice", json={"content": "I am the NEW alice"})
    last = tc.post(f"/groups/{gid}/send", json={"message": "2"}).json()["group"]["messages"][-1]["content"]
    assert "NEW alice" in last


def test_concurrent_send_to_same_group_is_rejected(client):
    tc, api_main = client
    mk(tc, "alice")
    gid = tc.post("/groups", json={"participants": ["alice"]}).json()["group_id"]
    import asyncio

    async def hold():
        async with api_main.astra_app.guard.hold(gid):
            return tc.post(f"/groups/{gid}/send", json={"message": "hi"})

    r = asyncio.run(hold())
    assert r.status_code == 409


def test_delete_group(client):
    tc, _ = client
    mk(tc, "alice")
    gid = tc.post("/groups", json={"participants": ["alice"]}).json()["group_id"]
    assert tc.delete(f"/groups/{gid}").status_code == 200
    assert tc.get(f"/groups/{gid}").status_code == 404
    assert tc.get("/groups").json() == []


def test_provider_failure_becomes_a_visible_message_not_a_crash(client, monkeypatch):
    tc, _ = client
    from astra.providers.openai_api import OpenAIProvider

    async def boom(self, messages, tools=None, on_token=None, on_reasoning=None):
        raise RuntimeError("provider down")

    monkeypatch.setattr(OpenAIProvider, "generate", boom)
    mk(tc, "alice")
    gid = tc.post("/groups", json={"participants": ["alice"]}).json()["group_id"]
    body = tc.post(f"/groups/{gid}/send", json={"message": "hi"}).json()
    assert body["status"] == "done"
    assert body["group"]["messages"][-1]["content"].startswith("(error:")


def test_cancelled_run_releases_the_group_and_keeps_history(client, monkeypatch):
    """What the UI's Stop button does: the request is aborted, the server
    cancels the run. The group must not stay locked, the user's message
    must survive, and the next message must work."""
    import asyncio

    tc, api_main = client
    mk(tc, "alice")
    gid = tc.post("/groups", json={"participants": ["alice"]}).json()["group_id"]

    from astra.providers.openai_api import OpenAIProvider

    async def slow(self, messages, tools=None, on_token=None, on_reasoning=None):
        await asyncio.sleep(30)
        return {"role": "assistant", "content": "never"}, None

    async def scenario():
        monkeypatch.setattr(OpenAIProvider, "generate", slow)
        gc = api_main._load_group_chat(gid, api_main.DEFAULT_USER)
        task = asyncio.create_task(gc.send("hello", user=api_main.DEFAULT_USER))
        await asyncio.sleep(0.2)
        assert api_main.astra_app.guard.is_locked(gid)
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass
        assert not api_main.astra_app.guard.is_locked(gid)

    asyncio.run(scenario())

    stored = tc.get(f"/groups/{gid}").json()
    assert [m["author"] for m in stored["messages"]] == ["__user__"]  # no half-written reply

    async def fast(self, messages, tools=None, on_token=None, on_reasoning=None):
        return {"role": "assistant", "content": "back"}, None

    monkeypatch.setattr(OpenAIProvider, "generate", fast)
    r = tc.post(f"/groups/{gid}/send", json={"message": "again"})
    assert r.status_code == 200 and r.json()["speakers"] == ["alice"]


def test_rename_trims_caps_and_clears(client):
    tc, _ = client
    mk(tc, "alice")
    gid = tc.post("/groups", json={"participants": ["alice"], "title": "First"}).json()["group_id"]
    assert tc.patch(f"/groups/{gid}", json={"title": "  Launch plan  "}).json()["title"] == "Launch plan"
    assert tc.patch(f"/groups/{gid}", json={"title": "x" * 200}).json()["title"] == "x" * 80
    assert tc.patch(f"/groups/{gid}", json={"title": "   "}).json()["title"] is None
    # participants untouched by a title-only patch; list reflects the rename
    tc.patch(f"/groups/{gid}", json={"title": "Final"})
    assert tc.get(f"/groups/{gid}").json()["participants"] == ["alice"]
    assert [g["title"] for g in tc.get("/groups").json()] == ["Final"]


def test_rename_and_delete_are_refused_while_a_reply_is_running(client):
    """A running turn holds its own copy of the group; writing from here
    would make its save fail and lose the reply."""
    import asyncio

    tc, api_main = client
    mk(tc, "alice")
    gid = tc.post("/groups", json={"participants": ["alice"]}).json()["group_id"]

    async def while_busy():
        async with api_main.astra_app.guard.hold(gid):
            return (
                tc.patch(f"/groups/{gid}", json={"title": "nope"}),
                tc.patch(f"/groups/{gid}", json={"participants": ["alice"]}),
                tc.delete(f"/groups/{gid}"),
            )

    for r in asyncio.run(while_busy()):
        assert r.status_code == 409 and "replying" in r.json()["detail"]
    assert tc.get(f"/groups/{gid}").json()["title"] is None  # nothing changed
    # once idle, rename works and the group keeps working afterwards
    assert tc.patch(f"/groups/{gid}", json={"title": "ok"}).status_code == 200
    assert tc.post(f"/groups/{gid}/send", json={"message": "hi"}).status_code == 200
    assert tc.get(f"/groups/{gid}").json()["title"] == "ok"


# ── live model discovery endpoint ──────────────────────────────────


def _fake_catalog(api_main, monkeypatch, respond):
    import httpx

    from astra.providers.catalog import ModelCatalog

    seen = []

    def handler(request):
        seen.append(request)
        return respond(request)

    monkeypatch.setattr(
        api_main,
        "_model_catalog",
        ModelCatalog(fallback={"openai": ["curated-1"], "groq": ["curated-g"]}, transport=httpx.MockTransport(handler)),
    )
    return seen


def test_providers_lists_every_registry_provider(client):
    tc, _ = client
    body = tc.get("/providers").json()
    from astra.providers.registry import get_provider_choices

    assert set(body) == set(get_provider_choices())
    assert body["openai"]  # curated where we have one...
    assert body["nebius"] == []  # ...empty where we don't


def test_models_for_the_saved_provider_use_the_saved_key(client, monkeypatch):
    import httpx

    tc, api_main = client
    seen = _fake_catalog(api_main, monkeypatch, lambda r: httpx.Response(200, json={"data": [{"id": "gpt-live"}]}))
    saved = api_main.astra_app.config.credentials
    r = tc.post("/providers/models", json={"provider": saved.provider})
    assert r.status_code == 200
    body = r.json()
    assert body["source"] == "live" and body["models"] == ["gpt-live"]
    assert seen[0].headers["authorization"] == f"Bearer {saved.api_key}"
    assert saved.api_key not in r.text


def test_a_saved_key_is_never_sent_to_a_different_provider(client, monkeypatch):
    import httpx

    tc, api_main = client
    seen = _fake_catalog(api_main, monkeypatch, lambda r: httpx.Response(200, json={"data": [{"id": "x"}]}))
    other = "groq" if api_main.astra_app.config.credentials.provider != "groq" else "openai"
    r = tc.post("/providers/models", json={"provider": other})
    assert seen == []  # no key for that provider -> no request at all
    body = r.json()
    assert body["source"] == "fallback" and "API key" in body["error"]


def test_typed_credentials_preview_a_new_provider(client, monkeypatch):
    import httpx

    tc, api_main = client
    seen = _fake_catalog(api_main, monkeypatch, lambda r: httpx.Response(200, json={"data": [{"id": "llama-new"}]}))
    r = tc.post("/providers/models", json={"provider": "groq", "api_key": "gsk-typed"})
    assert r.json()["models"] == ["llama-new"]
    assert str(seen[0].url) == "https://api.groq.com/openai/v1/models"
    assert seen[0].headers["authorization"] == "Bearer gsk-typed"
    assert "gsk-typed" not in r.text
    # refresh bypasses the cache; without it the second call is served from cache
    assert tc.post("/providers/models", json={"provider": "groq", "api_key": "gsk-typed"}).json()["source"] == "cached"
    assert tc.post("/providers/models", json={"provider": "groq", "api_key": "gsk-typed", "refresh": True}).json()["source"] == "live"


def test_provider_errors_degrade_to_a_usable_list(client, monkeypatch):
    import httpx

    tc, api_main = client
    _fake_catalog(api_main, monkeypatch, lambda r: httpx.Response(401, json={"error": "bad key"}))
    body = tc.post("/providers/models", json={"provider": "groq", "api_key": "wrong"}).json()
    assert body["source"] == "fallback" and body["models"] == ["curated-g"]
    assert "rejected the API key" in body["error"] and "wrong" not in str(body)


def test_unknown_provider_is_404(client):
    tc, _ = client
    assert tc.post("/providers/models", json={"provider": "nope"}).status_code == 404
