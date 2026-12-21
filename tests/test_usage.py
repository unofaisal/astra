# tests/test_usage.py
"""Usage over time: windowing, zero-filled days, local-day boundaries, groups."""
from datetime import datetime, timezone

import pytest

from astra.group.models import GroupMessage, GroupSession
from astra.storage.base import MessageRow, Session
from astra.usage import summarize_usage

NOW = datetime(2026, 11, 15, 12, 0, tzinfo=timezone.utc).timestamp()


def at(day, hour=12, minute=0):
    return datetime(2026, 11, day, hour, minute, tzinfo=timezone.utc).timestamp()


def msg(ts, *, i=10, o=5, cost=0.01, model="m1", role="assistant"):
    return MessageRow(message_id=f"m{ts}", role=role, timestamp=ts, input_tokens=i, output_tokens=o, estimated_cost=cost, model=model)


def session(sid, messages, title=None):
    return Session(session_id=sid, title=title, messages=messages)


def test_days_are_zero_filled_oldest_first_and_today_included():
    r = summarize_usage([], days=7, now=NOW)
    assert [d["date"] for d in r["daily"]] == [f"2026-11-{n:02d}" for n in range(9, 16)]
    assert r["from"] == "2026-11-09" and r["to"] == "2026-11-15"
    assert all(d["input_tokens"] == 0 for d in r["daily"]) and r["totals"]["chats"] == 0


def test_sums_assistant_messages_only_inside_the_window():
    s = session("a", [
        msg(at(15), i=100, o=50, cost=0.5),
        msg(at(14), i=10, o=5, cost=0.1),
        msg(at(1), i=999, o=999),  # outside a 7-day window
        msg(at(15), role="user"),  # not usage
        msg(at(15), i=0, o=0),  # nothing consumed
    ])
    r = summarize_usage([s], days=7, now=NOW)
    assert r["totals"]["input_tokens"] == 110 and r["totals"]["output_tokens"] == 55
    assert r["totals"]["estimated_cost"] == pytest.approx(0.6) and r["totals"]["messages"] == 2
    assert r["totals"]["chats"] == 1
    assert {d["date"]: d["input_tokens"] for d in r["daily"] if d["input_tokens"]} == {"2026-11-15": 100, "2026-11-14": 10}


def test_a_late_night_message_lands_on_the_callers_local_day():
    late = msg(at(14, 23, 30))  # 23:30 UTC on the 14th
    utc = summarize_usage([session("a", [late])], days=3, now=NOW)
    assert [d["date"] for d in utc["daily"] if d["messages"]] == ["2026-11-14"]
    nairobi = summarize_usage([session("a", [late])], days=3, tz_offset_minutes=180, now=NOW)  # UTC+3 -> 02:30 on the 15th
    assert [d["date"] for d in nairobi["daily"] if d["messages"]] == ["2026-11-15"]
    la = summarize_usage([session("a", [late])], days=3, tz_offset_minutes=-480, now=NOW)  # UTC-8 -> 15:30 on the 14th
    assert [d["date"] for d in la["daily"] if d["messages"]] == ["2026-11-14"]


def test_busiest_models_and_most_expensive_chats_come_first():
    a = session("a", [msg(at(15), i=10, o=10, model="small")], title="Small talk")
    b = session("b", [msg(at(15), i=1000, o=500, model="big"), msg(at(14), i=1, o=1, model="small")], title="Deep dive")
    r = summarize_usage([a, b], days=7, now=NOW)
    assert [m["model"] for m in r["by_model"]] == ["big", "small"]
    assert r["by_model"][1]["messages"] == 2
    assert [c["session_id"] for c in r["top_chats"]] == ["b", "a"] and r["top_chats"][0]["title"] == "Deep dive"


def test_group_chat_usage_is_included_and_reported_separately():
    g = GroupSession(group_id="g1", messages=[
        GroupMessage(message_id="1", author="alice", content="hi", timestamp=at(15), input_tokens=40, output_tokens=10, estimated_cost=0.2),
        GroupMessage(message_id="2", author="__user__", content="q", timestamp=at(15)),  # the human: no tokens
    ])
    r = summarize_usage([session("a", [msg(at(15), i=10, o=0, cost=0)])], [g], days=2, now=NOW)
    assert r["groups"]["input_tokens"] == 40 and r["groups"]["messages"] == 1
    assert r["totals"]["input_tokens"] == 50
    assert r["totals"]["chats"] == 1  # group chats don't count as single-agent chats


def test_days_are_clamped_and_unknown_models_labelled():
    assert summarize_usage([], days=0, now=NOW)["days"] == 1
    assert summarize_usage([], days=10_000, now=NOW)["days"] == 365
    r = summarize_usage([session("a", [msg(at(15), model=None)])], days=1, now=NOW)
    assert r["by_model"][0]["model"] == "unknown"
    # an absurd offset can't crash it
    summarize_usage([], days=1, tz_offset_minutes=10**9, now=NOW)
