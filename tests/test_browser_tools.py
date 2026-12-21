"""browser_* tools against a real headless Chromium and a local web server.

Skipped automatically when Playwright or its Chromium is not installed.
"""
import asyncio
import base64
import os
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest
import pytest_asyncio

pw = pytest.importorskip("playwright.async_api")

from astra.tools.browser_tools import browser as bt  # noqa: E402
from astra.tools.browser_tools.manager import BrowserConfig, BrowserManager, check_url, configure_browser  # noqa: E402
from astra.tools.core import DENIED, NOT_FOUND, ToolContext, ToolError  # noqa: E402
from astra.tools.browser_tools.manager import chrome_user_agent  # noqa: E402,F401

def mkcfg(**kw):
    """BrowserConfig for tests. ASTRA_TEST_ENGINE=patchright (and ASTRA_TEST_EXE) runs the whole suite on that engine."""
    kw.setdefault("engine", os.environ.get("ASTRA_TEST_ENGINE", "auto"))
    if os.environ.get("ASTRA_TEST_EXE"):
        kw.setdefault("executable_path", os.environ["ASTRA_TEST_EXE"])
    return BrowserConfig(**kw)


PAGES = {
    "/": """<html><title>Home</title><body><h1>Shop</h1>
      <a href="/about">About us</a>
      <form action="/search"><input name="q" placeholder="Search products"><button>Go</button></form>
      <input type="password" aria-label="Password">
      <select aria-label="Size"><option>Small</option><option>Large</option></select>
      <a href="/popup" target="_blank">Open popup</a></body></html>""",
    "/about": "<html><title>About</title><body><p>We sell shoes.</p><a href='/'>Home</a></body></html>",
    "/search": "<html><title>Results</title><body><p>Results for search</p></body></html>",
    "/captcha": "<html><title>Checking</title><body><h1>One more step</h1><p>Please verify you are human to continue.</p></body></html>",
    "/anim": "<html><title>Anim</title><body style='margin:0'><canvas id=c width=900 height=500></canvas><script>const x=document.getElementById('c').getContext('2d');let t=0;(function f(){t++;x.fillStyle='hsl('+(t*4%360)+',70%,50%)';x.fillRect(0,0,900,500);x.fillStyle='#fff';x.font='80px sans-serif';x.fillText(String(t),60+(t*7%600),250);requestAnimationFrame(f)})()</script></body></html>",
    "/press": "<html><title>Press</title><body style='margin:0'><button id=b style='position:fixed;left:100px;top:100px;width:200px;height:100px' onclick=\"document.getElementById('n').textContent=String(++window.c)\">Press</button><div id=n>0</div><script>window.c=0</script></body></html>",
    "/popup": "<html><title>Popup</title><body><p>I am the popup</p></body></html>",
}


class _H(BaseHTTPRequestHandler):
    def do_GET(self):
        path = self.path.split("?")[0]
        if path == "/redirect-private":
            self.send_response(302)
            self.send_header("Location", "http://169.254.169.254/latest/meta-data/")
            self.end_headers()
            return
        if path == "/headers":  # what the site sees: request headers and the page's own view of the browser
            hdrs = "\n".join(f"{k}: {v}" for k, v in self.headers.items())
            html = f"<html><title>Headers</title><body><pre id=h>{hdrs}</pre></body></html>"
            return self._html(html)
        if path == "/set-cookie":
            self.send_response(200)
            self.send_header("Set-Cookie", "sid=abc123; Path=/; Max-Age=3600")
            self.send_header("Content-Type", "text/html")
            self.end_headers()
            self.wfile.write(b"<html><title>Set</title><body>cookie set</body></html>")
            return
        if path == "/whoami":
            return self._html(f"<html><title>Who</title><body>cookie: {self.headers.get('Cookie', 'none')}</body></html>")
        body = PAGES.get(path)
        if body is None:
            self.send_response(404)
            self.end_headers()
            return
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.end_headers()
        self.wfile.write(body.encode())
        self.last_query = self.path

    def _html(self, html):
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.end_headers()
        self.wfile.write(html.encode())

    def log_message(self, *a):
        pass


