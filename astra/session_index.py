"""Read-side helpers for listing and searching sessions: a light summary
shape (a session list must not ship every transcript) and text matching.

Pure functions, no I/O — the REST layer and the stores share them.
"""

from __future__ import annotations

from typing import Any

from .storage.base import Session

PREVIEW_CHARS = 160
SNIPPET_RADIUS = 70
# Roles whose text a person actually typed or read (not tool plumbing).
_READABLE_ROLES = ("user", "assistant")


def escape_like(query: str) -> str:
    """Escape LIKE wildcards so the user's text is matched literally."""
    return query.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _readable(session: Session):
    for m in session.messages:
        if m.role in _READABLE_ROLES and m.content:
            yield m


def session_matches(session: Session, query: str) -> bool:
    q = (query or "").strip().lower()
    if not q:
        return False
    if q in (session.title or "").lower():
        return True
    return any(q in (m.content or "").lower() for m in _readable(session))


def find_snippet(session: Session, query: str) -> dict[str, Any] | None:
    """The first readable message containing ``query``, trimmed around the
    match: {"role", "text", "message_id"}. None when only the title matched."""
    q = (query or "").strip().lower()
    if not q:
        return None
    for m in _readable(session):
        text = m.content or ""
        at = text.lower().find(q)
        if at < 0:
            continue
        start = max(0, at - SNIPPET_RADIUS)
        end = min(len(text), at + len(q) + SNIPPET_RADIUS)
        piece = " ".join(text[start:end].split())
        return {
            "role": m.role,
            "message_id": m.message_id,
            "text": ("…" if start > 0 else "") + piece + ("…" if end < len(text) else ""),
        }
    return None


def preview(session: Session) -> str:
    """The last readable message, flattened, for a list row."""
    last = None
    for m in _readable(session):
        last = m
    if last is None:
        return ""
    text = " ".join((last.content or "").split())
    return text if len(text) <= PREVIEW_CHARS else text[: PREVIEW_CHARS - 1] + "…"


def summarize(session: Session) -> dict[str, Any]:
    """What a session list row needs — no transcript."""
    return {
        "session_id": session.session_id,
        "title": session.title,
        "project_id": session.project_id,
        "agent_name": session.agent_name,
        "created_at": session.created_at,
        "last_active": session.last_active,
        "message_count": session.message_count,
        "turn_count": session.turn_count,
        "ended_reason": session.ended_reason,
        # A paused run waiting for the person to answer a question.
        "awaiting_clarification": any(t.status == "awaiting_clarification" for t in session.tool_calls),
        "model": session.model,
        "input_tokens": session.total_input_tokens,
        "output_tokens": session.total_output_tokens,
        "estimated_cost": session.estimated_cost,
        "preview": preview(session),
    }
