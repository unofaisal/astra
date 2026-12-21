# astra/tools/browser_tools/computer.py
"""``computer``: use the browser the way a person uses a screen.

The model sees a screenshot with a numbered box on everything clickable, and acts on it: click a number, click a
pixel, type, press keys, scroll, drag, wait. This is what a computer-use agent does; the difference from a pure
pixel-clicker is that every action is *checked*, because that is where reliability comes from:

* A click on a number is aimed at that element's current box (scrolled into view first) and verified: if something
  else would take the click, the action fails with what is in the way instead of clicking the wrong thing.
* A click on a pixel reports what was actually under it ("link "Docs" [5]", or "nothing clickable"), and the next
  screenshot draws a ring where the pointer pressed. The model is never guessing in the dark.
* Typing refuses to type when nothing is focused (the usual silent failure), and says whether the screen changed.
* After a click the batch stops if the page navigated (the rest of the plan was made for the old page).
* Related actions go in one call (click, type, press Enter), so a step is one round trip, not four.
* The screen has to be quiet (DOM settled, network idle) before the next screenshot is taken.
* Pointer and keyboard move like a person's (humanize.py), landing exactly where aimed.
"""

import asyncio
import json
import re
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Tuple

from astra.attachments import TOOL_OUTPUT_MARKER
from astra.tools.browser_tools import vision
from astra.tools.browser_tools.manager import BrowserSession, check_url, get_manager
from astra.tools.core import DENIED, INVALID_ARGS, ToolContext, ToolError
from astra.tools.decorator import define_tool
from astra.ui_store import get_secret_store

MAX_ACTIONS = 8
KNOWN = {"screenshot", "click", "double_click", "right_click", "hover", "type", "key", "scroll", "drag", "wait", "goto", "back", "zoom"}
_KEY = re.compile(r"^[A-Za-z0-9+_ -]{1,40}$")

_FOCUS_JS = r"""
() => {
  const e = document.activeElement;
  if (!e || e === document.body || e === document.documentElement) return null;
  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim().slice(0, 50);
  const tag = e.tagName.toLowerCase();
  const editable = e.isContentEditable || tag === 'textarea' || (tag === 'input' && !['button','submit','checkbox','radio','file','image','reset','range','color'].includes(e.type));
  return { tag, type: (e.type || '').toLowerCase(), editable, hasValue: !!(e.value || (e.isContentEditable && e.innerText)), name: clean(e.getAttribute('aria-label') || e.getAttribute('placeholder') || e.name || e.id) };
}
"""


@dataclass
class Outcome:
    ok: bool
    msg: str
    stop: bool = False  # do not run the actions after this one
    look: bool = True  # the screen may have changed: check


class Fail(Exception):
    pass


def _num(a: Dict[str, Any], key: str) -> Optional[float]:
    v = a.get(key)
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) else None


def _ref(a: Dict[str, Any], key: str = "ref") -> Optional[str]:
    v = a.get(key)
    if v is None:
        return None
    m = re.fullmatch(r"e?(\d{1,5})", str(v).strip().lower())
    if not m:
        raise Fail(f"{key} must be one of the numbers drawn on the screenshot, got {v!r}")
    return "e" + m.group(1)


