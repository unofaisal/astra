# tests/test_projects.py
"""Projects store contract, instruction composition, and the session
summary / search helpers."""
import sqlite3

import pytest

from astra.projects import (
    Project,
    ProjectError,
    ProjectMemoryStore,
    ProjectSQLiteStore,
    compose_instructions,
)
from astra.session_index import escape_like, find_snippet, preview, session_matches, summarize
from astra.storage import MemoryStore, MessageRow, Session, SQLiteStore, ToolCallRow
from astra.storage.base import ConcurrentModificationError


@pytest.fixture(params=["memory", "sqlite"])
def pstore(request, tmp_path):
    if request.param == "memory":
        yield ProjectMemoryStore()
        return
    s = ProjectSQLiteStore(tmp_path / "p.db")
    yield s
    s.close()


def proj(name="Acme", user="u1", **kw):
    return Project(user=user, name=name, version=1, **kw)


# ── project model ──────────────────────────────────────────────────


def test_validation_trims_and_limits():
    p = Project(name="  Launch  ", description=" d ", instructions="  be brief  ")
    p.validate()
    assert (p.name, p.description, p.instructions) == ("Launch", "d", "be brief")
    for bad in (Project(name="   "), Project(name="x" * 81), Project(name="ok", description="d" * 501), Project(name="ok", instructions="i" * 8001)):
        with pytest.raises(ProjectError):
            bad.validate()


def test_compose_instructions():
    p = Project(name="Support", instructions="Answer in Spanish.")
    assert compose_instructions("Be helpful.", p) == "Be helpful.\n\n## Project: Support\nAnswer in Spanish."
    assert compose_instructions(None, p) == "## Project: Support\nAnswer in Spanish."
    assert compose_instructions("Be helpful.", Project(name="X")) == "Be helpful."  # nothing to add
    assert compose_instructions("Be helpful.", None) == "Be helpful."
    assert compose_instructions(None, None) is None


# ── store contract ─────────────────────────────────────────────────


def test_roundtrip_scoping_and_order(pstore):
    a, b = proj("A"), proj("B")
    a.updated_at, b.updated_at = 100.0, 200.0
    other = proj("Other", user="u2")
    for p in (a, b, other):
        pstore.save(p)
    assert pstore.get(a.project_id).name == "A"
    assert [p.name for p in pstore.list_projects("u1")] == ["B", "A"]  # newest first
    assert [p.name for p in pstore.list_projects("u2")] == ["Other"]
    assert pstore.delete(a.project_id) is True and pstore.delete(a.project_id) is False
    assert pstore.get("nope") is None


def test_optimistic_concurrency(pstore):
    p = proj("A")
    pstore.save(p)
    stale, fresh = pstore.get(p.project_id), pstore.get(p.project_id)
    fresh.version += 1
    pstore.save(fresh)
    stale.version += 1
    with pytest.raises(ConcurrentModificationError):
        pstore.save(stale)


def test_memory_store_does_not_alias():
    s = ProjectMemoryStore()
    p = proj("A")
    s.save(p)
    p.name = "mutated"
    assert s.get(p.project_id).name == "A"


# ── session stores: project filter, stats, search ──────────────────


def session(sid, *, user="u1", project=None, title=None, texts=(), last=1.0, tool_args=None):
    s = Session(session_id=sid, user=user, title=title, project_id=project, last_active=last)
    for i, t in enumerate(texts):
        s.messages.append(MessageRow(message_id=f"{sid}-m{i}", role="user" if i % 2 == 0 else "assistant", content=t))
    if tool_args:
        s.messages.append(MessageRow(message_id=f"{sid}-t", role="tool", content=tool_args))
    s.message_count = len(s.messages)
    return s


@pytest.fixture(params=["memory", "sqlite"])
def sstore(request, tmp_path):
    if request.param == "memory":
        yield MemoryStore()
        return
    s = SQLiteStore(tmp_path / "s.db")
    yield s
    s.close()


