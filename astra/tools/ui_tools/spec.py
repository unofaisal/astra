# astra/tools/ui_tools/spec.py
"""Validation for the card and panel specs the agent sends.

The browser has its own forgiving sanitizer (hark-frontend/src/features/ui/spec.ts)
that drops anything it does not understand. This one is strict on purpose: it
runs inside the tool call, so a mistake comes back to the model as an error
naming the exact path ("blocks[2].items[0]: 'value' is required") and it can fix it.
Keep the two in step.
"""

from __future__ import annotations

import json
import re
from typing import Any, Dict, List
from urllib.parse import urlparse

from astra.tools.core import INVALID_ARGS, ToolError

MAX_BYTES = 60_000
MAX_DEPTH = 4
MAX_BLOCKS = 40
TONES = {"neutral", "success", "warning", "danger", "info", "running"}
CARD_KINDS = {"info", "action", "approval", "notification", "recommendation", "task", "progress", "stat", "form", "interactive"}
FIELD_TYPES = {"text", "email", "number", "textarea", "search", "select", "multiselect", "date", "time", "datetime", "checkbox", "radio", "toggle", "segmented", "file", "secret"}
BLOCK_TYPES = {"text", "stats", "chart", "progress", "list", "table", "kv", "calendar", "media", "form", "tabs", "section", "notice", "buttons", "divider"}
_ID = re.compile(r"^[A-Za-z0-9_.:-]{1,60}$")


def _fail(path: str, msg: str) -> "ToolError":
    return ToolError(f"{path}: {msg}", error_type=INVALID_ARGS, hint="Fix that part of the spec and call the tool again.")


def _dict(v: Any, path: str) -> Dict[str, Any]:
    if not isinstance(v, dict):
        raise _fail(path, "must be an object")
    return v


def _list(v: Any, path: str, max_len: int, required: bool = True) -> List[Any]:
    if v is None and not required:
        return []
    if not isinstance(v, list):
        raise _fail(path, "must be a list")
    if required and not v:
        raise _fail(path, "must not be empty")
    if len(v) > max_len:
        raise _fail(path, f"at most {max_len} entries")
    return v


def _str(d: Dict[str, Any], key: str, path: str, required: bool = False, max_len: int = 400) -> None:
    v = d.get(key)
    if v is None:
        if required:
            raise _fail(path, f"'{key}' is required")
        return
    if not isinstance(v, (str, int, float)) or isinstance(v, bool):
        raise _fail(f"{path}.{key}", "must be text")
    if len(str(v)) > max_len:
        raise _fail(f"{path}.{key}", f"at most {max_len} characters")


def _https(d: Dict[str, Any], key: str, path: str) -> None:
    v = d.get(key)
    if v is not None and not (isinstance(v, str) and urlparse(v).scheme == "https" and urlparse(v).netloc):
        raise _fail(f"{path}.{key}", "must be an https:// URL")


def _tone(d: Dict[str, Any], key: str, path: str) -> None:
    if d.get(key) is not None and d[key] not in TONES:
        raise _fail(f"{path}.{key}", f"must be one of {sorted(TONES)}")


_ICON = re.compile(r"^(site:[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+|https://\S+|[^\s:]{1,30})$")


def check_icon(v: Any, path: str) -> None:
    if v is not None and not (isinstance(v, str) and _ICON.match(v)):
        raise _fail(path, "must be an icon name, an emoji, an https:// image, or site:example.com")


def check_action(a: Any, path: str) -> None:
    a = _dict(a, path)
    if a.get("silent") is not None and not isinstance(a["silent"], bool):
        raise _fail(f"{path}.silent", "must be true or false")
    _str(a, "label", path, required=True, max_len=60)
    _str(a, "id", path, max_len=60)
    _https(a, "href", path)
    if a.get("id") is not None and not _ID.match(str(a["id"])):
        raise _fail(f"{path}.id", "use letters, digits, '_', '-', '.', ':' (max 60)")
    if a.get("variant") not in (None, "primary", "secondary", "ghost", "danger"):
        raise _fail(f"{path}.variant", "must be primary, secondary, ghost or danger")
    if not (a.get("message") or a.get("href")):
        raise _fail(path, "needs a 'message' (what the person says to you when they press it) or an 'href'")


