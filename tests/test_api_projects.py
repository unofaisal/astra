# tests/test_api_projects.py
"""Projects, session summaries/rename/move, and search through the real
FastAPI app (OpenAIProvider.generate monkeypatched; it records every
prompt it is sent so we can check what the model actually saw)."""
import asyncio
import os

import pytest

os.environ.setdefault("ASTRA_API_KEY", "fake")


@pytest.fixture
def api(tmp_path, monkeypatch):
    monkeypatch.setenv("ASTRA_DB_PATH", str(tmp_path / "t.db"))
    import importlib

    import examples.api.main as api_main

    importlib.reload(api_main)
    from fastapi.testclient import TestClient

    from astra.providers.openai_api import OpenAIProvider

    prompts = []  # the system prompt of each model call (None when there was none)

    async def fake_generate(self, messages, tools=None, on_token=None, on_reasoning=None):
        first = messages[0] if messages else {}
        prompts.append(first.get("content") if first.get("role") == "system" else None)
        reply = "ok: " + next((m["content"] for m in reversed(messages) if m.get("role") == "user"), "")
        if on_token:
            r = on_token(reply)
            if asyncio.iscoroutine(r):
                await r
        return {"role": "assistant", "content": reply, "model": self.model}, None

    monkeypatch.setattr(OpenAIProvider, "generate", fake_generate)
    tc = TestClient(api_main.app)
    yield tc, api_main, prompts
    api_main.app.dependency_overrides.clear()


def project(tc, name="Acme", **kw):
    r = tc.post("/projects", json={"name": name, **kw})
    assert r.status_code == 201, r.text
    return r.json()


def chat(tc, message, **kw):
    r = tc.post("/chat", json={"message": message, **kw})
    assert r.status_code == 200, r.text
    return r.json()["session_id"]


# ── projects CRUD ──────────────────────────────────────────────────


def test_project_crud_and_validation(api):
    tc, _, _ = api
    p = project(tc, "  Launch  ", description="d", instructions="Be brief.")
    assert p["name"] == "Launch" and p["session_count"] == 0 and "user" not in p and p["project_id"].startswith("proj_")
    assert [x["project_id"] for x in tc.get("/projects").json()] == [p["project_id"]]
    r = tc.patch(f"/projects/{p['project_id']}", json={"name": "Launch 2", "instructions": ""})
    assert r.status_code == 200 and r.json()["name"] == "Launch 2" and r.json()["instructions"] == "" and r.json()["description"] == "d"
    assert tc.post("/projects", json={"name": "  "}).status_code == 422
    assert tc.post("/projects", json={"name": "x" * 81}).status_code == 422
    assert tc.patch(f"/projects/{p['project_id']}", json={"name": ""}).status_code == 422
    assert tc.get("/projects/proj_nope").status_code == 404
    assert tc.delete(f"/projects/{p['project_id']}").status_code == 200
    assert tc.get("/projects").json() == []


def test_projects_are_owner_scoped(api):
    tc, api_main, _ = api
    p = project(tc)
    api_main.app.dependency_overrides[api_main.current_user] = lambda: "someone-else"
    assert tc.get("/projects").json() == []
    for call in (tc.get, tc.delete):
        assert call(f"/projects/{p['project_id']}").status_code == 404
    assert tc.patch(f"/projects/{p['project_id']}", json={"name": "x"}).status_code == 404
    assert tc.post("/chat", json={"message": "hi", "project_id": p["project_id"]}).status_code == 404


# ── chats inside projects ──────────────────────────────────────────


def test_a_new_chat_can_be_filed_in_a_project(api):
    tc, _, _ = api
    p = project(tc)
    sid = chat(tc, "hello there", project_id=p["project_id"])
    s = tc.get(f"/sessions/{sid}").json()
    assert s["project_id"] == p["project_id"] and len(s["messages"]) >= 2
    detail = tc.get(f"/projects/{p['project_id']}").json()
    assert [x["session_id"] for x in detail["sessions"]] == [sid] and detail["session_count"] == 1
    assert "messages" not in detail["sessions"][0] and detail["sessions"][0]["preview"].startswith("ok:")
    assert [x["session_id"] for x in tc.get("/sessions", params={"project_id": p["project_id"], "view": "summary"}).json()] == [sid]
    assert tc.get("/projects").json()[0]["session_count"] == 1


def test_project_instructions_reach_the_model_and_follow_edits(api):
    tc, _, prompts = api
    p = project(tc, "Support", instructions="Answer in Spanish.")
    sid = chat(tc, "hi", project_id=p["project_id"])
    assert prompts[-1] == "## Project: Support\nAnswer in Spanish."
    chat(tc, "again", session_id=sid)
    assert prompts[-1] == "## Project: Support\nAnswer in Spanish."  # every message in the chat, not just the first
    tc.patch(f"/projects/{p['project_id']}", json={"instructions": "Answer in French."})
    chat(tc, "encore", session_id=sid)
    assert prompts[-1] == "## Project: Support\nAnswer in French."  # edits apply to the next message
    assert chat(tc, "no project here") and prompts[-1] is None  # other chats are untouched