def validate(actions: Any) -> List[Dict[str, Any]]:
    if not isinstance(actions, list) or not actions:
        raise ToolError("actions must be a non-empty list, e.g. [{\"action\":\"screenshot\"}]", error_type=INVALID_ARGS)
    if len(actions) > MAX_ACTIONS:
        raise ToolError(f"At most {MAX_ACTIONS} actions per call; send the rest after looking at the result.", error_type=INVALID_ARGS)
    for i, a in enumerate(actions):
        if not isinstance(a, dict) or a.get("action") not in KNOWN:
            raise ToolError(f"actions[{i}]: 'action' must be one of {sorted(KNOWN)}", error_type=INVALID_ARGS)
        kind = a["action"]
        if kind in {"click", "double_click", "right_click", "hover"} and (_num(a, "x") is None) != (_num(a, "y") is None):
            raise ToolError(f"actions[{i}]: give both x and y, or a ref", error_type=INVALID_ARGS)
        if kind in {"click", "double_click", "right_click", "hover"} and a.get("ref") is None and _num(a, "x") is None:
            raise ToolError(f"actions[{i}]: {kind} needs a ref (a number from the screenshot) or x and y", error_type=INVALID_ARGS)
        if kind == "type" and bool(a.get("text")) == bool(a.get("secret")):
            raise ToolError(f"actions[{i}]: type needs exactly one of text or secret", error_type=INVALID_ARGS)
        if kind == "key" and not (isinstance(a.get("key"), str) and _KEY.match(a["key"])):
            raise ToolError(f"actions[{i}]: key must be a key name like Enter or Control+a", error_type=INVALID_ARGS)
        if kind == "goto" and not isinstance(a.get("url"), str):
            raise ToolError(f"actions[{i}]: goto needs a url", error_type=INVALID_ARGS)
        if kind == "zoom" and not all(_num(a, k) is not None for k in ("x", "y", "w", "h")):
            raise ToolError(f"actions[{i}]: zoom needs x, y, w and h (the area to enlarge)", error_type=INVALID_ARGS)
        if kind == "drag" and not ({"ref", "to_ref"} <= a.keys() or all(_num(a, k) is not None for k in ("x1", "y1", "x2", "y2"))):
            raise ToolError(f"actions[{i}]: drag needs x1,y1,x2,y2 (or ref and to_ref)", error_type=INVALID_ARGS)
    return actions


async def _point(s: BrowserSession, a: Dict[str, Any], rkey: str = "ref", xk: str = "x", yk: str = "y") -> Tuple[float, float, str]:
    """Where to press for this action: a numbered element's current box (verified), or exact pixels (bounds-checked)."""
    ref = _ref(a, rkey)
    vw, vh = await s.viewport()
    if ref:
        t = await vision.ref_target(s.page, ref)
        if t is None:
            raise Fail(f"[{ref[1:]}] is not on the page any more (it changed). Look at the new screenshot and use its numbers.")
        x0, y0, w, h = t["rect"]
        if w < 1 or h < 1:
            raise Fail(f"[{ref[1:]}] has no size on screen (hidden). Scroll or open whatever contains it.")
        x, y = s.pointer.jitter_in((x0, y0, w, h))
        x, y = min(max(x, 0), vw - 1), min(max(y, 0), vh - 1)
        hit = await vision.hit_test(s.page, ref, x, y)
        if not hit.get("ok"):
            cx, cy = min(max(round(x0 + w / 2), 0), vw - 1), min(max(round(y0 + h / 2), 0), vh - 1)
            hit = await vision.hit_test(s.page, ref, cx, cy)
            if not hit.get("ok"):
                raise Fail(f"[{ref[1:]}] is covered by {hit.get('covered') or 'something else'}. Close or scroll past it, then try again.")
            x, y = cx, cy
        return x, y, f"[{ref[1:]}]"
    x, y = _num(a, xk), _num(a, yk)
    if x is None or y is None or not (0 <= x < vw and 0 <= y < vh):
        raise Fail(f"({a.get(xk)}, {a.get(yk)}) is outside the {vw}x{vh} screen")
    return round(x), round(y), f"({round(x)},{round(y)})"


async def _press(s: BrowserSession, a: Dict[str, Any], button: str, count: int, state: Dict[str, Any]) -> Outcome:
    x, y, where = await _point(s, a)
    under = await vision.describe_at(s.page, x, y)
    s.label = f"Clicking {('“' + under['name'] + '”') if under and under.get('name') else ''}".strip()
    state["mask"] = (x - 40, y - 28, 80, 56) if a.get("ref") is None else None
    if a.get("ref") is not None:
        t = await vision.ref_target(s.page, _ref(a))
        state["mask"] = (t["rect"][0] - 8, t["rect"][1] - 8, t["rect"][2] + 16, t["rect"][3] + 16) if t else (x - 40, y - 28, 80, 56)
    await s.pointer.click(x, y, button=button, count=count)
    s.last_click = (x, y)
    await asyncio.sleep(0.1)
    note = ""
    if a.get("ref") is None and (not under or not under.get("clickable")):
        note = " (that point is not on anything clickable; to hit an element use its number as ref)"
    verb = {1: "click", 2: "double-click"}[count] if button == "left" else "right-click"
    return Outcome(True, f"{verb} {where} → {vision.describe(under)}{note}")


