"""Usage over time — tokens and estimated cost per day, per model, per chat.

Computed from what is already stored (every assistant message records its
model, token counts and cost), so there is no second source of truth to keep
in step. Pure functions over Session / GroupSession objects: no I/O, easy to
test; ``Astra.usage_summary`` does the loading.

"Day" means the person's local calendar day: callers pass their UTC offset in
minutes (``tz_offset_minutes``, as ``-new Date().getTimezoneOffset()`` gives in
a browser), so the 11 pm chat lands on the day it happened for them.
"""

from __future__ import annotations

import time
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from typing import Any, Iterable

from .storage.base import Session

MAX_DAYS = 365
TOP_MODELS = 8
TOP_CHATS = 5


def _day(ts: float, tz: timezone) -> str:
    return datetime.fromtimestamp(ts, tz).strftime("%Y-%m-%d")


def _zero() -> dict[str, Any]:
    return {"input_tokens": 0, "output_tokens": 0, "estimated_cost": 0.0, "messages": 0}


def _add(bucket: dict[str, Any], inp: int, out: int, cost: float | None) -> None:
    bucket["input_tokens"] += inp or 0
    bucket["output_tokens"] += out or 0
    bucket["estimated_cost"] += cost or 0.0
    bucket["messages"] += 1


def summarize_usage(
    sessions: Iterable[Session],
    groups: Iterable[Any] = (),
    *,
    days: int = 30,
    tz_offset_minutes: int = 0,
    now: float | None = None,
) -> dict[str, Any]:
    """Usage in the last ``days`` local calendar days (today included).

    Returns totals, one zero-filled entry per day (oldest first, so a chart
    needs no gap handling), the busiest models and the most expensive chats.
    """
    days = max(1, min(int(days), MAX_DAYS))
    tz = timezone(timedelta(minutes=max(-14 * 60, min(int(tz_offset_minutes), 14 * 60))))
    now = time.time() if now is None else now
    today = datetime.fromtimestamp(now, tz).date()
    window = [(today - timedelta(days=i)).strftime("%Y-%m-%d") for i in range(days - 1, -1, -1)]
    first_day = window[0]
    daily = {d: _zero() for d in window}
    by_model: dict[str, dict[str, Any]] = defaultdict(_zero)
    per_chat: dict[str, dict[str, Any]] = {}
    totals = _zero()
    chats_seen: set[str] = set()
    group_totals = _zero()

    for s in sessions:
        for m in s.messages:
            if m.role != "assistant" or not (m.input_tokens or m.output_tokens):
                continue
            d = _day(m.timestamp, tz)
            if d < first_day or d not in daily:
                continue
            _add(daily[d], m.input_tokens, m.output_tokens, m.estimated_cost)
            _add(totals, m.input_tokens, m.output_tokens, m.estimated_cost)
            _add(by_model[m.model or "unknown"], m.input_tokens, m.output_tokens, m.estimated_cost)
            entry = per_chat.setdefault(s.session_id, {"session_id": s.session_id, "title": s.title, **_zero()})
            _add(entry, m.input_tokens, m.output_tokens, m.estimated_cost)
            chats_seen.add(s.session_id)

    for g in groups:
        for m in g.messages:
            if not (m.input_tokens or m.output_tokens):
                continue
            d = _day(m.timestamp, tz)
            if d not in daily:
                continue
            _add(daily[d], m.input_tokens, m.output_tokens, m.estimated_cost)
            _add(totals, m.input_tokens, m.output_tokens, m.estimated_cost)
            _add(group_totals, m.input_tokens, m.output_tokens, m.estimated_cost)

    def tokens(b: dict[str, Any]) -> int:
        return b["input_tokens"] + b["output_tokens"]

    models = sorted(({"model": k, **v} for k, v in by_model.items()), key=lambda r: -tokens(r))[:TOP_MODELS]
    chats = sorted(per_chat.values(), key=lambda r: -tokens(r))[:TOP_CHATS]
    return {
        "days": days,
        "from": first_day,
        "to": window[-1],
        "totals": {**totals, "chats": len(chats_seen)},
        "groups": group_totals,
        "daily": [{"date": d, **daily[d]} for d in window],
        "by_model": models,
        "top_chats": chats,
    }
