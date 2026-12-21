"""ui_show / panel_* tools, the secret store, browser_type's secret argument, and the routes."""
import json

import pytest

from astra.tools import ToolRegistry, load_tools
from astra.tools.core import INVALID_ARGS, NOT_FOUND, ToolContext, ToolError
from astra.tools.ui_tools import ui
from astra.tools.ui_tools.spec import validate_card, validate_panel
from astra.ui_store import PanelStore, SecretStore, configure_panel_store, get_secret_store


def ctx(user="u1"):
    return ToolContext(tool_name="t", call_id="c", session_id="s", user=user)


GOOD = {
    "kind": "stat",
    "title": "Spending • September",
    "blocks": [
        {"type": "text", "lead": True, "text": "**$2,312 spent** this month."},
        {"type": "chart", "kind": "bar", "data": [{"x": "09/01", "y": 42}, {"x": "09/02", "y": 9.5}], "unit": "$"},
        {"type": "list", "variant": "tiles", "items": [{"title": "Oura", "image": "https://x.test/a.png", "actions": [{"id": "d", "label": "Discuss", "message": "Tell me more"}]}]},
        {"type": "form", "form": {"id": "f", "steps": [{"title": "A", "fields": [{"name": "pw", "type": "secret", "label": "Password"}]}]}},
        {"type": "tabs", "tabs": [{"label": "One", "blocks": [{"type": "divider"}]}]},
    ],
    "actions": [{"id": "cut", "label": "See where to cut", "message": "Show me"}],
}


@pytest.mark.parametrize(
    "bad,where",
    [
        ({"title": "x", "blocks": [{"type": "nope"}]}, "blocks[0].type"),
        ({"title": "x", "blocks": [{"type": "text"}]}, "blocks[0]: 'text' is required"),
        ({"title": "x", "blocks": [{"type": "chart", "kind": "bar", "data": [{"x": "a", "y": "5"}]}]}, "data[0].y"),
        ({"title": "x", "blocks": [{"type": "list", "items": [{"title": "t", "image": "http://insecure/x.png"}]}]}, "https"),
        ({"title": "x", "actions": [{"label": "Go"}]}, "needs a 'message'"),
        ({"title": "x", "blocks": [{"type": "form", "form": {"id": "f"}}]}, "either 'fields' or 'steps'"),
        ({"title": "x", "blocks": [{"type": "form", "form": {"id": "f", "fields": [{"name": "a", "type": "color", "label": "A"}]}}]}, "type"),
        ({"kind": "approval", "title": "x"}, "approval card needs"),
        ({"kind": "bogus", "title": "x"}, "kind"),
        ({}, "needs at least"),
        ("not a dict", "must be an object"),
    ],
)
def test_validate_card_rejects_with_a_path(bad, where):
    with pytest.raises(ToolError) as e:
        validate_card(bad)
    assert e.value.error_type == INVALID_ARGS and where in e.value.message


def test_validate_card_accepts_and_limits_depth():
    assert validate_card(GOOD)["title"].startswith("Spending")
    deep = {"type": "divider"}
    for _ in range(6):
        deep = {"type": "section", "title": "s", "blocks": [deep]}
    with pytest.raises(ToolError):
        validate_card({"title": "x", "blocks": [deep]})
    with pytest.raises(ToolError):
        validate_card({"title": "x" * 10, "blocks": [{"type": "text", "text": "y" * 70_000}]})


@pytest.mark.asyncio
async def test_ui_show_returns_a_hint_to_wait_when_it_asks_something():
    out = await ui.ui_show.handler({"card": GOOD}, ctx())
    assert "Shown" in out and "wait for their reply" in out
    info = await ui.ui_show.handler({"card": {"title": "FYI", "description": "all good"}}, ctx())
    assert "wait" not in info


@pytest.mark.asyncio
async def test_panels_round_trip_per_user(tmp_path):
    configure_panel_store(str(tmp_path))
    p = {"id": "ig", "title": "Instagram insights", "blocks": [{"type": "text", "text": "hi"}]}
    assert "Created" in await ui.panel_save.handler({"panel": p}, ctx("a"))
    assert "Updated" in await ui.panel_save.handler({"panel": {**p, "title": "IG"}}, ctx("a"))
    assert json.loads(await ui.panel_list.handler({}, ctx("a")))[0]["title"] == "IG"
    assert await ui.panel_list.handler({}, ctx("b")) == "No panels yet."  # other users never see it
    with pytest.raises(ToolError) as e:
        await ui.panel_delete.handler({"id": "nope"}, ctx("a"))
    assert e.value.error_type == NOT_FOUND
    assert "Deleted" in await ui.panel_delete.handler({"id": "ig"}, ctx("a"))
    with pytest.raises(ToolError):
        validate_panel({"title": "no id", "blocks": [{"type": "divider"}]})


def test_panel_store_is_capped_and_survives_a_bad_file(tmp_path):
    s = PanelStore(str(tmp_path))
    for i in range(30):
        s.save("u", {"id": f"p{i}", "title": "t"})
    with pytest.raises(ValueError):
        s.save("u", {"id": "extra", "title": "t"})
    (tmp_path / "panels" / "u.json").write_text("{not json")
    assert s.list("u") == []


def test_secret_store_never_lists_values():
    s = SecretStore()
    s.put("u", "instagram_password", "hunter2")
    assert s.names("u") == ["instagram_password"] and s.get("u", "instagram_password") == "hunter2"
    assert s.get("other", "instagram_password") is None
    for bad in ("bad name", "x" * 65, ""):
        with pytest.raises(ValueError):
            s.put("u", bad, "v")
    with pytest.raises(ValueError):
        s.put("u", "ok", "")
    assert s.delete("u", "instagram_password") and not s.delete("u", "instagram_password")


def test_tools_register(tmp_path):
    reg = ToolRegistry()
    load_tools(reg, str(__import__("pathlib").Path(__import__("astra").__file__).parent / "tools"))
    assert {"ui_show", "panel_save", "panel_list", "panel_delete", "secret_names"} <= set(reg.tools)
    assert "secret" in reg.tools["browser_type"].description
    assert "message" in reg.tools["ui_show"].description and "Approval" in reg.tools["ui_show"].description
    assert reg.tools["ui_show"].parameters["required"] == ["card"]


def test_icons_and_silent_actions_are_validated():
    ok = {"icon": "site:youtube.com", "icons": ["site:youtube.com", "site:instagram.com", "🎵"], "title": "x", "actions": [{"label": "Go", "message": "go", "silent": True}]}
    assert validate_card(ok)["icons"][1] == "site:instagram.com"
    for bad in ({"icon": "site:", "title": "x"}, {"icon": "http://x/y.png", "title": "x"}, {"icons": ["site:ok.com"] * 5, "title": "x"}, {"title": "x", "actions": [{"label": "a", "message": "m", "silent": "yes"}]}):
        with pytest.raises(ToolError):
            validate_card(bad)


def test_the_agent_is_told_about_icons_and_silent_answers():
    reg = ToolRegistry()
    load_tools(reg, str(__import__("pathlib").Path(__import__("astra").__file__).parent / "tools"))
    d = reg.tools["ui_show"].description
    assert "site:" in d and '"[ui] ' in d and "browser_handoff" in d
    assert "browser_handoff" in reg.tools