async def _hover(s: BrowserSession, a: Dict[str, Any]) -> Outcome:
    x, y, where = await _point(s, a)
    under = await vision.describe_at(s.page, x, y)
    s.label = "Hovering"
    await s.pointer.move(x, y)
    s.last_click = None
    await asyncio.sleep(0.25)
    return Outcome(True, f"hover {where} → {vision.describe(under)}")


async def _type(s: BrowserSession, a: Dict[str, Any], state: Dict[str, Any]) -> Outcome:
    secret = a.get("secret")
    value = a.get("text", "")
    if secret:
        value = get_secret_store().get(s.user, str(secret))
        if value is None:
            raise Fail(f"no stored secret named {secret!r}. Show the person a form with a secret field (ui_show) and use its secretName.")
    if a.get("ref") is not None or a.get("x") is not None:
        await _press(s, a, "left", 1, state)
        await asyncio.sleep(0.12)
    focus = await s.page.evaluate(_FOCUS_JS)
    if not focus or not focus["editable"]:
        raise Fail("no text field is focused, so nothing was typed. Click the field first (its number as ref), or give ref in this action.")
    if focus["type"] == "password" and not secret:
        raise Fail("typing into a password field is only allowed from a stored secret (use secret=<name>, collected with a form).")
    s.label = f"Typing in {('“' + focus['name'] + '”') if focus['name'] else 'the field'}"
    if secret:
        await s.page.evaluate("() => document.activeElement.setAttribute('data-astra-secret', '1')")
    if a.get("clear", True) and focus["hasValue"]:
        await s.page.keyboard.press("ControlOrMeta+A")
        await s.page.keyboard.press("Backspace")
    await s.pointer.type(str(value))
    msg = f"typed {len(str(value))} characters" + (" from a stored secret" if secret else f" “{str(value)[:30]}{'…' if len(str(value)) > 30 else ''}”") + f" into {focus['name'] or focus['tag']}"
    if a.get("submit"):
        await asyncio.sleep(0.15)
        await s.page.keyboard.press("Enter")
        msg += " and pressed Enter"
    return Outcome(True, msg)


async def _scroll(s: BrowserSession, a: Dict[str, Any]) -> Outcome:
    vw, vh = await s.viewport()
    d = str(a.get("direction", "down")).lower()
    if d not in {"down", "up", "left", "right"}:
        raise Fail("direction must be down, up, left or right")
    amount = _num(a, "amount") or (0.8 * (vw if d in ("left", "right") else vh))
    amount = max(20, min(amount, 4000))
    dx, dy = {"down": (0, amount), "up": (0, -amount), "right": (amount, 0), "left": (-amount, 0)}[d]
    x, y = _num(a, "x") or vw / 2, _num(a, "y") or vh / 2
    before = await s.page.evaluate("() => [window.scrollX, window.scrollY]")
    s.label = f"Scrolling {d}"
    await s.pointer.wheel(x, y, dx, dy)
    await asyncio.sleep(0.25)
    after = await s.page.evaluate("() => [window.scrollX, window.scrollY, Math.max(0, document.documentElement.scrollHeight - innerHeight)]")
    moved = (after[0], after[1]) != tuple(before)
    return Outcome(True, f"scroll {d} → " + (f"now at {round(after[1])}px of {round(after[2])}px" if moved else "the page did not move (already at the end, or the area under the pointer scrolls by itself: put x,y over it)"))


async def _drag(s: BrowserSession, a: Dict[str, Any]) -> Outcome:
    if a.get("ref") is not None:
        x1, y1, _ = await _point(s, a, "ref")
        x2, y2, _ = await _point(s, a, "to_ref")
    else:
        x1, y1, x2, y2 = (_num(a, k) for k in ("x1", "y1", "x2", "y2"))  # type: ignore[misc]
    s.label = "Dragging"
    await s.pointer.drag(x1, y1, x2, y2)
    return Outcome(True, f"drag ({round(x1)},{round(y1)}) → ({round(x2)},{round(y2)})")


