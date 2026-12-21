"""The `computer` tool: use the browser like a screen. Real Chromium, a page of small, covered and tricky targets.

What these prove is the point of the tool: clicks land where aimed (to the pixel), a wrong click is reported instead of
hidden, typing refuses to type into nothing, a click that did nothing is called out, and the model is handed a
screenshot with the numbers drawn on it."""
import io
import json
import os

import pytest
import pytest_asyncio

pytest.importorskip("playwright.async_api")
pytest.importorskip("PIL")
from PIL import Image  # noqa: E402

from astra.attachments import configure_media_store  # noqa: E402
from astra.tools.browser_tools import computer as cu  # noqa: E402
from astra.tools.browser_tools.manager import configure_browser  # noqa: E402
from astra.tools.core import INVALID_ARGS, ToolError  # noqa: E402
from astra.ui_store import get_secret_store  # noqa: E402
from tests.test_browser_tools import PAGES, Ctx, mkcfg, server  # noqa: E402,F401

PAGES["/grid"] = """<html><title>Grid</title><body style="margin:0">
<script>window.log=[];window.moves=0;document.addEventListener('mousemove',()=>window.moves++);
document.addEventListener('mousedown',e=>window.log.push({t:e.target.id||e.target.tagName,x:e.clientX,y:e.clientY,at:performance.now()}),true);
document.addEventListener('mouseup',e=>window.log.push({up:true,at:performance.now()}),true);</script>
<button id=a style="position:absolute;left:100px;top:100px;width:28px;height:28px;padding:0">A</button>
<button id=b style="position:absolute;left:300px;top:100px;width:12px;height:12px;padding:0">B</button>
<button id=c style="position:absolute;left:500px;top:100px;width:140px;height:60px" onclick="this.textContent='clicked'">Big</button>
<button id=d style="position:absolute;left:100px;top:300px;width:100px;height:40px">Covered</button>
<div id=cover style="position:absolute;left:90px;top:290px;width:130px;height:60px;background:rgba(0,0,0,.05)"></div>
<input id=name placeholder="Your name" style="position:absolute;left:100px;top:400px;width:300px;height:32px">
<input id=pw type=password aria-label="Password" style="position:absolute;left:100px;top:450px;width:300px;height:32px">
<canvas id=cv width=300 height=150 style="position:absolute;left:700px;top:300px;background:#eee"></canvas>
<button id=noop style="position:absolute;left:900px;top:100px;width:80px;height:30px">Nothing</button>
<button id=chg style="position:absolute;left:1000px;top:100px;width:80px;height:30px" onclick="document.body.style.background='#cde'">Change</button>
<a id=go href="/about" style="position:absolute;left:100px;top:550px">Go about</a>
<div style="position:absolute;top:1400px;height:5px">bottom</div></body></html>"""


@pytest_asyncio.fixture
async def env(tmp_path, server):
    media = configure_media_store(str(tmp_path / "media"))
    m = configure_browser(mkcfg(allow_private=True, frames_dir=str(tmp_path / "f"), profiles_dir=str(tmp_path / "p"), humanize=False))
    if not m.available():
        pytest.skip("playwright not installed")
    c = Ctx()
    try:
        await m.get_session(c.ctx)
    except ToolError as exc:
        pytest.skip(exc.message)
    s = m._sessions["s1"]
    await s.page.goto(server + "/grid")
    yield m, s, c, media
    await m.close_all()


async def call(c, actions, **kw):
    out = json.loads(await cu.computer.handler({"actions": actions, **kw}, c.next("k")))
    return out["text"], out


def ref_of(text, role, name):
    for line in text.splitlines():
        if line.startswith("[") and f'{role} "{name}"' in line:
            return int(line[1: line.index("]")])
    raise AssertionError(f"{role} {name!r} not listed:\n{text}")


async def log(s):
    return await s.page.evaluate("window.log")