@pytest.fixture(scope="module")
def server():
    srv = ThreadingHTTPServer(("127.0.0.1", 0), _H)
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    yield f"http://127.0.0.1:{srv.server_address[1]}"
    srv.shutdown()


@pytest_asyncio.fixture
async def mgr(tmp_path):
    m = configure_browser(mkcfg(allow_private=True, frames_dir=str(tmp_path / "frames"), max_fps=20))
    if not m.available():
        pytest.skip("playwright not installed")
    yield m
    await m.close_all()


class Ctx:
    """A ToolContext that records what the tool streams."""

    def __init__(self, session_id="s1", call_id="c1"):
        self.frames = []

        async def emit(stream, data):
            self.frames.append((stream, json.loads(data)))

        self.ctx = ToolContext(tool_name="t", call_id=call_id, session_id=session_id, user="u", emit=emit)

    def next(self, call_id):
        self.ctx.call_id = call_id
        self.frames.clear()
        return self.ctx


def _ref(snapshot: str, role: str, name: str) -> str:
    for line in snapshot.splitlines():
        if line.startswith(f'- {role} "{name}"'):
            return line.split("[ref=")[1].split("]")[0]
    raise AssertionError(f"{role} {name!r} not in:\n{snapshot}")


async def _launch(mgr):
    try:
        await mgr._ensure_browser()
    except ToolError as exc:
        pytest.skip(f"chromium unavailable: {exc.message}")


@pytest.mark.asyncio
async def test_navigate_snapshot_click_type_and_frames(mgr, server, tmp_path):
    await _launch(mgr)
    c = Ctx()
    snap = await bt.browser_navigate.handler({"url": server + "/"}, c.next("n1"))
    assert "Page: Home" in snap and "Shop" in snap
    assert 'link "About us"' in snap and "[ref=e1]" in snap

    # live frames carry the call id and a final full frame; the last one is kept on disk
    assert c.frames and all(s == "browser_frame" for s, _ in c.frames)
    last = c.frames[-1][1]
    assert last["final"] is True and last["call_id"] == "n1" and last["label"].startswith("Opening")
    assert base64.b64decode(last["image"])[:2] == b"\xff\xd8"  # JPEG
    assert mgr.read_frame("s1", "n1")[:2] == b"\xff\xd8"
    assert mgr.read_frame("s1", "nope") is None

    snap = await bt.browser_click.handler({"ref": _ref(snap, "link", "About us")}, c.next("n2"))
    assert "Page: About" in snap and "We sell shoes" in snap

    snap = await bt.browser_click.handler({"ref": _ref(snap, "link", "Home")}, c.next("n3"))
    box = _ref(snap, "textbox", "Search products")
    snap = await bt.browser_type.handler({"ref": box, "text": "red shoes", "submit": True}, c.next("n4"))
    assert "Results for search" in snap and "q=red+shoes" in snap

    # the same session (and tab) is reused by later calls
    assert len(mgr._sessions) == 1


@pytest.mark.asyncio
async def test_stale_ref_and_password_and_select(mgr, server):
    await _launch(mgr)
    c = Ctx()
    snap = await bt.browser_navigate.handler({"url": server + "/"}, c.next("a"))
    with pytest.raises(ToolError) as e:
        await bt.browser_click.handler({"ref": "e99"}, c.next("b"))
    assert e.value.error_type == NOT_FOUND and "snapshot" in (e.value.hint or "")
    with pytest.raises(ToolError) as e:
        await bt.browser_click.handler({"ref": "not-a-ref"}, c.next("b2"))

    with pytest.raises(ToolError) as e:
        await bt.browser_type.handler({"ref": _ref(snap, "textbox", "Password"), "text": "hunter2"}, c.next("c"))
    assert e.value.error_type == DENIED
    assert c.frames and c.frames[-1][1]["final"]  # a failed call still shows the page

    out = await bt.browser_select_option.handler({"ref": _ref(snap, "combobox", "Size"), "value": "Large"}, c.next("d"))
    assert "Selected 'Large'" in out
    out = await bt.browser_scroll.handler({"direction": "bottom"}, c.next("e"))
    assert "Scrolled bottom" in out
    out = await bt.browser_wait.handler({"seconds": 0.5, "text": "Shop"}, c.next("f"))
    assert "Found 'Shop'" in out


