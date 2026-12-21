"""The live view: continuous frames while a page changes (a video, an animation), at a rate that looks smooth,
and the virtual display for headed Chrome. Skipped when Playwright / Chromium / ffmpeg / Xvfb is missing."""
import asyncio
import shutil
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest
import pytest_asyncio

pytest.importorskip("playwright.async_api")

from astra.tools.browser_tools.manager import BrowserConfig, configure_browser  # noqa: E402
from astra.tools.core import ToolContext, ToolError  # noqa: E402

CTX = ToolContext(tool_name="t", call_id="c", session_id="s1", user="u", emit=None)


@pytest.fixture(scope="module")
def video(tmp_path_factory):
    """A real 8-second test video (moving test pattern with a running clock) to play in the browser."""
    if not shutil.which("ffmpeg"):
        pytest.skip("ffmpeg not available")
    path = tmp_path_factory.mktemp("v") / "clip.webm"
    r = subprocess.run(
        ["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=30", "-t", "8", "-c:v", "libvpx", "-b:v", "600k", "-an", str(path)],
        capture_output=True,
    )
    if r.returncode != 0 or not path.exists():
        pytest.skip("ffmpeg cannot encode webm here")
    return path.read_bytes()


@pytest.fixture(scope="module")
def site(video):
    class H(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path == "/clip.webm":
                self.send_response(200)
                self.send_header("Content-Type", "video/webm")
                self.send_header("Content-Length", str(len(video)))
                self.end_headers()
                self.wfile.write(video)
                return
            html = "<html><title>Player</title><body style='margin:0;background:#000'><video id=v src=/clip.webm muted loop autoplay playsinline style='width:100%'></video></body></html>"
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.end_headers()
            self.wfile.write(html.encode())

        def log_message(self, *a):
            pass

    srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{srv.server_address[1]}"
    srv.shutdown()


@pytest_asyncio.fixture
async def mgr(tmp_path):
    m = configure_browser(BrowserConfig(allow_private=True, frames_dir=str(tmp_path / "f"), profiles_dir=str(tmp_path / "p")))
    yield m
    await m.close_all()


async def _open(mgr, url):
    try:
        s = await mgr.get_session(CTX)
    except ToolError as exc:
        pytest.skip(exc.message)
    await s.page.goto(url)
    return s


@pytest.mark.asyncio
async def test_a_playing_video_streams_smoothly(mgr, site):
    s = await _open(mgr, site + "/")
    await s.page.evaluate("document.getElementById('v').play()")
    await asyncio.sleep(0.5)
    async with s.watch() as q:
        got, seen, t0 = 0, set(), time.monotonic()
        while time.monotonic() - t0 < 3:
            try:
                raw = await asyncio.wait_for(q.get(), 1.0)
            except asyncio.TimeoutError:
                break
            assert raw[:2] == b"\xff\xd8"
            got += 1
            seen.add(hash(raw))
        secs = time.monotonic() - t0
    fps = got / secs
    print(f"\nlive video stream: {got} frames in {secs:.1f}s = {fps:.1f} fps, {len(seen)} distinct")
    assert fps >= 10, f"only {fps:.1f} fps"  # the old view sent ~3 fps while a tool was running and nothing in between
    assert fps <= mgr.cfg.stream_fps + 2  # and it respects the cap
    assert len(seen) >= got * 0.8  # real new pictures, not the same frame repeated


@pytest.mark.asyncio
async def test_a_slow_watcher_skips_frames_instead_of_lagging(mgr, site):
    s = await _open(mgr, site + "/")
    await s.page.evaluate("document.getElementById('v').play()")
    async with s.watch() as q:
        await asyncio.sleep(2.0)  # never reads
        assert q.qsize() <= 2  # bounded: it holds only the newest frames
    assert not s._subs  # and the subscription is gone when the viewer leaves


@pytest.mark.asyncio
async def test_headed_chrome_on_a_virtual_display(tmp_path, site):
    if not shutil.which("Xvfb"):
        pytest.skip("Xvfb not installed")
    import os

    if os.environ.get("DISPLAY"):
        pytest.skip("a real display exists; this tests the no-display case")
    m = configure_browser(BrowserConfig(headless=False, allow_private=True, frames_dir=str(tmp_path / "f"), profiles_dir=str(tmp_path / "p")))
    try:
        s = await _open(m, site + "/")
        seen = await s.page.evaluate("() => ({ wd: navigator.webdriver, ua: navigator.userAgent, plugins: navigator.plugins.length, chrome: typeof window.chrome, screenW: screen.width, headless: /Headless/.test(navigator.userAgent) })")
        assert m._display and m._display.startswith(":")  # it started its own display
        assert seen["wd"] is False and not seen["headless"] and seen["plugins"] > 0 and seen["chrome"] == "object"
        await s.page.evaluate("document.getElementById('v').play()")
        await asyncio.sleep(0.5)
        async with s.watch() as q:
            n, t0 = 0, time.monotonic()
            while time.monotonic() - t0 < 2:
                try:
                    await asyncio.wait_for(q.get(), 1.0)
                    n += 1
                except asyncio.TimeoutError:
                    break
        assert n / 2 >= 8  # streaming works the same when headed
        display = m._xvfb
    finally:
        await m.close_all()
    assert display.returncode is not None  # the virtual display is shut down with the browser