@pytest.mark.asyncio
async def test_the_screenshot_is_exact_numbered_and_listed(env):
    m, s, c, media = env
    text, out = await call(c, [{"action": "screenshot"}])
    att = out["attachments"][0]
    img = Image.open(io.BytesIO(media.read("u", att["id"])))
    assert img.size == (1280, 720)  # one image pixel per page pixel: a coordinate read off it is the one the mouse gets
    n = ref_of(text, "button", "A")
    assert f'[{n}] button "A"' in text and "Screen: 1280x720" in text
    # the box for button A (x=100..128, y=100..128) is really drawn: pixels on its border are not the page background
    border = [img.getpixel((100 + i, 100)) for i in range(2, 26, 4)]
    assert all(max(p) - min(p) > 60 for p in border), border  # saturated colour, not white/grey
    assert out["inject_message"].startswith("[tool-output] ")
    plain = json.loads(await cu.computer.handler({"actions": [{"action": "screenshot"}], "mark": False}, c.next("k2")))
    raw = Image.open(io.BytesIO(media.read("u", plain["attachments"][0]["id"])))
    assert max(raw.getpixel((100 + i, 100)) for i in range(2, 26, 4))[0] - min(raw.getpixel((110, 100))) < 80  # unmarked: no coloured box


@pytest.mark.asyncio
async def test_clicking_a_number_hits_that_element_every_time(env):
    m, s, c, media = env
    text, _ = await call(c, [{"action": "screenshot"}])
    a, b = ref_of(text, "button", "A"), ref_of(text, "button", "B")
    for _ in range(12):  # B is 12x12 px: a sloppy aim misses it
        await s.page.evaluate("window.log=[]")
        out, _ = await call(c, [{"action": "click", "ref": b}])
        assert f'→ button "B" [{b}]' in out
        down = [e for e in await log(s) if "x" in e][0]
        assert down["t"] == "b" and 300 <= down["x"] < 312 and 100 <= down["y"] < 112
    await s.page.evaluate("window.log=[]")
    await call(c, [{"action": "click", "ref": a}])
    down = [e for e in await log(s) if "x" in e][0]
    assert down["t"] == "a" and (down["x"], down["y"]) == (114, 114)  # small targets are hit dead centre
    big = ref_of(text, "button", "Big")
    out, _ = await call(c, [{"action": "click", "ref": big}])
    assert "screen changed" in out and await s.page.inner_text("#c") == "clicked"


@pytest.mark.asyncio
async def test_clicking_pixels_lands_exactly_and_says_what_was_there(env):
    m, s, c, media = env
    await s.page.evaluate("window.log=[]")
    out, _ = await call(c, [{"action": "click", "x": 777, "y": 333}])  # on the canvas: nothing clickable
    down = [e for e in await log(s) if "x" in e][0]
    assert (down["x"], down["y"]) == (777, 333) and down["t"] == "cv"
    assert "not on anything clickable" in out
    out, _ = await call(c, [{"action": "click", "x": 114, "y": 114}])
    assert 'button "A"' in out and "not on anything" not in out
    bad, _ = await call(c, [{"action": "click", "x": 5000, "y": 10}])
    assert "outside the 1280x720 screen" in bad and "✗" in bad


@pytest.mark.asyncio
async def test_a_covered_target_is_reported_not_clicked(env):
    m, s, c, media = env
    text, _ = await call(c, [{"action": "screenshot"}])
    d = ref_of(text, "button", "Covered")
    await s.page.evaluate("window.log=[]")
    out, _ = await call(c, [{"action": "click", "ref": d}])
    assert "✗" in out and "covered by" in out and "div#cover" in out
    assert [e for e in await log(s) if "x" in e] == []  # nothing was clicked


@pytest.mark.asyncio
async def test_typing_needs_a_focused_field_and_keeps_passwords_out_of_the_model(env):
    m, s, c, media = env
    text, _ = await call(c, [{"action": "screenshot"}])
    name, pw = ref_of(text, "textbox", "Your name"), ref_of(text, "textbox", "Password")
    out, _ = await call(c, [{"action": "type", "text": "nobody listening"}])
    assert "no text field is focused" in out and await s.page.input_value("#name") == ""
    out, _ = await call(c, [{"action": "type", "ref": name, "text": "Ada Lovelace"}])
    assert "✓" in out and await s.page.input_value("#name") == "Ada Lovelace"
    await call(c, [{"action": "type", "ref": name, "text": "Grace"}])
    assert await s.page.input_value("#name") == "Grace"  # replaced, not appended
    out, _ = await call(c, [{"action": "type", "ref": pw, "text": "hunter2"}])
    assert "only allowed from a stored secret" in out and await s.page.input_value("#pw") == ""
    get_secret_store().put("u", "site_pw", "s3cret-value")
    out, raw = await call(c, [{"action": "type", "ref": pw, "secret": "site_pw", "submit": False}])
    assert "from a stored secret" in out and "s3cret-value" not in json.dumps(raw)
    assert await s.page.input_value("#pw") == "s3cret-value"
    out, _ = await call(c, [{"action": "type", "ref": pw, "secret": "missing"}])
    assert "no stored secret" in out