def test_instructions_also_apply_to_streamed_and_regenerated_runs(api):
    tc, _, prompts = api
    p = project(tc, "Support", instructions="Be terse.")
    r = tc.post("/chat/stream", json={"message": "hi", "project_id": p["project_id"]})
    assert r.status_code == 200 and prompts[-1] == "## Project: Support\nBe terse."
    sid = tc.get("/sessions", params={"project_id": p["project_id"], "view": "summary"}).json()[0]["session_id"]
    prompts.clear()
    assert tc.post(f"/sessions/{sid}/regenerate", json={}).status_code == 200
    assert prompts and prompts[-1] == "## Project: Support\nBe terse."


def test_moving_a_chat_changes_what_the_model_is_told(api):
    tc, _, prompts = api
    p = project(tc, "Support", instructions="Be terse.")
    sid = chat(tc, "hi")
    assert prompts[-1] is None
    assert tc.patch(f"/sessions/{sid}", json={"project_id": p["project_id"]}).json()["project_id"] == p["project_id"]
    chat(tc, "again", session_id=sid)
    assert prompts[-1] == "## Project: Support\nBe terse."
    assert tc.patch(f"/sessions/{sid}", json={"project_id": None}).json()["project_id"] is None
    chat(tc, "and again", session_id=sid)
    assert prompts[-1] is None


# ── sessions: summary, create, rename, move ────────────────────────


def test_summary_view_is_light_and_hides_empty_chats(api):
    tc, _, _ = api
    sid = chat(tc, "hello")
    empty = tc.post("/sessions", json={}).json()["session_id"]
    full = tc.get("/sessions").json()  # the default is unchanged: whole transcripts
    assert {s["session_id"] for s in full} == {sid, empty} and "messages" in full[0]
    rows = tc.get("/sessions", params={"view": "summary"}).json()
    assert [r["session_id"] for r in rows] == [sid] and "messages" not in rows[0]
    assert {"title", "preview", "message_count", "last_active", "awaiting_clarification", "input_tokens", "estimated_cost"} <= set(rows[0])
    assert {r["session_id"] for r in tc.get("/sessions", params={"view": "summary", "include_empty": True}).json()} == {sid, empty}


def test_rename_and_move(api):
    tc, _, _ = api
    p = project(tc)
    sid = chat(tc, "hello")
    r = tc.patch(f"/sessions/{sid}", json={"title": "  Launch plan  "})
    assert r.status_code == 200 and r.json()["title"] == "Launch plan"
    assert tc.patch(f"/sessions/{sid}", json={"title": "x" * 200}).json()["title"] == "x" * 72
    assert tc.patch(f"/sessions/{sid}", json={"title": "  "}).json()["title"] is None
    assert tc.patch(f"/sessions/{sid}", json={"title": "Keep"}).json()["project_id"] is None  # absent fields stay as they were
    assert tc.patch(f"/sessions/{sid}", json={"project_id": p["project_id"]}).json()["title"] == "Keep"
    assert tc.patch(f"/sessions/{sid}", json={"project_id": "proj_nope"}).status_code == 404
    assert tc.patch("/sessions/sess_nope", json={"title": "x"}).status_code == 404
    chat(tc, "more", session_id=sid)  # the chat still works after being edited from outside
    assert tc.get(f"/sessions/{sid}").json()["title"] == "Keep"


def test_rename_and_delete_refused_while_a_reply_is_running(api):
    tc, api_main, _ = api
    p = project(tc)
    sid = chat(tc, "hello")

    async def while_busy():
        async with api_main.astra_app.guard.hold(sid):
            return (
                tc.patch(f"/sessions/{sid}", json={"title": "nope"}),
                tc.patch(f"/sessions/{sid}", json={"project_id": p["project_id"]}),
                tc.delete(f"/sessions/{sid}"),
            )

    for r in asyncio.run(while_busy()):
        assert r.status_code == 409 and "replying" in r.json()["detail"]
    s = tc.get(f"/sessions/{sid}").json()
    assert s["project_id"] is None and s["title"] != "nope"


def test_sessions_are_owner_scoped_for_patch(api):
    tc, api_main, _ = api
    sid = chat(tc, "hello")
    api_main.app.dependency_overrides[api_main.current_user] = lambda: "someone-else"
    assert tc.patch(f"/sessions/{sid}", json={"title": "x"}).status_code == 404
    assert tc.get("/sessions", params={"view": "summary"}).json() == []


# ── deleting projects ──────────────────────────────────────────────


def test_deleting_a_project_keeps_its_chats_by_default(api):
    tc, _, _ = api
    p = project(tc)
    a = chat(tc, "one", project_id=p["project_id"])
    b = chat(tc, "two", project_id=p["project_id"])
    r = tc.delete(f"/projects/{p['project_id']}")
    assert r.json()["chats"] == 2 and r.json()["chats_deleted"] is False
    assert tc.get(f"/sessions/{a}").json()["project_id"] is None and tc.get(f"/sessions/{b}").status_code == 200