def check_field(f: Any, path: str) -> None:
    f = _dict(f, path)
    _str(f, "name", path, required=True, max_len=60)
    _str(f, "label", path, required=True, max_len=80)
    if not _ID.match(str(f["name"])):
        raise _fail(f"{path}.name", "use letters, digits, '_', '-', '.', ':' (max 60)")
    if f.get("type") not in FIELD_TYPES:
        raise _fail(f"{path}.type", f"must be one of {sorted(FIELD_TYPES)}")
    if f["type"] in {"select", "multiselect", "radio", "segmented"}:
        opts = _list(f.get("options"), f"{path}.options", 50)
        for i, o in enumerate(opts):
            if not isinstance(o, (str, dict)) or (isinstance(o, dict) and "value" not in o):
                raise _fail(f"{path}.options[{i}]", "must be text or {value, label}")
    if f.get("secretName") is not None and f["type"] != "secret":
        raise _fail(f"{path}.secretName", "only for type 'secret'")


def check_form(form: Any, path: str) -> None:
    form = _dict(form, path)
    _str(form, "id", path, required=True, max_len=60)
    fields, steps = form.get("fields"), form.get("steps")
    if bool(fields) == bool(steps):
        raise _fail(path, "give either 'fields' or 'steps' (not both, not neither)")
    if fields:
        for i, f in enumerate(_list(fields, f"{path}.fields", 40)):
            check_field(f, f"{path}.fields[{i}]")
    else:
        for i, s in enumerate(_list(steps, f"{path}.steps", 8)):
            s = _dict(s, f"{path}.steps[{i}]")
            _str(s, "title", f"{path}.steps[{i}]", required=True, max_len=80)
            for k, f in enumerate(_list(s.get("fields"), f"{path}.steps[{i}].fields", 40)):
                check_field(f, f"{path}.steps[{i}].fields[{k}]")


def check_blocks(blocks: Any, path: str, depth: int = 0, required: bool = False) -> None:
    if depth > MAX_DEPTH:
        raise _fail(path, f"nested more than {MAX_DEPTH} levels")
    for i, b in enumerate(_list(blocks, path, MAX_BLOCKS, required=required)):
        p = f"{path}[{i}]"
        b = _dict(b, p)
        t = b.get("type")
        if t not in BLOCK_TYPES:
            raise _fail(f"{p}.type", f"must be one of {sorted(BLOCK_TYPES)}")
        if t == "text":
            _str(b, "text", p, required=True, max_len=4000)
        elif t == "stats":
            for k, it in enumerate(_list(b.get("items"), f"{p}.items", 8)):
                it = _dict(it, f"{p}.items[{k}]")
                _str(it, "label", f"{p}.items[{k}]", required=True, max_len=60)
                _str(it, "value", f"{p}.items[{k}]", required=True, max_len=40)
                _tone(it, "tone", f"{p}.items[{k}]")
        elif t == "chart":
            for k, pt in enumerate(_list(b.get("data"), f"{p}.data", 120)):
                pt = _dict(pt, f"{p}.data[{k}]")
                if not isinstance(pt.get("y"), (int, float)) or isinstance(pt.get("y"), bool):
                    raise _fail(f"{p}.data[{k}].y", "must be a number")
                _str(pt, "x", f"{p}.data[{k}]", required=True, max_len=24)
        elif t == "progress":
            for k, it in enumerate(_list(b.get("items"), f"{p}.items", 12)):
                it = _dict(it, f"{p}.items[{k}]")
                _str(it, "label", f"{p}.items[{k}]", required=True, max_len=80)
                if not isinstance(it.get("value"), (int, float)):
                    raise _fail(f"{p}.items[{k}].value", "must be a number")
        elif t == "list":
            if b.get("variant") not in (None, "rows", "tiles", "tasks", "transactions"):
                raise _fail(f"{p}.variant", "must be rows, tiles, tasks or transactions")
            for k, it in enumerate(_list(b.get("items"), f"{p}.items", 60, required=False)):
                it = _dict(it, f"{p}.items[{k}]")
                _str(it, "title", f"{p}.items[{k}]", required=True, max_len=200)
                _https(it, "image", f"{p}.items[{k}]")
                check_icon(it.get("icon"), f"{p}.items[{k}].icon")
                for j, a in enumerate(_list(it.get("actions"), f"{p}.items[{k}].actions", 3, required=False)):
                    check_action(a, f"{p}.items[{k}].actions[{j}]")
        elif t == "table":
            cols = _list(b.get("columns"), f"{p}.columns", 8)
            for k, c in enumerate(cols):
                _str(_dict(c, f"{p}.columns[{k}]"), "key", f"{p}.columns[{k}]", required=True, max_len=40)
            _list(b.get("rows"), f"{p}.rows", 100, required=False)
        elif t == "kv":
            for k, r in enumerate(_list(b.get("rows"), f"{p}.rows", 30)):
                _str(_dict(r, f"{p}.rows[{k}]"), "label", f"{p}.rows[{k}]", required=True, max_len=80)
        elif t == "calendar":
            if not re.fullmatch(r"\d{4}-(0[1-9]|1[0-2])", str(b.get("month", ""))):
                raise _fail(f"{p}.month", "must look like 2026-12")
            for k, m in enumerate(_list(b.get("marked"), f"{p}.marked", 200, required=False)):
                if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", str(_dict(m, f"{p}.marked[{k}]").get("date", ""))):
                    raise _fail(f"{p}.marked[{k}].date", "must look like 2026-12-24")
        elif t == "media":
            _str(b, "title", p, required=True, max_len=120)
            _https(b, "image", p)
            for k, a in enumerate(_list(b.get("actions"), f"{p}.actions", 4, required=False)):
                check_action(a, f"{p}.actions[{k}]")
        elif t == "form":
            check_form(b.get("form"), f"{p}.form")
        elif t == "tabs":
            for k, tab in enumerate(_list(b.get("tabs"), f"{p}.tabs", 12)):
                tab = _dict(tab, f"{p}.tabs[{k}]")
                _str(tab, "label", f"{p}.tabs[{k}]", required=True, max_len=40)
                check_blocks(tab.get("blocks"), f"{p}.tabs[{k}].blocks", depth + 1, required=True)
        elif t == "section":
            _str(b, "title", p, required=True, max_len=80)
            check_blocks(b.get("blocks"), f"{p}.blocks", depth + 1, required=True)
        elif t == "notice":
            _str(b, "text", p, required=True, max_len=400)
            _tone(b, "tone", p)
        elif t == "buttons":
            for k, a in enumerate(_list(b.get("actions"), f"{p}.actions", 6)):
                check_action(a, f"{p}.actions[{k}]")