@pytest.mark.asyncio
async def test_secret_is_typed_without_the_model_seeing_it(mgr, server):
    from astra.ui_store import get_secret_store

    await _launch(mgr)
    get_secret_store().put("u", "shop_password", "s3cr3t-value")
    c = Ctx()
    snap = await bt.browser_navigate.handler({"url": server + "/"}, c.next("a"))
    box = _ref(snap, "textbox", "Search products")
    pw = _ref(snap, "textbox", "Password")
    # a missing secret is a clear, fixable error
    with pytest.raises(ToolError) as e:
        await bt.browser_type.handler({"ref": pw, "secret": "nope"}, c.next("b"))
    assert e.value.error_type == NOT_FOUND and "secret field" in (e.value.hint or "")
    with pytest.raises(ToolError):
        await bt.browser_type.handler({"ref": pw}, c.next("b2"))  # neither text nor secret
    out = await bt.browser_type.handler({"ref": pw, "secret": "shop_password"}, c.next("c"))
    assert "stored secret" in out and "s3cr3t-value" not in out
    # the value really went into the page ...
    page = mgr._sessions["s1"].page
    assert await page.evaluate("document.querySelector('[aria-label=Password]').value") == "s3cr3t-value"
    # ... and is in nothing the model is given, nor in what the UI traces
    out = await bt.browser_type.handler({"ref": box, "secret": "shop_password"}, c.next("d"))
    assert "s3cr3t-value" not in out and "filled from a secret" in out
    assert all("s3cr3t-value" not in json.dumps(f) for _, f in c.frames)  # frames are images, not text


@pytest.mark.asyncio
async def test_popup_is_followed_and_back(mgr, server):
    await _launch(mgr)
    c = Ctx()
    snap = await bt.browser_navigate.handler({"url": server + "/"}, c.next("a"))
    out = await bt.browser_click.handler({"ref": _ref(snap, "link", "Open popup")}, c.next("b"))
    await asyncio.sleep(0.5)
    out = await bt.browser_snapshot.handler({}, c.next("c"))
    assert "I am the popup" in out


@pytest.mark.asyncio
async def test_url_guard(tmp_path, server):
    await check_url("https://example.com", False)
    for bad in ("file:///etc/passwd", "ftp://x.test", "http://169.254.169.254/latest", "http://[::ffff:169.254.169.254]/"):
        with pytest.raises(ToolError) as e:
            await check_url(bad, True)  # even when private networks are allowed
        assert e.value.error_type == DENIED
    for private in ("http://127.0.0.1:9", "http://localhost:8000", "http://10.1.2.3/", "http://192.168.0.5", "http://[::1]/"):
        with pytest.raises(ToolError):
            await check_url(private, False)
        await check_url(private, True)


@pytest.mark.asyncio
async def test_private_blocked_by_default_and_redirect_guard(tmp_path, server):
    m = configure_browser(mkcfg(allow_private=False, frames_dir=str(tmp_path / "f")))
    if not m.available():
        pytest.skip("playwright not installed")
    try:
        c = Ctx()
        with pytest.raises(ToolError) as e:
            await bt.browser_navigate.handler({"url": server + "/"}, c.next("a"))
        assert e.value.error_type == DENIED
    finally:
        await m.close_all()


@pytest.mark.asyncio
async def test_redirect_into_metadata_is_refused(mgr, server):
    await _launch(mgr)  # allow_private=True, but metadata is never allowed
    c = Ctx()
    with pytest.raises(ToolError) as e:
        await bt.browser_navigate.handler({"url": server + "/redirect-private"}, c.next("a"))
    assert e.value.error_type == DENIED


