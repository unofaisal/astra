# tests/test_agent_directory.py
"""AgentSpec validation, both AgentStore implementations (same contract),
and the spec -> GroupParticipant / Astra.build_participants resolution."""
import pytest

from astra import create_astra
from astra.group import (
    AgentDirectoryError,
    AgentMemoryStore,
    AgentSpec,
    AgentSQLiteStore,
    participant_from_spec,
)
from astra.storage.base import ConcurrentModificationError
from astra.tools.core import Tool


@pytest.fixture(params=["memory", "sqlite"])
def store(request, tmp_path):
    if request.param == "memory":
        yield AgentMemoryStore()
        return
    s = AgentSQLiteStore(tmp_path / "agents.db")
    yield s
    s.close()


def spec(name="alice", **kw):
    return AgentSpec(name=name, content=f"You are {name}.", user="u1", **kw)


@pytest.mark.parametrize("bad", ["", "1abc", "has space", "x" * 33, "@bob", "everyone", "ALL", "__user__"])
def test_invalid_names_rejected(bad):
    with pytest.raises(AgentDirectoryError):
        AgentSpec(name=bad, content="x").validate()


def test_other_fields_validated():
    with pytest.raises(AgentDirectoryError):
        AgentSpec(name="a", content="  ").validate()
    with pytest.raises(AgentDirectoryError):
        AgentSpec(name="a", content="x", max_tool_turns=0).validate()
    with pytest.raises(AgentDirectoryError):
        AgentSpec(name="a", content="x", timeout_seconds=-1).validate()
    AgentSpec(name="a_b-1", content="x").validate()


def test_roundtrip_and_case_insensitive_lookup(store):
    store.save(spec("Alice", tools=["t1"], disallowed_tools=["t2"], model="m"))
    got = store.get("u1", "alice")
    assert got.name == "Alice" and got.tools == ["t1"] and got.disallowed_tools == ["t2"] and got.model == "m"
    assert store.get("u2", "alice") is None  # scoped to the user


def test_list_scoped_and_sorted(store):
    store.save(spec("zed"))
    store.save(spec("amy"))
    store.save(AgentSpec(name="bob", content="x", user="u2"))
    assert [s.name for s in store.list_agents("u1")] == ["amy", "zed"]
    assert len(store.list_agents()) == 3


def test_delete(store):
    store.save(spec("alice"))
    assert store.delete("u1", "ALICE") is True
    assert store.delete("u1", "alice") is False
    assert store.get("u1", "alice") is None


def test_optimistic_concurrency(store):
    a = spec("alice")
    a.version = 1
    store.save(a)
    stale = store.get("u1", "alice")
    fresh = store.get("u1", "alice")
    fresh.version += 1
    store.save(fresh)  # version 2 stored
    stale.version += 1  # also based on version 1 -> would write 2 over 2
    with pytest.raises(ConcurrentModificationError):
        store.save(stale)


def test_memory_store_does_not_alias():
    s = AgentMemoryStore()
    a = spec("alice")
    s.save(a)
    a.content = "mutated after save"
    assert s.get("u1", "alice").content == "You are alice."
    s.get("u1", "alice").content = "mutated after get"
    assert s.get("u1", "alice").content == "You are alice."


async def _noop(args, ctx):
    return "ok"


def _register(app, *names):
    for n in names:
        app.registry.register(Tool(name=n, description=n, parameters={"type": "object", "properties": {}}, handler=_noop))


def _app(**kw):
    return create_astra(provider="openai", api_key="sk-test", tools_dir=None, **kw)


def test_participant_from_spec_filters_tools_and_denies_clarification():
    app = _app()
    _register(app, "keep", "drop", "request_clarification")
    s = spec("alice", model="gpt-4o", max_tool_turns=7, description="the researcher")
    p = participant_from_spec(s, config=app.config, pool=app.pool, registry=app.registry)
    assert p.name == "alice" and p.system_prompt == "You are alice."
    assert p.provider.model == "gpt-4o"
    assert p.max_tool_turns == 7 and p.description == "the researcher"
    assert sorted(p.registry.get_tool_names()) == ["drop", "keep"]  # request_clarification denied by default


def test_allow_list_and_deny_list_applied():
    app = _app()
    _register(app, "a", "b", "c")
    p = participant_from_spec(spec("x", tools=["a", "b"], disallowed_tools=["b"]), config=app.config, pool=app.pool, registry=app.registry)
    assert p.registry.get_tool_names() == ["a"]
    p2 = participant_from_spec(spec("y"), config=app.config, pool=app.pool, registry=app.registry)
    assert p2.registry.get_tool_names() == ["a", "b", "c"]


def test_build_participants_reports_every_problem():
    app = _app()
    app.agent_store.save(spec("alice"))
    off = spec("bob")
    off.is_enabled = False
    app.agent_store.save(off)
    ok = app.build_participants(["ALICE"], user="u1")
    assert list(ok) == ["alice"]  # canonical spelling
    with pytest.raises(AgentDirectoryError) as e:
        app.build_participants(["alice", "bob", "ghost"], user="u1")
    msg = str(e.value)
    assert "bob" in msg and "ghost" in msg and "alice" not in msg


def test_agent_store_is_user_scoped_in_build():
    app = _app()
    app.agent_store.save(spec("alice"))
    with pytest.raises(AgentDirectoryError):
        app.build_participants(["alice"], user="someone-else")


def test_spec_satisfies_delegate_contract():
    s = spec("alice")
    # SubAgentSpec / ParticipantSpec attributes
    assert s.content and s.is_agent and s.is_enabled
    assert s.tools is None and s.disallowed_tools == []
