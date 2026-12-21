"""deploy/browser-vm/entrypoint.sh run natively (no Docker): a virtual screen with a headed Chrome on it and its
debugging port, then the Astra browser tools attach to it and stream its picture. Skipped without Xvfb / Chromium."""
import asyncio
import os
import pathlib
import shutil
import signal
import socket
import subprocess
import time
import urllib.request

import pytest

pytest.importorskip("playwright.async_api")
from astra.tools.browser_tools.manager import BrowserConfig, configure_browser  # noqa: E402
from astra.tools.core import ToolContext  # noqa: E402

SCRIPT = pathlib.Path(__file__).resolve().parents[1] / "deploy" / "browser-vm" / "entrypoint.sh"
CHROME = next(iter(sorted(pathlib.Path("/opt/pw-browsers").glob("chromium-*/chrome-linux64/chrome"))), None) or shutil.which("chromium") or shutil.which("google-chrome")


def _free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


@pytest.mark.skipif(not (shutil.which("Xvfb") and CHROME), reason="needs Xvfb and a Chrome/Chromium binary")
@pytest.mark.asyncio
async def test_the_browser_desktop_runs_and_astra_attaches_to_it(tmp_path):
    port = _free_port()
    env = {**os.environ, "CHROME_BIN": str(CHROME), "PROFILE_DIR": str(tmp_path / "profile"), "CDP_PORT": str(port), "CDP_PUBLIC": "0", "DISPLAY_NUM": str(80 + port % 100),
           "CHROME_FLAGS": "--no-sandbox --disable-gpu"}
    env.pop("DISPLAY", None)
    proc = subprocess.Popen(["bash", str(SCRIPT)], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, start_new_session=True)
    m = None
    try:
        for _ in range(100):
            try:
                info = urllib.request.urlopen(f"http://127.0.0.1:{port}/json/version", timeout=1).read()
                break
            except Exception:
                if proc.poll() is not None:
                    pytest.fail("entrypoint exited: " + proc.stderr.read().decode()[:400])
                time.sleep(0.2)
        else:
            pytest.fail("Chrome's debugging port never opened")
        assert b"webSocketDebuggerUrl" in info
        assert b"HeadlessChrome" not in info  # a headed Chrome, as a person would run it

        m = configure_browser(BrowserConfig(allow_private=True, frames_dir=str(tmp_path / "f"), cdp_url=f"http://127.0.0.1:{port}"))
        s = await m.get_session(ToolContext(tool_name="t", call_id="c", session_id="vm", user="u", emit=None))
        await s.page.set_content("<body style='margin:0'><canvas id=c width=800 height=450></canvas><script>const x=document.getElementById('c').getContext('2d');let t=0;(function f(){x.fillStyle='hsl('+(t++*5%360)+',70%,50%)';x.fillRect(0,0,800,450);requestAnimationFrame(f)})()</script></body>")
        seen = await s.page.evaluate("() => ({ wd: navigator.webdriver, ua: navigator.userAgent, plugins: navigator.plugins.length })")
        assert "Headless" not in seen["ua"] and seen["plugins"] > 0
        async with s.watch() as q:
            n, t0 = 0, time.monotonic()
            while time.monotonic() - t0 < 2:
                try:
                    await asyncio.wait_for(q.get(), 1.0)
                    n += 1
                except asyncio.TimeoutError:
                    break
        assert n / 2 >= 8, f"{n / 2:.1f} fps"
        assert (tmp_path / "profile").exists() and any((tmp_path / "profile").iterdir())  # the sign-in profile lives on disk
    finally:
        if m:
            await m.close_all()
        try:
            os.killpg(proc.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        proc.wait(timeout=10)