def _size(obj: Any) -> None:
    if len(json.dumps(obj)) > MAX_BYTES:
        raise ToolError(f"The spec is too large (over {MAX_BYTES // 1000} KB). Show less, or split it.", error_type=INVALID_ARGS)


def validate_card(card: Any, path: str = "card") -> Dict[str, Any]:
    c = _dict(card, path)
    _size(c)
    for key in ("title", "description", "meta", "footer"):
        _str(c, key, path, max_len=400)
    if c.get("kind") is not None and c["kind"] not in CARD_KINDS:
        raise _fail(f"{path}.kind", f"must be one of {sorted(CARD_KINDS)}")
    if c.get("tone") not in (None, "paper", "glass"):
        raise _fail(f"{path}.tone", "must be paper or glass")
    check_icon(c.get("icon"), f"{path}.icon")
    for i, ic in enumerate(_list(c.get("icons"), f"{path}.icons", 4, required=False)):
        check_icon(ic, f"{path}.icons[{i}]")
    check_blocks(c.get("blocks"), f"{path}.blocks")
    for key, mx in (("actions", 4), ("secondary", 4), ("menu", 6)):
        for i, a in enumerate(_list(c.get(key), f"{path}.{key}", mx, required=False)):
            check_action(a, f"{path}.{key}[{i}]")
    if not (c.get("title") or c.get("description") or c.get("blocks") or c.get("actions")):
        raise _fail(path, "needs at least a title, description, blocks or actions")
    if c.get("kind") == "approval" and not c.get("actions"):
        raise _fail(f"{path}.actions", "an approval card needs at least one action")
    return c


def validate_panel(panel: Any) -> Dict[str, Any]:
    p = _dict(panel, "panel")
    _size(p)
    _str(p, "title", "panel", required=True, max_len=80)
    _str(p, "id", "panel", required=True, max_len=60)
    if not _ID.match(str(p["id"])):
        raise _fail("panel.id", "use letters, digits, '_', '-', '.', ':' (max 60)")
    check_icon(p.get("icon"), "panel.icon")
    for i, ic in enumerate(_list(p.get("icons"), "panel.icons", 4, required=False)):
        check_icon(ic, f"panel.icons[{i}]")
    check_blocks(p.get("blocks"), "panel.blocks")
    for i, a in enumerate(_list(p.get("actions"), "panel.actions", 6, required=False)):
        check_action(a, f"panel.actions[{i}]")
    if p.get("settings") is not None:
        check_form(p["settings"], "panel.settings")
    return p