def test_deleting_a_project_can_delete_its_chats(api):
    tc, _, _ = api
    p = project(tc)
    a = chat(tc, "one", project_id=p["project_id"])
    keep = chat(tc, "elsewhere")
    assert tc.delete(f"/projects/{p['project_id']}", params={"sessions": "delete"}).json()["chats_deleted"] is True
    assert tc.get(f"/sessions/{a}").status_code == 404 and tc.get(f"/sessions/{keep}").status_code == 200


def test_deleting_a_project_with_a_running_chat_changes_nothing(api):
    tc, api_main, _ = api
    p = project(tc)
    a = chat(tc, "one", project_id=p["project_id"])
    b = chat(tc, "two", project_id=p["project_id"])

    async def while_busy():
        async with api_main.astra_app.guard.hold(b):
            return tc.delete(f"/projects/{p['project_id']}")

    r = asyncio.run(while_busy())
    assert r.status_code == 409
    assert tc.get(f"/projects/{p['project_id']}").status_code == 200
    assert tc.get(f"/sessions/{a}").json()["project_id"] == p["project_id"]


# ── search ─────────────────────────────────────────────────────────


def test_search_finds_chats_groups_and_projects(api):
    tc, _, _ = api
    p = project(tc, "Budget planning", description="quarterly numbers")
    sid = chat(tc, "what is the zebra budget for May?")
    chat(tc, "something else entirely")
    tc.post("/agents", json={"name": "alice", "content": "x"})
    tc.post("/groups", json={"participants": ["alice"], "title": "Zebra crossing"})

    r = tc.get("/search", params={"q": "ZEBRA"}).json()
    assert [s["session_id"] for s in r["sessions"]] == [sid]
    assert "zebra" in r["sessions"][0]["snippet"]["text"].lower() and r["sessions"][0]["snippet"]["role"] == "user"
    assert [g["title"] for g in r["groups"]] == ["Zebra crossing"]
    assert [x["name"] for x in tc.get("/search", params={"q": "budget"}).json()["projects"]] == ["Budget planning"]
    assert tc.get("/search", params={"q": "quarterly"}).json()["projects"][0]["project_id"] == p["project_id"]


def test_search_edge_cases(api):
    tc, api_main, _ = api
    chat(tc, "secret zebra")
    assert tc.get("/search", params={"q": "z"}).json() == {"query": "z", "sessions": [], "groups": [], "projects": []}
    assert tc.get("/search").json()["sessions"] == []
    assert tc.get("/search", params={"q": "nomatchatall"}).json()["sessions"] == []
    assert len(tc.get("/search", params={"q": "zebra", "limit": 1}).json()["sessions"]) == 1
    api_main.app.dependency_overrides[api_main.current_user] = lambda: "someone-else"
    assert tc.get("/search", params={"q": "zebra"}).json()["sessions"] == []  # never another user's chats


# ── the stream announces the chat's id first ───────────────────────


def _events(text):
    import json

    out = []
    for block in text.strip().split("\n\n"):
        lines = dict(l.split(": ", 1) for l in block.splitlines())
        out.append((lines["event"], json.loads(lines["data"])))
    return out


def test_stream_announces_the_session_before_anything_else(api):
    tc, _, _ = api
    ev = _events(tc.post("/chat/stream", json={"message": "hello"}).text)
    assert ev[0][0] == "session" and ev[-1][0] == "result"
    assert ev[0][1]["session_id"] == ev[-1][1]["session_id"]
    assert tc.get(f"/sessions/{ev[0][1]['session_id']}").json()["messages"]  # it really is that chat


def test_continuing_a_chat_announces_the_same_id(api):
    tc, _, _ = api
    sid = chat(tc, "hello")
    ev = _events(tc.post("/chat/stream", json={"message": "again", "session_id": sid}).text)
    assert ev[0] == ("session", {"session_id": sid})


def test_a_chat_that_never_ran_is_not_listed(api):
    tc, api_main, _ = api
    r = tc.post("/chat/stream", json={"message": "hi", "project_id": "proj_nope"})
    assert r.status_code == 404  # unknown project: refused before any chat is created
    assert tc.get("/sessions", params={"view": "summary", "include_empty": True}).json() == []


# ── usage + health (the account screens of the UI) ─────────────────


def test_usage_endpoint_reads_stored_transcripts(api):
    import time

    from astra.storage.base import MessageRow, Session

    tc, api_main, _ = api
    now = time.time()
    s = Session(session_id="u1", user=api_main.DEFAULT_USER, title="Costly", last_active=now)
    s.messages = [MessageRow(message_id="m1", role="assistant", timestamp=now, input_tokens=120, output_tokens=30, estimated_cost=0.25, model="m")]
    api_main.astra_app.store.save(s)
    body = tc.get("/usage", params={"days": 7}).json()
    assert body["days"] == 7 and len(body["daily"]) == 7
    assert body["totals"]["input_tokens"] == 120 and body["totals"]["chats"] == 1
    assert body["top_chats"][0]["title"] == "Costly"
    assert tc.get("/usage", params={"days": 9999}).json()["days"] == 365


def test_health_reports_a_version(api):
    tc, _, _ = api
    body = tc.get("/health").json()
    assert body["status"] == "ok" and body["version"]
