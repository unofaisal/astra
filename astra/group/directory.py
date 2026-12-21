"""Agent directory — the named, reusable agents that group chat (and
delegate_task) draw from.

Why this exists: GroupChat needs a ``dict[name, GroupParticipant]`` built
by the caller, and delegate_task needs a ``name -> SubAgentSpec`` resolver.
Both want the same thing — "a named agent with a system prompt, an
optional model, and a tool allow-list" — so this is the ONE place those
are stored. ``AgentSpec`` satisfies both ``SubAgentSpec`` (delegate) and
``ParticipantSpec`` (group) as-is.

Deliberately the same shape as astra.group.store / astra.storage: a tiny
Protocol (get/save/delete/list), an in-memory default, and a SQLite
implementation (WAL + optimistic ``version`` check + a ``user`` column, so
multi-user later is a filter, not a migration). Anyone who already wrote a
Postgres/Django/Frappe Store adapter can copy it the same way.

Names are the stable identity: they are what ``@mentions`` match and what
``GroupSession.participants`` stores, so they are validated against the
mention grammar and are immutable once created (case-insensitively
unique per user, because mentions are matched case-insensitively).
"""

from __future__ import annotations

import json
import re
import sqlite3
import threading
import time
from dataclasses import asdict, dataclass, field, fields, replace
from pathlib import Path
from typing import Any, Protocol

from ..storage.base import ConcurrentModificationError
from .projection import USER_AUTHOR

# Same grammar as selection._MENTION_RE, but tighter (32 chars) so a name
# always fits in a transcript header and an @mention.
NAME_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_\-]{0,31}$")
# "@everyone"/"@all" expand to every participant; USER_AUTHOR labels the human.
RESERVED_NAMES = frozenset({"everyone", "all", USER_AUTHOR.lower()})

# Tools that cannot work inside a group turn. request_clarification pauses a
# single-agent Session for the user to answer; a group turn has no such
# session to pause, so offering it would only produce confusing errors.
GROUP_DEFAULT_DENY = frozenset({"request_clarification"})


class AgentDirectoryError(ValueError):
    """An agent is missing, disabled, or its definition is invalid."""


@dataclass
class AgentSpec:
    name: str
    content: str = ""  # system prompt
    description: str = ""  # shown to users picking who to @mention, and to moderator selectors
    user: str = "anonymous"
    model: str | None = None  # model id served by the app's configured provider; None -> app default
    reasoning_effort: str | None = None
    tools: list[str] | None = None  # allow-list; None -> every registered tool
    disallowed_tools: list[str] = field(default_factory=list)
    max_tool_turns: int = 4  # bound on the tool-call loop inside ONE speaker's turn
    timeout_seconds: float | None = None
    is_agent: bool = True
    is_enabled: bool = True
    created_at: float = field(default_factory=time.time)
    updated_at: float = field(default_factory=time.time)
    version: int = 0  # optimistic-concurrency token, same discipline as Session/GroupSession

    def validate(self) -> None:
        if not NAME_RE.match(self.name or ""):
            raise AgentDirectoryError(
                "name must start with a letter and use only letters, digits, '_' or '-' (max 32 characters)"
            )
        if self.name.lower() in RESERVED_NAMES:
            raise AgentDirectoryError(f"'{self.name}' is reserved")
        if not (self.content or "").strip():
            raise AgentDirectoryError("the system prompt (content) must not be empty")
        if not 1 <= int(self.max_tool_turns) <= 20:
            raise AgentDirectoryError("max_tool_turns must be between 1 and 20")
        if self.timeout_seconds is not None and self.timeout_seconds <= 0:
            raise AgentDirectoryError("timeout_seconds must be positive")

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "AgentSpec":
        known = {f.name for f in fields(cls)}
        return cls(**{k: v for k, v in data.items() if k in known})


class AgentStore(Protocol):
    def get(self, user: str, name: str) -> AgentSpec | None: ...

    def save(self, spec: AgentSpec) -> None: ...

    def delete(self, user: str, name: str) -> bool: ...

    def list_agents(self, user: str | None = None) -> list[AgentSpec]: ...


def _key(name: str) -> str:
    return name.lower()


class AgentMemoryStore:
    """In-process, single-worker. Default — zero setup. Copies on the way
    in and out so callers can't mutate stored state by accident (unlike
    GroupMemoryStore, specs are small and edited from the outside by REST
    handlers, so aliasing would be a trap rather than a convenience)."""

    def __init__(self) -> None:
        self._data: dict[tuple[str, str], AgentSpec] = {}
        self._lock = threading.Lock()

    def get(self, user: str, name: str) -> AgentSpec | None:
        with self._lock:
            spec = self._data.get((user, _key(name)))
            return replace(spec) if spec else None

    def save(self, spec: AgentSpec) -> None:
        k = (spec.user, _key(spec.name))
        with self._lock:
            current = self._data.get(k)
            if spec.version > 0 and current is not None and current.version != spec.version - 1:
                raise ConcurrentModificationError(
                    f"agent {spec.name} was modified elsewhere (stored version {current.version}, this copy is based on {spec.version - 1})"
                )
            self._data[k] = replace(spec)

    def delete(self, user: str, name: str) -> bool:
        with self._lock:
            return self._data.pop((user, _key(name)), None) is not None

    def list_agents(self, user: str | None = None) -> list[AgentSpec]:
        with self._lock:
            items = [replace(s) for (u, _), s in self._data.items() if user is None or u == user]
        items.sort(key=lambda s: s.name.lower())
        return items