async def _run_one(s: BrowserSession, a: Dict[str, Any], state: Dict[str, Any]) -> Outcome:
    kind = a["action"]
    if kind == "screenshot":
        return Outcome(True, "looked at the screen", look=False)
    if kind in {"click", "double_click", "right_click"}:
        return await _press(s, a, "right" if kind == "right_click" else "left", 2 if kind == "double_click" else 1, state)
    if kind == "hover":
        return await _hover(s, a)
    if kind == "type":
        return await _type(s, a, state)
    if kind == "key":
        s.label = f"Pressing {a['key']}"
        await s.page.keyboard.press(a["key"])
        await asyncio.sleep(0.1)
        return Outcome(True, f"pressed {a['key']}")
    if kind == "scroll":
        return await _scroll(s, a)
    if kind == "drag":
        return await _drag(s, a)
    if kind == "wait":
        secs = max(0.2, min(float(a.get("seconds") or 1.0), 10.0))
        s.label = f"Waiting {secs:g}s"
        await asyncio.sleep(secs)
        return Outcome(True, f"waited {secs:g}s")
    if kind == "goto":
        url = a["url"].strip()
        if "://" not in url and not url.startswith("about:"):
            url = "https://" + url
        await check_url(url, s.m.cfg.allow_private)
        s.label = "Opening " + re.sub(r"^https?://(www\.)?", "", url)[:50]
        resp = await s.page.goto(url, wait_until="domcontentloaded")
        s.last_click = None
        status = f" (HTTP {resp.status})" if resp and resp.status >= 400 else ""
        return Outcome(True, f"opened {s.page.url}{status}", stop=True)
    if kind == "back":
        s.label = "Going back"
        resp = await s.page.go_back(wait_until="domcontentloaded")
        s.last_click = None
        return Outcome(True, "went back" if resp is not None else "there is no earlier page", stop=True)
    if kind == "zoom":
        state["zoom"] = (int(a["x"]), int(a["y"]), int(a["w"]), int(a["h"]))
        return Outcome(True, f"zoomed on ({a['x']},{a['y']}) {a['w']}x{a['h']}", look=False)
    raise Fail(f"unknown action {kind}")


_DESCRIPTION = """Use the browser like a person uses a screen. You get a screenshot with a numbered box on every clickable thing, you
act, and you get the next screenshot back. This is your main tool for any task on a website, from start to finish.

Each call takes a list of actions run in order (up to 8) and returns what each one did, then the new screen.
Actions (each is an object with "action" plus):
  click / double_click / right_click / hover   ref: N (the number on a box)  OR  x, y (pixels in the screenshot)
  type     text: "..." OR secret: "name"   optional: ref (click it first), submit: true (press Enter), clear: false
  key      key: "Enter" | "Tab" | "Escape" | "Control+a" | "PageDown" ...
  scroll   direction: down|up|left|right   optional: amount (pixels), x, y (put the pointer over the area to scroll)
  drag     x1,y1,x2,y2  OR  ref + to_ref
  wait     seconds
  goto     url  (opens a page)       back
  zoom     x, y, w, h  (the next screenshot shows only that area, enlarged, for reading small text)
  screenshot  (just look)

How to be precise and fast:
- Prefer ref (the number) over x,y: the tool aims at the element's real box, scrolls it into view and refuses to click if
  something else is covering it. Use x,y only for things with no number (a video, a canvas, a map, an image area).
- Put a whole step in one call: [click the field, type, press Enter] or [{"action":"type","ref":12,"text":"...","submit":true}].
- Read the feedback line of each action. It says what was actually under the pointer. "NOTHING CHANGED" means it did not work:
  do something different instead of repeating it. A ring in the next screenshot shows where the pointer last pressed.
- Typing needs a focused field; give ref in the type action. Never put a password in text: ask the person with a form
  (ui_show, a secret field) and use secret: "<its secretName>".
- If the result says NEEDS A HUMAN (captcha, bot check, a sign-in the site refuses), call browser_handoff and stop. Never try
  to get around it.
- When the task is finished, say so in words and say what you saw that proves it."""