@pytest.mark.asyncio
async def test_user_takeover_and_close(mgr, server):
    await _launch(mgr)
    c = Ctx()
    snap = await bt.browser_navigate.handler({"url": server + "/"}, c.next("a"))
    out = await mgr.user_input("s1", "u", "refresh")
    assert out["url"].startswith(server) and base64.b64decode(out["image"])[:2] == b"\xff\xd8"
    out = await mgr.user_input("s1", "u", "click", x=0.5, y=0.5)
    out = await mgr.user_input("s1", "u", "key", key="Tab")
    out = await mgr.user_input("s1", "u", "scroll", dy=100)
    with pytest.raises(ToolError) as e:
        await mgr.user_input("other", "u", "refresh")
    assert e.value.error_type == NOT_FOUND
    with pytest.raises(ToolError):
        await mgr.user_input("s1", "someone-else", "refresh")
    assert await bt.browser_close.handler({}, c.next("z")) == "Browser closed"
    assert await bt.browser_close.handler({}, c.next("z2")) == "No browser was open"


@pytest.mark.asyncio
async def test_session_cap_evicts_idle(tmp_path, server):
    m = configure_browser(mkcfg(allow_private=True, max_sessions=2, frames_dir=str(tmp_path / "f")))
    if not m.available():
        pytest.skip("playwright not installed")
    try:
        for sid in ("s1", "s2", "s3"):
            c = Ctx(session_id=sid)
            await bt.browser_navigate.handler({"url": server + "/about"}, c.next("x"))
        assert set(m._sessions) == {"s2", "s3"}  # least recently used went
    except ToolError as exc:
        if exc.error_type == "unavailable":
            pytest.skip(exc.message)
        raise
    finally:
        await m.close_all()


def test_tools_register_and_gate(tmp_path):
    from astra.tools import ToolRegistry, load_tools

    configure_browser(mkcfg(enabled=True, frames_dir=str(tmp_path)))
    reg = ToolRegistry()
    load_tools(reg, str(__import__("pathlib").Path(__import__("astra").__file__).parent / "tools"))
    names = set(reg.tools)
    assert {"browser_navigate", "browser_snapshot", "browser_click", "browser_type", "browser_press_key", "browser_scroll", "browser_select_option", "browser_back", "browser_wait", "browser_close"} <= names
    schema = reg.tools["browser_type"].parameters
    assert schema["required"] == ["ref"] and "secret" in schema["properties"] and schema["properties"]["submit"]["type"] == "boolean"
    assert "ctx" not in schema["properties"]
    assert reg.tools["browser_scroll"].parameters["properties"]["direction"]["enum"] == ["down", "up", "top", "bottom"]

    configure_browser(mkcfg(enabled=False, frames_dir=str(tmp_path)))
    assert reg.tools["browser_navigate"].available() is False  # ASTRA_BROWSER=0 hides the tools


@pytest.mark.asyncio
async def test_looks_like_an_ordinary_chrome(mgr, server):
    await _launch(mgr)
    c = Ctx()
    snap = await bt.browser_navigate.handler({"url": server + "/headers"}, c.next("a"))
    page = mgr._sessions["s1"].page
    sent = await page.inner_text("#h")
    assert "headlesschrome" not in sent.lower(), sent  # not in User-Agent, nor in the sec-ch-ua client hints
    seen = await page.evaluate("() => ({ wd: navigator.webdriver, plugins: navigator.plugins.length, chrome: typeof window.chrome, ua: navigator.userAgent })")
    assert seen["wd"] is False and seen["plugins"] > 0 and seen["chrome"] == "object" and "Headless" not in seen["ua"]


