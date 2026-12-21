"""In-memory Store — zero persistence, useful for tests / ephemeral runs
or as a building block for a user-supplied Store."""

from __future__ import annotations

import threading

from .base import Session


class MemoryStore:
    def __init__(self) -> None:
        self._sessions: dict[str, Session] = {}
        self._lock = threading.Lock()

    def get(self, session_id: str) -> Session | None:
        with self._lock:
            return self._sessions.get(session_id)

    def save(self, session: Session) -> None:
        with self._lock:
            self._sessions[session.session_id] = session

    def delete(self, session_id: str) -> None:
        with self._lock:
            self._sessions.pop(session_id, None)

    def list_sessions(
        self, user: str | None = None, limit: int = 50, offset: int = 0, project_id: str | None = None
    ) -> list[Session]:
        with self._lock:
            rows = [
                s
                for s in self._sessions.values()
                if (user is None or s.user == user) and (project_id is None or s.project_id == project_id)
            ]
        rows.sort(key=lambda s: s.last_active, reverse=True)
        return rows[offset : offset + limit]

    def search_sessions(self, user: str | None, query: str, limit: int = 20) -> list[Session]:
        """Sessions whose title or message text contains ``query`` (case-insensitive)."""
        from ..session_index import session_matches

        with self._lock:
            rows = [s for s in self._sessions.values() if user is None or s.user == user]
        rows = [s for s in rows if session_matches(s, query)]
        rows.sort(key=lambda s: s.last_active, reverse=True)
        return rows[:limit]

    def project_stats(self, user: str | None) -> dict[str, tuple[int, float]]:
        out: dict[str, tuple[int, float]] = {}
        with self._lock:
            for s in self._sessions.values():
                if s.project_id and (user is None or s.user == user):
                    n, last = out.get(s.project_id, (0, 0.0))
                    out[s.project_id] = (n + 1, max(last, s.last_active))
        return out