_SCHEMA = """
CREATE TABLE IF NOT EXISTS astra_agents (
    user TEXT NOT NULL,
    name_key TEXT NOT NULL,
    updated_at REAL,
    data TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user, name_key)
);
"""


class AgentSQLiteStore:
    """File-backed, WAL mode + optimistic concurrency — same discipline as
    GroupSQLiteStore / astra.storage.SQLiteStore. May share a database
    file with them (own table)."""

    def __init__(self, path: str | Path = "astra_agents.db", *, wal: bool = True, busy_timeout_ms: int = 5000) -> None:
        self._path = str(path)
        self._lock = threading.Lock()
        self._conn = sqlite3.connect(self._path, check_same_thread=False, timeout=busy_timeout_ms / 1000)
        self._conn.execute(f"PRAGMA busy_timeout={int(busy_timeout_ms)}")
        if wal and self._path != ":memory:" and not self._path.startswith("file::memory:"):
            self._conn.execute("PRAGMA journal_mode=WAL")
            self._conn.execute("PRAGMA synchronous=NORMAL")
        self._conn.executescript(_SCHEMA)
        self._conn.commit()

    def get(self, user: str, name: str) -> AgentSpec | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT data FROM astra_agents WHERE user = ? AND name_key = ?", (user, _key(name))
            ).fetchone()
        return AgentSpec.from_dict(json.loads(row[0])) if row else None

    def save(self, spec: AgentSpec) -> None:
        payload = json.dumps(spec.to_dict(), default=str)
        with self._lock:
            try:
                self._conn.execute("BEGIN IMMEDIATE")
                if spec.version > 0:
                    row = self._conn.execute(
                        "SELECT version FROM astra_agents WHERE user = ? AND name_key = ?", (spec.user, _key(spec.name))
                    ).fetchone()
                    if row is not None and row[0] != spec.version - 1:
                        raise ConcurrentModificationError(
                            f"agent {spec.name} was modified elsewhere (stored version {row[0]}, this copy is based on {spec.version - 1})"
                        )
                self._conn.execute(
                    """
                    INSERT INTO astra_agents (user, name_key, updated_at, data, version)
                    VALUES (?, ?, ?, ?, ?)
                    ON CONFLICT(user, name_key) DO UPDATE SET
                        updated_at=excluded.updated_at, data=excluded.data, version=excluded.version
                    """,
                    (spec.user, _key(spec.name), spec.updated_at, payload, spec.version),
                )
                self._conn.execute("COMMIT")
            except BaseException:
                if self._conn.in_transaction:
                    self._conn.execute("ROLLBACK")
                raise

    def delete(self, user: str, name: str) -> bool:
        with self._lock:
            cur = self._conn.execute("DELETE FROM astra_agents WHERE user = ? AND name_key = ?", (user, _key(name)))
            self._conn.commit()
            return cur.rowcount > 0

    def list_agents(self, user: str | None = None) -> list[AgentSpec]:
        with self._lock:
            if user is not None:
                rows = self._conn.execute("SELECT data FROM astra_agents WHERE user = ? ORDER BY name_key", (user,)).fetchall()
            else:
                rows = self._conn.execute("SELECT data FROM astra_agents ORDER BY name_key").fetchall()
        return [AgentSpec.from_dict(json.loads(r[0])) for r in rows]

    def close(self) -> None:
        with self._lock:
            self._conn.close()


def participant_from_spec(spec: AgentSpec, *, config: Any, pool: Any, registry: Any) -> Any:
    """Turn a stored AgentSpec into a ready-to-run GroupParticipant.

    Provider: built exactly like every other agent (OpenAIProvider over the
    app's shared ProviderPool, so group turns share HTTP clients and
    concurrency gates). The provider itself always comes from ``config``;
    a spec can only pick a different *model* of it.
    Tools: a filtered view of the app's registry (same call delegate_task
    uses), never a copy, so MCP/skill tools registered later still apply.
    """
    from ..providers.openai_api import OpenAIProvider
    from .chat import GroupParticipant

    provider = OpenAIProvider(
        config,
        model_override=spec.model,
        reasoning_effort_override=spec.reasoning_effort,
        pool=pool,
    )
    deny = set(spec.disallowed_tools or ()) | GROUP_DEFAULT_DENY
    reg = registry.view(allow=spec.tools, deny=deny)
    return GroupParticipant(
        name=spec.name,
        system_prompt=spec.content,
        provider=provider,
        registry=reg,
        description=spec.description,
        max_tool_turns=spec.max_tool_turns,
        timeout_seconds=spec.timeout_seconds,
    )