@define_tool(description=_DESCRIPTION, toolset="browser", timeout=120, open_world=True, max_output_chars=14_000, check=lambda: get_manager().available())
async def computer(actions: List[Dict[str, Any]], ctx: ToolContext, mark: bool = True) -> str:
    """Act on the browser screen.

    Args:
        actions: The actions to run in order, as described.
        mark: Draw the numbered boxes on the screenshot (default true).
    """
    actions = validate(actions)
    session = await get_manager().get_session(ctx)
    lines: List[str] = []
    state: Dict[str, Any] = {}
    try:
        async with session.action(ctx, "Looking at the screen") as s:
            start_url = s.page.url
            obs_w, obs_h = await s.viewport()
            prev_fp = await vision.quick_fp(s.page)
            prev_mut = await vision.mutation_count(s.page)
            clicked = False
            for i, a in enumerate(actions):
                url_before = s.page.url
                try:
                    out = await _run_one(s, a, state)
                except Fail as exc:
                    lines.append(f"{i + 1}. ✗ {a['action']}: {exc}")
                    if i + 1 < len(actions):
                        lines.append(f"   (stopped: {len(actions) - i - 1} later action(s) not run)")
                    break
                except ToolError:
                    raise
                except Exception as exc:  # a page that navigates mid-action, a closed tab …
                    lines.append(f"{i + 1}. ✗ {a['action']}: {str(exc).splitlines()[0][:160] if str(exc) else type(exc).__name__}")
                    if i + 1 < len(actions):
                        lines.append(f"   (stopped: {len(actions) - i - 1} later action(s) not run)")
                    break
                note = ""
                if out.look:
                    await vision.wait_stable(s.page, 220, 1800)
                    fp = await vision.quick_fp(s.page)
                    mut = await vision.mutation_count(s.page)
                    moved = vision.distance(prev_fp, fp, state.pop("mask", None), (obs_w, obs_h)) >= vision.CHANGED_CELLS or mut != prev_mut or s.page.url != url_before
                    prev_fp, prev_mut = fp, mut
                    if a["action"] in {"click", "double_click", "right_click", "key", "drag"}:
                        note = " — screen changed" if moved else " — NOTHING CHANGED"
                        clicked = True
                lines.append(f"{i + 1}. ✓ {out.msg}{note}")
                if s.page.url != url_before and i + 1 < len(actions) and not out.stop:
                    lines.append(f"   (the page moved to {s.page.url}; {len(actions) - i - 1} later action(s) not run: look at the new screen first)")
                    break
                if out.stop and i + 1 < len(actions):
                    lines.append(f"   ({len(actions) - i - 1} later action(s) not run: look at the new page first)")
                    break
            await s.settle(120)
            await vision.wait_stable(s.page, 250, 2500)
            obs = await vision.observe(s, mark=mark, zoom=state.get("zoom"))
            stuck = ""
            if clicked and s.last_fp is not None and vision.distance(s.last_fp, obs.fp) < vision.CHANGED_CELLS and s.page.url == start_url:
                s.stuck = getattr(s, "stuck", 0) + 1
                if s.stuck >= 2:
                    stuck = "\nYou have made no progress for several steps. Try a different approach (another element, scrolling, a different page), or call browser_handoff if a person is needed."
            else:
                s.stuck = 0
            s.last_fp = obs.fp
    except ToolError:
        raise
    text = "Actions:\n" + "\n".join(lines) + "\n\n" + obs.text + stuck
    payload: Dict[str, Any] = {"text": text}
    if obs.attachment:
        payload["attachments"] = [obs.attachment]
        what = "a zoomed view" if state.get("zoom") else "the screen"
        payload["inject_message"] = f"{TOOL_OUTPUT_MARKER}This is {what} after your actions ({obs.width}x{obs.height}); the numbers on the boxes are the refs."
    return json.dumps(payload)