@pytest.mark.asyncio
async def test_sign_in_survives_a_new_browser(tmp_path, server):
    cfg = dict(allow_private=True, frames_dir=str(tmp_path / "f"), profiles_dir=str(tmp_path / "profiles"))
    m = configure_browser(mkcfg(**cfg))
    if not m.available():
        pytest.skip("playwright not installed")
    try:
        c = Ctx()
        await bt.browser_navigate.handler({"url": server + "/set-cookie"}, c.next("a"))
        await m.close_session("s1")  # saves the user's cookies
        state_file = tmp_path / "profiles" / "u.json"
        assert state_file.exists() and (state_file.stat().st_mode & 0o077) == 0  # owner-only
        await m.close_all()

        m2 = configure_browser(mkcfg(**cfg))  # "restart the server"
        c2 = Ctx(session_id="another-chat")
        out = await bt.browser_navigate.handler({"url": server + "/whoami"}, c2.next("b"))
        assert "sid=abc123" in out  # another chat, same user: still signed in
        assert await m2.forget_user("u") and not state_file.exists()
        await m2.close_all()
        m3 = configure_browser(mkcfg(**cfg))
        out = await bt.browser_navigate.handler({"url": server + "/whoami"}, Ctx(session_id="third").next("c"))
        assert "cookie: none" in out
        await m3.close_all()
    except ToolError as exc:
        if exc.error_type == "unavailable":
            pytest.skip(exc.message)
        raise


@pytest.mark.asyncio
async def test_human_checks_are_noticed_and_handed_off(mgr, server):
    await _launch(mgr)
    c = Ctx()
    out = await bt.browser_navigate.handler({"url": server + "/captcha"}, c.next("a"))
    assert "NEEDS A HUMAN" in out and "browser_handoff" in out
    assert c.frames[-1][1]["needs_human"] and "human" in c.frames[-1][1]["needs_human"]
    out = await bt.browser_navigate.handler({"url": server + "/about"}, c.next("b"))
    assert "NEEDS A HUMAN" not in out and c.frames[-1][1]["needs_human"] is None  # cleared once the page is fine

    msg = await bt.browser_handoff.handler({"reason": "Approve the sign-in on your phone"}, c.next("c"))
    assert "wait" in msg.lower()
    last = c.frames[-1][1]
    assert last["needs_human"] == "Approve the sign-in on your phone" and last["label"].startswith("Needs you")
    # the person acts; the answer carries the page's state (and clears the flag if it is fine)
    taken = await mgr.user_input("s1", "u", "refresh")
    assert taken["needs_human"] is None


@pytest.mark.asyncio
async def test_attach_to_a_running_chrome_and_leave_it_running(tmp_path, server):
    import shutil, socket, subprocess, time, urllib.request

    exe = next(iter(sorted((__import__("pathlib").Path("/opt/pw-browsers")).glob("chromium-*/chrome-linux64/chrome"))), None) or shutil.which("chromium") or shutil.which("google-chrome")
    if not exe:
        pytest.skip("no chrome binary to attach to")
    sock = socket.socket(); sock.bind(("127.0.0.1", 0)); port = sock.getsockname()[1]; sock.close()
    proc = subprocess.Popen([str(exe), "--headless=new", f"--remote-debugging-port={port}", f"--user-data-dir={tmp_path/'p'}", "--no-sandbox", "--disable-dev-shm-usage", "about:blank"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        for _ in range(60):
            try:
                urllib.request.urlopen(f"http://127.0.0.1:{port}/json/version", timeout=1).read()
                break
            except Exception:
                time.sleep(0.25)
        m = configure_browser(mkcfg(allow_private=True, frames_dir=str(tmp_path / "f"), cdp_url=f"http://127.0.0.1:{port}"))
        c = Ctx()
        out = await bt.browser_navigate.handler({"url": server + "/about"}, c.next("a"))
        assert "We sell shoes" in out and c.frames[-1][1]["final"]
        assert m._sessions["s1"].owns_context is False and m.status()["attached"] is True
        await m.close_all()
        assert b"Browser" in urllib.request.urlopen(f"http://127.0.0.1:{port}/json/version", timeout=2).read()  # still running
    finally:
        proc.terminate()
