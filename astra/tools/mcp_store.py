"""Persistence for MCP servers added at runtime (from the UI/REST layer).

Same shape as astra.group.directory / astra.storage: a tiny Protocol, an
in-memory default and a SQLite implementation (WAL + optimistic `version`).
Not user-scoped on purpose: MCP tools are registered into the ONE shared
ToolRegistry, so a server is an app-wide thing, not a per-user one.

Only remote (streamable-HTTP) servers can be stored. Letting a web UI define
local commands to spawn would be remote code execution by design, so stdio
servers stay a server-side config-file concern (AstraSettings.mcp_servers).

SECURITY: header values (typically a bearer token) and OAuth tokens are
stored in plain text in the database file — the server has to be able to
present them. Treat the
file like any credentials file, and note the REST layer never returns the
values, only the header *names*.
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
from urllib.parse import urlsplit

from ..storage.base import ConcurrentModificationError

NAME_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_-]{0,31}$")
_HEADER_NAME_RE = re.compile(r"^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$")
# The SDK sets these itself; letting a caller override them breaks the protocol.
_FORBIDDEN_HEADERS = {"host", "content-length", "content-type", "accept", "mcp-session-id", "transfer-encoding", "connection"}
MAX_HEADERS = 20


class McpConfigError(ValueError):
    """The server definition is invalid (bad name, URL or headers)."""


def validate_url(url: str) -> str:
    """Syntax-level URL check. Where the host actually points is checked at
    connect time (McpManager), because that needs DNS."""
    url = (url or "").strip()
    parts = urlsplit(url)
    if parts.scheme not in ("http", "https"):
        raise McpConfigError("The URL must start with http:// or https://.")
    if not parts.hostname:
        raise McpConfigError("The URL has no host.")
    if parts.username or parts.password:
        raise McpConfigError("Don't put credentials in the URL; use an authorization header instead.")
    return url


def validate_headers(headers: dict[str, str]) -> dict[str, str]:
    if len(headers) > MAX_HEADERS:
        raise McpConfigError(f"At most {MAX_HEADERS} headers.")
    out: dict[str, str] = {}
    for k, v in headers.items():
        if not _HEADER_NAME_RE.match(k or ""):
            raise McpConfigError(f"'{k}' is not a valid header name.")
        if k.lower() in _FORBIDDEN_HEADERS:
            raise McpConfigError(f"The '{k}' header is managed automatically and can't be set.")
        if not isinstance(v, str) or not v or len(v) > 4096 or any(c in v for c in "\r\n\0"):
            raise McpConfigError(f"The value of header '{k}' is empty, too long, or has line breaks.")
        out[k] = v
    return out


@dataclass
class McpServerRecord:
    name: str
    url: str
    headers: dict[str, str] = field(default_factory=dict)
    enabled: bool = True
    deny: list[str] = field(default_factory=list)  # remote tool names hidden from the model
    # Signed in with OAuth (the "log in in a new tab" flow). `oauth_data`
    # holds the client registration and the access/refresh tokens the SDK
    # produced; like headers, it is secret and never returned by the API.
    oauth: bool = False
    oauth_data: dict[str, Any] = field(default_factory=dict)
    created_at: float = field(default_factory=time.time)
    updated_at: float = field(default_factory=time.time)
    version: int = 0

    def validate(self) -> None:
        if not NAME_RE.match(self.name or ""):
            raise McpConfigError(
                "The name must start with a letter and use only letters, digits, '_' or '-' (max 32). It prefixes the server's tool names."
            )
        self.url = validate_url(self.url)
        self.headers = validate_headers(self.headers)
        if self.oauth and self.headers:
            raise McpConfigError("Use either sign-in or custom headers, not both.")

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "McpServerRecord":
        known = {f.name for f in fields(cls)}
        return cls(**{k: v for k, v in data.items() if k in known})


class McpServerStore(Protocol):
    def get(self, name: str) -> McpServerRecord | None: ...

    def save(self, rec: McpServerRecord) -> None: ...

    def delete(self, name: str) -> bool: ...

    def list_servers(self) -> list[McpServerRecord]: ...


class McpMemoryStore:
    """In-process default. Copies in and out (records hold secrets; don't
    hand out references to stored state)."""

    def __init__(self) -> None:
        self._data: dict[str, McpServerRecord] = {}
        self._lock = threading.Lock()

    def get(self, name: str) -> McpServerRecord | None:
        with self._lock:
            r = self._data.get(name.lower())
            return replace(r, headers=dict(r.headers), deny=list(r.deny), oauth_data=dict(r.oauth_data)) if r else None

    def save(self, rec: McpServerRecord) -> None:
        with self._lock:
            cur = self._data.get(rec.name.lower())
            if rec.version > 0 and cur is not None and cur.version != rec.version - 1:
                raise ConcurrentModificationError(f"MCP server {rec.name} was modified elsewhere")
            self._data[rec.name.lower()] = replace(rec, headers=dict(rec.headers), deny=list(rec.deny), oauth_data=dict(rec.oauth_data))

    def delete(self, name: str) -> bool:
        with self._lock:
            return self._data.pop(name.lower(), None) is not None

    def list_servers(self) -> list[McpServerRecord]:
        with self._lock:
            items = [replace(r, headers=dict(r.headers), deny=list(r.deny), oauth_data=dict(r.oauth_data)) for r in self._data.values()]
        return sorted(items, key=lambda r: r.created_at)


_SCHEMA = """
CREATE TABLE IF NOT EXISTS astra_mcp_servers (
    name_key TEXT PRIMARY KEY,
    updated_at REAL,
    data TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 0
);
"""


class McpSQLiteStore:
    """File-backed, WAL + optimistic concurrency, same discipline as the
    other SQLite stores. May share a database file with them."""

    def __init__(self, path: str | Path = "astra_mcp.db", *, wal: bool = True, busy_timeout_ms: int = 5000) -> None:
        self._path = str(path)
        self._lock = threading.Lock()
        self._conn = sqlite3.connect(self._path, check_same_thread=False, timeout=busy_timeout_ms / 1000)
        self._conn.execute(f"PRAGMA busy_timeout={int(busy_timeout_ms)}")
        if wal and self._path != ":memory:" and not self._path.startswith("file::memory:"):
            self._conn.execute("PRAGMA journal_mode=WAL")
            self._conn.execute("PRAGMA synchronous=NORMAL")
        self._conn.executescript(_SCHEMA)
        self._conn.commit()

    def get(self, name: str) -> McpServerRecord | None:
        with self._lock:
            row = self._conn.execute("SELECT data FROM astra_mcp_servers WHERE name_key = ?", (name.lower(),)).fetchone()
        return McpServerRecord.from_dict(json.loads(row[0])) if row else None

    def save(self, rec: McpServerRecord) -> None:
        payload = json.dumps(rec.to_dict(), default=str)
        with self._lock:
            try:
                self._conn.execute("BEGIN IMMEDIATE")
                if rec.version > 0:
                    row = self._conn.execute(
                        "SELECT version FROM astra_mcp_servers WHERE name_key = ?", (rec.name.lower(),)
                    ).fetchone()
                    if row is not None and row[0] != rec.version - 1:
                        raise ConcurrentModificationError(f"MCP server {rec.name} was modified elsewhere")
                self._conn.execute(
                    """
                    INSERT INTO astra_mcp_servers (name_key, updated_at, data, version) VALUES (?, ?, ?, ?)
                    ON CONFLICT(name_key) DO UPDATE SET
                        updated_at=excluded.updated_at, data=excluded.data, version=excluded.version
                    """,
                    (rec.name.lower(), rec.updated_at, payload, rec.version),
                )
                self._conn.execute("COMMIT")
            except BaseException:
                if self._conn.in_transaction:
                    self._conn.execute("ROLLBACK")
                raise

    def delete(self, name: str) -> bool:
        with self._lock:
            cur = self._conn.execute("DELETE FROM astra_mcp_servers WHERE name_key = ?", (name.lower(),))
            self._conn.commit()
            return cur.rowcount > 0

    def list_servers(self) -> list[McpServerRecord]:
        with self._lock:
            rows = self._conn.execute("SELECT data FROM astra_mcp_servers").fetchall()
        return sorted((McpServerRecord.from_dict(json.loads(r[0])) for r in rows), key=lambda r: r.created_at)

    def close(self) -> None:
        with self._lock:
            self._conn.close()