@pytest.mark.asyncio
async def test_a_click_that_did_nothing_is_called_out(env):
    m, s, c, media = env
    text, _ = await call(c, [{"action": "screenshot"}])
    out, _ = await call(c, [{"action": "click", "ref": ref_of(text, "button", "Nothing")}])
    assert "NOTHING CHANGED" in out
    out, _ = await call(c, [{"action": "click", "ref": ref_of(text, "button", "Change")}])
    assert "screen changed" in out
    # three useless steps in a row and the model is told to change approach
    for _ in range(3):
        out, _ = await call(c, [{"action": "click", "ref": ref_of(text, "button", "Nothing")}])
    assert "no progress" in out


@pytest.mark.asyncio
async def test_a_batch_stops_when_the_page_moves(env, server):
    m, s, c, media = env
    text, _ = await call(c, [{"action": "screenshot"}])
    go = ref_of(text, "link", "Go about")
    out, raw = await call(c, [{"action": "click", "ref": go}, {"action": "click", "x": 10, "y": 10}, {"action": "wait", "seconds": 0.2}])
    assert "later action(s) not run" in out and "/about" in out and "We sell shoes" in out
    assert "1. ✓" in out and "2." not in out.split("\n\n")[0].replace("later action(s)", "")  # the second click never ran


@pytest.mark.asyncio
async def test_scroll_zoom_and_bad_input(env):
    m, s, c, media = env
    out, _ = await call(c, [{"action": "scroll", "direction": "down", "amount": 500}])
    assert "now at 500px" in out
    out, _ = await call(c, [{"action": "scroll", "direction": "down", "amount": 4000}, {"action": "scroll", "direction": "down", "amount": 4000}])
    assert "did not move" in out  # the end of the page is said, not guessed
    _, raw = await call(c, [{"action": "zoom", "x": 90, "y": 90, "w": 120, "h": 60}])
    img = Image.open(io.BytesIO(media.read("u", raw["attachments"][0]["id"])))
    assert img.size[0] > 400 and "a zoomed view" in raw["inject_message"]  # the small area, enlarged
    for bad in ([], [{"action": "dance"}], [{"action": "click"}], [{"action": "click", "x": 5}], [{"action": "type", "text": "a", "secret": "b"}], [{"action": "key", "key": "$$$"}], [{"action": "wait"}] * 9):
        with pytest.raises(ToolError) as e:
            await cu.computer.handler({"actions": bad}, c.next("bad"))
        assert e.value.error_type == INVALID_ARGS


@pytest.mark.asyncio
async def test_the_pointer_moves_like_a_person_but_lands_exactly(tmp_path, server):
    configure_media_store(str(tmp_path / "media"))
    m = configure_browser(mkcfg(allow_private=True, frames_dir=str(tmp_path / "f"), profiles_dir=str(tmp_path / "p"), humanize=True))
    if not m.available():
        pytest.skip("playwright not installed")
    try:
        c = Ctx()
        s = await m.get_session(c.ctx)
        await s.page.goto(server + "/grid")
        await s.page.evaluate("window.log=[];window.moves=0")
        await call(c, [{"action": "click", "x": 777, "y": 333}])
        entries = await log(s)
        down = [e for e in entries if "x" in e][0]
        up = [e for e in entries if e.get("up")][0]
        assert (down["x"], down["y"]) == (777, 333)  # human-like never means inaccurate
        assert await s.page.evaluate("window.moves") >= 5  # it travelled there; it did not teleport
        assert 35 <= up["at"] - down["at"] <= 400  # and held the button a human moment
    finally:
        await m.close_all()