def test_list_by_project_and_stats(sstore):
    sstore.save(session("a", project="p1", last=10))
    sstore.save(session("b", project="p1", last=30))
    sstore.save(session("c", project="p2", last=20))
    sstore.save(session("d", last=40))
    sstore.save(session("e", user="u2", project="p1", last=50))
    assert [s.session_id for s in sstore.list_sessions(user="u1", project_id="p1")] == ["b", "a"]
    assert [s.session_id for s in sstore.list_sessions(user="u1")] == ["d", "b", "c", "a"]
    assert [s.session_id for s in sstore.list_sessions(user="u1", project_id="p1", limit=1, offset=1)] == ["a"]
    assert sstore.project_stats("u1") == {"p1": (2, 30), "p2": (1, 20)}
    assert sstore.project_stats("u2") == {"p1": (1, 50)}


def test_search_finds_titles_and_readable_text_only(sstore):
    sstore.save(session("a", title="Quarterly budget", texts=["hello"], last=1))
    sstore.save(session("b", texts=["what is the BUDGET for May?", "about 5k"], last=2))
    sstore.save(session("c", texts=["unrelated"], tool_args='{"query": "budget"}', last=3))  # only inside a tool row
    sstore.save(session("d", user="u2", title="budget", last=4))
    found = [s.session_id for s in sstore.search_sessions("u1", "budget", 10)]
    assert found == ["b", "a"]  # case-insensitive, newest first, no tool-row or other-user hits
    assert sstore.search_sessions("u1", "zzz", 10) == []


def test_search_treats_wildcards_literally(sstore):
    sstore.save(session("a", texts=["100% sure"], last=1))
    sstore.save(session("b", texts=["about 1000 things"], last=2))
    sstore.save(session("c", texts=["snake_case name"], last=3))
    sstore.save(session("d", texts=["snakeXcase name"], last=4))
    assert [s.session_id for s in sstore.search_sessions("u1", "100%", 10)] == ["a"]
    assert [s.session_id for s in sstore.search_sessions("u1", "snake_case", 10)] == ["c"]


def test_old_sqlite_databases_are_migrated(tmp_path):
    path = tmp_path / "old.db"
    conn = sqlite3.connect(path)  # the schema before projects existed
    conn.executescript(
        """CREATE TABLE astra_sessions (session_id TEXT PRIMARY KEY, user TEXT NOT NULL, last_active REAL NOT NULL,
           ended_reason TEXT, data TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 0);"""
    )
    conn.commit()
    conn.close()
    store = SQLiteStore(path)
    store.save(session("a", project="p1"))
    assert store.get("a").project_id == "p1"
    assert [s.session_id for s in store.list_sessions(project_id="p1")] == ["a"]
    store.close()


# ── summaries and snippets ─────────────────────────────────────────


def test_summarize_is_light_and_flags_waiting_chats():
    s = session("a", title="T", texts=["hi", "a long answer " * 30], project="p1")
    s.tool_calls.append(ToolCallRow(call_id="c", parent_message="m", tool_name="request_clarification", status="awaiting_clarification"))
    d = summarize(s)
    assert "messages" not in d and "tool_calls" not in d
    assert d["session_id"] == "a" and d["project_id"] == "p1" and d["awaiting_clarification"] is True
    assert len(d["preview"]) <= 160 and d["preview"].endswith("…")
    assert summarize(session("b"))["awaiting_clarification"] is False


def test_find_snippet_trims_around_the_match():
    long = "x" * 200 + " needle " + "y" * 200
    sn = find_snippet(session("a", texts=[long]), "NEEDLE")
    assert "needle" in sn["text"] and sn["text"].startswith("…") and sn["text"].endswith("…") and len(sn["text"]) < 200
    assert sn["role"] == "user"
    assert find_snippet(session("b", title="needle", texts=["nothing"]), "needle") is None  # title-only match
    assert find_snippet(session("c", texts=["x"]), "") is None


def test_matching_helpers():
    assert session_matches(session("a", title="Budget"), "bud") and not session_matches(session("a"), "")
    assert preview(session("a", texts=["one", "two"])) == "two"
    assert escape_like("50%_off\\") == "50\\%\\_off\\\\"
