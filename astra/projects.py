"""Projects — named folders for chats, with optional shared instructions.

A project groups sessions (``Session.project_id``) and can carry
*instructions*: text added to the system prompt of every chat filed under it,
so "always answer as our support team, in Spanish" is written once.

Same shape as astra.group.directory and the other stores: a tiny Protocol, an
in-memory default and a SQLite implementation (WAL + optimistic ``version`` +
a ``user`` column). Sessions reference a project by id only — deleting a
project never deletes chats (the REST layer unfiles them unless asked).
"""

from __future__ import annotations

import json
import sqlite3
import threading
import time
from dataclasses import asdict, dataclass, field, fields, replace
from pathlib import Path
from typing import Any, Protocol

from .storage.base import ConcurrentModificationError, gen_id

MAX_NAME = 80
MAX_DESCRIPTION = 500
MAX_INSTRUCTIONS = 8000


class ProjectError(ValueError):
    """A project definition is invalid."""


@dataclass
class Project:
    project_id: str = field(default_factory=lambda: gen_id("proj_"))
    user: str = "anonymous"
    name: str = ""
    description: str = ""
    instructions: str = ""
    created_at: float = field(default_factory=time.time)
    updated_at: float = field(default_factory=time.time)
    version: int = 0

    def validate(self) -> None:
        self.name = (self.name or "").strip()
        if not self.name:
            raise ProjectError("A project needs a name.")
        if len(self.name) > MAX_NAME:
            raise ProjectError(f"The name is limited to {MAX_NAME} characters.")
        self.description = (self.description or "").strip()
        if len(self.description) > MAX_DESCRIPTION:
            raise ProjectError(f"The description is limited to {MAX_DESCRIPTION} characters.")
        self.instructions = (self.instructions or "").strip()
        if len(self.instructions) > MAX_INSTRUCTIONS:
            raise ProjectError(f"The instructions are limited to {MAX_INSTRUCTIONS} characters.")

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "Project":
        known = {f.name for f in fields(cls)}
        return cls(**{k: v for k, v in data.items() if k in known})


def compose_instructions(base: str | None, project: Project | None) -> str | None:
    """The system prompt for a chat inside ``project``: the app's own prompt
    (if any) followed by the project's instructions. Returns ``base``
    unchanged when there is nothing to add."""
    if project is None or not project.instructions:
        return base
    block = f"## Project: {project.name}\n{project.instructions}"
    return f"{base}\n\n{block}" if base else block


class ProjectStore(Protocol):
    def get(self, project_id: str) -> Project | None: ...

    def save(self, project: Project) -> None: ...

    def delete(self, project_id: str) -> bool: ...

    def list_projects(self, user: str | None = None) -> list[Project]: ...


class ProjectMemoryStore:
    """In-process default. Copies in and out so callers can't mutate stored state."""

    def __init__(self) -> None:
        self._data: dict[str, Project] = {}
        self._lock = threading.Lock()

    def get(self, project_id: str) -> Project | None:
        with self._lock:
            p = self._data.get(project_id)
            return replace(p) if p else None

    def save(self, project: Project) -> None:
        with self._lock:
            cur = self._data.get(project.project_id)
            if project.version > 0 and cur is not None and cur.version != project.version - 1:
                raise ConcurrentModificationError(f"project {project.project_id} was modified elsewhere")
            self._data[project.project_id] = replace(project)

    def delete(self, project_id: str) -> bool:
        with self._lock:
            return self._data.pop(project_id, None) is not None

    def list_projects(self, user: str | None = None) -> list[Project]:
        with self._lock:
            items = [replace(p) for p in self._data.values() if user is None or p.user == user]
        return sorted(items, key=lambda p: p.updated_at, reverse=True)


_SCHEMA = """
CREATE TABLE IF NOT EXISTS astra_projects (
    project_id TEXT PRIMARY KEY,
    user TEXT NOT NULL,
    updated_at REAL,
    data TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_astra_projects_user ON astra_projects(user);
"""


class ProjectSQLiteStore:
    """File-backed, WAL + optimistic concurrency. May share a database file
    with the session store (own table)."""

    def __init__(self, path: str | Path = "astra_projects.db", *, wal: bool = True, busy_timeout_ms: int = 5000) -> None:
        self._path = str(path)
        self._lock = threading.Lock()
        self._conn = sqlite3.connect(self._path, check_same_thread=False, timeout=busy_timeout_ms / 1000)
        self._conn.execute(f"PRAGMA busy_timeout={int(busy_timeout_ms)}")
        if wal and self._path != ":memory:" and not self._path.startswith("file::memory:"):
            self._conn.execute("PRAGMA journal_mode=WAL")
            self._conn.execute("PRAGMA synchronous=NORMAL")
        self._conn.executescript(_SCHEMA)
        self._conn.commit()

    def get(self, project_id: str) -> Project | None:
        with self._lock:
            row = self._conn.execute("SELECT data FROM astra_projects WHERE project_id = ?", (project_id,)).fetchone()
        return Project.from_dict(json.loads(row[0])) if row else None

    def save(self, project: Project) -> None:
        payload = json.dumps(project.to_dict(), default=str)
        with self._lock:
            try:
                self._conn.execute("BEGIN IMMEDIATE")
                if project.version > 0:
                    row = self._conn.execute(
                        "SELECT version FROM astra_projects WHERE project_id = ?", (project.project_id,)
                    ).fetchone()
                    if row is not None and row[0] != project.version - 1:
                        raise ConcurrentModificationError(f"project {project.project_id} was modified elsewhere")
                self._conn.execute(
                    """
                    INSERT INTO astra_projects (project_id, user, updated_at, data, version) VALUES (?, ?, ?, ?, ?)
                    ON CONFLICT(project_id) DO UPDATE SET
                        user=excluded.user, updated_at=excluded.updated_at, data=excluded.data, version=excluded.version
                    """,
                    (project.project_id, project.user, project.updated_at, payload, project.version),
                )
                self._conn.execute("COMMIT")
            except BaseException:
                if self._conn.in_transaction:
                    self._conn.execute("ROLLBACK")
                raise

    def delete(self, project_id: str) -> bool:
        with self._lock:
            cur = self._conn.execute("DELETE FROM astra_projects WHERE project_id = ?", (project_id,))
            self._conn.commit()
            return cur.rowcount > 0

    def list_projects(self, user: str | None = None) -> list[Project]:
        sql, params = "SELECT data FROM astra_projects", []
        if user is not None:
            sql += " WHERE user = ?"
            params.append(user)
        sql += " ORDER BY updated_at DESC"
        with self._lock:
            rows = self._conn.execute(sql, params).fetchall()
        return [Project.from_dict(json.loads(r[0])) for r in rows]

    def close(self) -> None:
        with self._lock:
            self._conn.close()
