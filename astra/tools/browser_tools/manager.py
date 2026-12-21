# astra/tools/browser_tools/manager.py
"""Browser sessions for the ``browser_*`` tools.

One shared headless Chromium process (launched lazily) and, inside it, one
isolated browser *context* per chat session — separate cookies, tabs and
storage — kept alive between turns so "now click the second result" works.

What it gives the rest of the app
  * **Live view.**  While a browser tool call runs, Chromium's CDP screencast
    is throttled and pushed through ``ctx.emit("browser_frame", <json>)``
    (the API forwards it as the ``tool_output`` SSE event).  Every call also
    ends with one full-quality screenshot, so a card always has a last frame,
    and that frame is kept on disk so it survives a page reload.
  * **Element refs.**  ``snapshot()`` lists the interactive elements of the
    page with short refs (``e12``) — the same idea as Playwright MCP's
    accessibility snapshots: the model reads text, not pixels, and acts on a
    ref instead of guessing coordinates.
  * **Safety.**  Only http(s); link-local / cloud-metadata addresses are
    always refused and private networks are refused unless
    ``ASTRA_BROWSER_ALLOW_PRIVATE=1`` — checked on every navigation request
    (redirects and iframes included).  Downloads are off.  Sessions are
    capped and reaped when idle.

Everything is configured through environment variables (see ``BrowserConfig``)
so the tool group works with zero code in ``main.py``.

Playwright is bound to the event loop that first used it.  If the running
loop changes (tests, ``asyncio.run`` per request) the old state is dropped and
rebuilt, rather than failing with "attached to a different loop".
"""

from __future__ import annotations

import asyncio
import base64
import ipaddress
import json
import logging
import os
import platform
import re
import shutil
import socket
import time
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, AsyncIterator, Awaitable, Callable, Dict, List, Optional
from urllib.parse import urlparse

from astra.tools.core import BUSY, DENIED, INVALID_ARGS, NOT_FOUND, TIMEOUT, TOOL_ERROR, UNAVAILABLE, ToolContext, ToolError

logger = logging.getLogger(__name__)

FRAME_STREAM = "browser_frame"  # the ctx.emit() stream name the UI listens for


def _env_bool(name: str, default: bool) -> bool:
    raw = os.environ.get(name)
    if raw is None or raw == "":
        return default
    return raw.strip().lower() not in ("0", "false", "no", "off")


def _env_num(name: str, default: float) -> float:
    try:
        return float(os.environ.get(name, default))
    except ValueError:
        return default


@dataclass
class BrowserConfig:
    enabled: bool = True
    headless: bool = True
    allow_private: bool = False  # may the browser reach localhost / LAN addresses?
    max_sessions: int = 3
    idle_ttl: float = 600.0  # seconds a session may sit unused before it is closed
    viewport_w: int = 1280
    viewport_h: int = 720
    frame_max_width: int = 1280  # live frames are scaled to this; the final frame is full size
    frame_quality: int = 70
    final_quality: int = 70
    max_fps: float = 3.0
    nav_timeout_ms: int = 30_000
    action_timeout_ms: int = 8_000
    max_elements: int = 120
    text_chars: int = 1_800
    frames_dir: str = "astra_browser"  # last frame of each call, so a reload can show it
    frames_keep: int = 60  # per session
    channel: Optional[str] = None  # e.g. "chrome" to use an installed Google Chrome
    executable_path: Optional[str] = None
    # "auto" uses Patchright (a Chromium-only Playwright fork that avoids the Runtime.enable
    # automation tell) when it is installed and launches, otherwise Playwright.
    engine: str = "auto"
    # Look like an ordinary Chrome: new headless mode, no automation flag, no "Headless" in the user agent.
    stealth: bool = True
    # Attach to an already-running Chrome (your own, started with --remote-debugging-port) or to a hosted
    # browser (Browserbase, Steel, Browserless, Hyperbrowser, Anchor …) instead of launching one. Hosted
    # providers are where automatic captcha solving, residential proxies and managed stealth come from.
    cdp_url: Optional[str] = None
    # Cookies and local storage of each user, kept so a sign-in survives new chats and restarts.
    profiles_dir: str = "astra_browser/profiles"
    persist_sessions: bool = True
    # Live view for a watcher (WebSocket): frames per second at most. A playing video needs ~10+ to look smooth.
    humanize: bool = True  # pointer and keyboard behave like a person's (curved moves, natural pauses)
    observe_quality: int = 85  # JPEG quality of the screenshots the model sees
    proxy: Optional[str] = None  # e.g. http://user:pass@host:port; a residential proxy matters more than any browser flag
    stream_fps: float = 30.0
    # With headless off on a Linux machine that has no display, start a virtual one (Xvfb) for the browser.
    xvfb: bool = True

    @classmethod
    def from_env(cls) -> "BrowserConfig":
        return cls(
            enabled=_env_bool("ASTRA_BROWSER", True),
            headless=_env_bool("ASTRA_BROWSER_HEADLESS", True),
            allow_private=_env_bool("ASTRA_BROWSER_ALLOW_PRIVATE", False),
            max_sessions=int(_env_num("ASTRA_BROWSER_MAX_SESSIONS", 3)),
            idle_ttl=_env_num("ASTRA_BROWSER_IDLE_TTL", 600),
            max_fps=_env_num("ASTRA_BROWSER_MAX_FPS", 3),
            frames_dir=os.environ.get("ASTRA_BROWSER_DIR", "astra_browser"),
            channel=os.environ.get("ASTRA_BROWSER_CHANNEL") or None,
            executable_path=os.environ.get("ASTRA_BROWSER_EXECUTABLE") or None,
            engine=os.environ.get("ASTRA_BROWSER_ENGINE", "auto").strip().lower() or "auto",
            stealth=_env_bool("ASTRA_BROWSER_STEALTH", True),
            cdp_url=os.environ.get("ASTRA_BROWSER_CDP_URL") or None,
            profiles_dir=os.environ.get("ASTRA_BROWSER_PROFILES", os.path.join(os.environ.get("ASTRA_BROWSER_DIR", "astra_browser"), "profiles")),
            persist_sessions=_env_bool("ASTRA_BROWSER_PERSIST", True),
            stream_fps=_env_num("ASTRA_BROWSER_STREAM_FPS", 30),
            humanize=_env_bool("ASTRA_BROWSER_HUMANIZE", True),
            proxy=os.environ.get("ASTRA_BROWSER_PROXY") or None,
            xvfb=_env_bool("ASTRA_BROWSER_XVFB", True),
        )


def _module_ok(name: str) -> bool:
    try:
        __import__(name)
        return True
    except Exception:
        return False


def playwright_installed() -> bool:
    return _module_ok("playwright.async_api") or _module_ok("patchright.async_api")


def engine_modules(engine: str) -> List[str]:
    """Which Playwright-compatible packages to try, best first."""
    if engine == "playwright":
        order = ["playwright.async_api"]
    elif engine == "patchright":
        order = ["patchright.async_api", "playwright.async_api"]
    else:
        order = ["patchright.async_api", "playwright.async_api"]
    return [m for m in order if _module_ok(m)]


def chrome_user_agent(version: str) -> str:
    """What a normal desktop Chrome of this version says (the headless build says "HeadlessChrome")."""
    major = (version or "130").split(".")[0]
    system = platform.system()
    os_part = "Windows NT 10.0; Win64; x64" if system == "Windows" else "Macintosh; Intel Mac OS X 10_15_7" if system == "Darwin" else "X11; Linux x86_64"
    return f"Mozilla/5.0 ({os_part}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/{major}.0.0.0 Safari/537.36"


# Where a page says "a person has to do this": captchas, bot walls, and Google's refusal of automated sign-in.
_BLOCK_JS = r"""
() => {
  const text = ((document.body && document.body.innerText) || '').slice(0, 6000).toLowerCase();
  const title = (document.title || '').toLowerCase();
  const url = location.href.toLowerCase();
  const visible = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 60 && r.height > 40 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const frame = Array.from(document.querySelectorAll('iframe')).find((f) => /recaptcha\/(api2|enterprise)\/bframe|hcaptcha\.com\/captcha|challenges\.cloudflare\.com|arkoselabs|funcaptcha|geetest/.test(f.src || '') && visible(f));
  if (frame) return 'a captcha challenge is on the page';
  if (/accounts\.google\.com\/v3\/signin\/rejected|\/sorry\/index/.test(url)) return 'Google refused the sign-in from this browser';
  if (/couldn.t sign you in/.test(text) && /browser or app may not be secure/.test(text)) return 'Google says this browser may not be secure';
  if (/^just a moment|attention required|access denied|are you a robot|pardon our interruption|verify you are human/.test(title)) return 'a bot check ("' + document.title.slice(0, 60) + '")';
  if (/verify you are (a )?human|unusual traffic from your computer|confirm you.re not a robot|complete the security check|press & hold|i.m not a robot/.test(text)) return 'a human-verification step is asking to be completed';
  return null;
}
"""


# ── URL guard ───────────────────────────────────────────────────────

_METADATA_HOSTS = {"metadata.google.internal", "metadata", "instance-data"}


def _ip_verdict(ip: ipaddress._BaseAddress, allow_private: bool) -> Optional[str]:
    """Return a refusal reason, or None if this address is fine."""
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped:
        ip = ip.ipv4_mapped
    if ip.is_link_local:  # 169.254.0.0/16 includes the cloud metadata endpoint
        return "link-local / cloud-metadata addresses are never allowed"
    if allow_private:
        return None
    if ip.is_private or ip.is_loopback or ip.is_reserved or ip.is_unspecified or ip.is_multicast:
        return "private and local network addresses are blocked (set ASTRA_BROWSER_ALLOW_PRIVATE=1 to allow them)"
    return None


async def check_url(url: str, allow_private: bool) -> None:
    """Raise ToolError(DENIED / INVALID_ARGS) unless the browser may open ``url``."""
    try:
        parsed = urlparse(url)
    except ValueError:
        raise ToolError(f"Not a valid URL: {url!r}", error_type=INVALID_ARGS)
    if parsed.scheme == "about" and url in ("about:blank",):
        return
    if parsed.scheme not in ("http", "https"):
        raise ToolError(f"Only http and https URLs can be opened (got {parsed.scheme or 'none'}://).", error_type=DENIED)
    host = (parsed.hostname or "").strip().lower().rstrip(".")
    if not host:
        raise ToolError(f"URL has no host: {url!r}", error_type=INVALID_ARGS)
    if host in _METADATA_HOSTS:
        raise ToolError("That host is not allowed.", error_type=DENIED)
    try:
        literal = ipaddress.ip_address(host)
        addrs: List[Any] = [literal]
    except ValueError:
        if not allow_private and (host == "localhost" or host.endswith(".localhost") or host.endswith(".local") or host.endswith(".internal")):
            raise ToolError("Local hostnames are blocked (set ASTRA_BROWSER_ALLOW_PRIVATE=1 to allow them).", error_type=DENIED)
        try:
            infos = await asyncio.get_running_loop().getaddrinfo(host, None, type=socket.SOCK_STREAM)
        except OSError:
            return  # unresolvable: let the browser report the DNS failure itself
        addrs = []
        for info in infos:
            try:
                addrs.append(ipaddress.ip_address(info[4][0]))
            except ValueError:
                continue
    for ip in addrs:
        why = _ip_verdict(ip, allow_private)
        if why:
            raise ToolError(f"Blocked {host}: {why}.", error_type=DENIED)


# ── page-side scripts ───────────────────────────────────────────────

# Stamps every visible interactive element with data-astra-ref="eN" and
# returns a compact description.  Re-run on every snapshot, so refs are only
# valid until the next one (the tool descriptions say so).
_SNAPSHOT_JS = r"""
(opts) => {
  const SEL = 'a[href],button,input,select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=switch],[role=option],[role=combobox],[role=textbox],[role=searchbox],[contenteditable=""],[contenteditable=true],[onclick],[tabindex]:not([tabindex="-1"])';
  document.querySelectorAll('[data-astra-ref]').forEach((e) => e.removeAttribute('data-astra-ref'));
  const vw = window.innerWidth, vh = window.innerHeight;
  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const nameOf = (el) => {
    let n = el.getAttribute('aria-label');
    if (!n && el.getAttribute('aria-labelledby')) {
      n = el.getAttribute('aria-labelledby').split(/\s+/).map((id) => { const t = document.getElementById(id); return t ? t.textContent : ''; }).join(' ');
    }
    if (!n && el.labels && el.labels.length) n = Array.from(el.labels).map((l) => l.textContent).join(' ');
    if (!n) n = el.getAttribute('placeholder') || el.getAttribute('alt') || el.getAttribute('title');
    if (!n && (el.tagName === 'INPUT') && ['button', 'submit', 'reset'].includes(el.type)) n = el.value;
    if (!n) n = el.innerText || el.textContent;
    if (!n) { const img = el.querySelector('img[alt]'); if (img) n = img.getAttribute('alt'); }
    return clean(n).slice(0, 90);
  };
  const roleOf = (el) => {
    const r = el.getAttribute('role');
    if (r) return r;
    const t = el.tagName.toLowerCase();
    if (t === 'a') return 'link';
    if (t === 'input') return (el.type === 'checkbox' || el.type === 'radio') ? el.type : (['button', 'submit', 'reset', 'image'].includes(el.type) ? 'button' : 'textbox');
    if (t === 'textarea') return 'textbox';
    if (t === 'select') return 'combobox';
    if (t === 'summary') return 'button';
    return t === 'button' ? 'button' : 'generic';
  };
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    const s = getComputedStyle(el);
    return s.visibility !== 'hidden' && s.display !== 'none' && parseFloat(s.opacity) !== 0;
  };
  // What is on screen comes first, so refs (and the numbered boxes in screenshots) cover what the person can see.
  const seen = [];
  for (const el of document.querySelectorAll(SEL)) {
    if (!visible(el)) continue;
    const r = el.getBoundingClientRect();
    seen.push({ el, r, inView: r.bottom > 0 && r.right > 0 && r.top < vh && r.left < vw });
  }
  seen.sort((p, q) => Number(q.inView) - Number(p.inView));
  const total = seen.length;
  const items = [];
  let n = 0;
  for (const { el, r, inView } of seen) {
    if (n >= opts.max) break;
    n++;
    const ref = 'e' + n;
    el.setAttribute('data-astra-ref', ref);
    const extra = [];
    if (el.disabled) extra.push('disabled');
    if (el.checked) extra.push('checked');
    if (el.tagName === 'SELECT') extra.push('options: ' + Array.from(el.options).slice(0, 12).map((o) => clean(o.text)).join(' | '));
    if (('value' in el) && el.tagName !== 'SELECT' && el.type !== 'password' && !el.hasAttribute('data-astra-secret') && !['button', 'submit', 'checkbox', 'radio'].includes(el.type) && el.value) extra.push('value="' + clean(el.value).slice(0, 60) + '"');
    if (el.type === 'password') extra.push('password field');
    if (el.hasAttribute('data-astra-secret')) extra.push('filled from a secret');
    if (el.tagName === 'A' && el.getAttribute('href')) extra.push('href=' + el.getAttribute('href').slice(0, 80));
    items.push({ ref, role: roleOf(el), name: nameOf(el), extra, inView, rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)] });
  }
  const text = clean(document.body ? document.body.innerText : '');
  return { title: document.title || '', url: location.href, items, total, text: text.slice(0, opts.text), textLen: text.length,
           scrollY: Math.round(window.scrollY), scrollMax: Math.max(0, Math.round(document.documentElement.scrollHeight - vh)) };
}
"""


@dataclass
class _Frame:
    image_b64: str
    width: int
    height: int


class BrowserSession:
    """One chat session's browser context.  Tool calls hold ``lock`` (via
    ``action()``) so parallel tool calls from the model run one at a time."""

    def __init__(self, manager: "BrowserManager", key: str, user: Optional[str], context: Any, owns_context: bool = True) -> None:
        self.m = manager
        self._pointer: Any = None
        self.last_click: Optional[tuple] = None  # where the pointer last pressed, drawn on the next screenshot
        self.last_fp: Any = None
        self._subs: set = set()  # watchers of the live stream: one small queue each
        self._last_stream = 0.0
        self.no_save = False  # set when the person asked to forget their sign-ins
        self.owns_context = owns_context  # False when attached to someone else's browser (CDP): never close it
        self.needs_human: Optional[str] = None
        self._my_pages: List[Any] = []
        self._last_saved = 0.0
        self.key = key
        self.user = user
        self.context = context
        self.page: Any = None
        self.lock = asyncio.Lock()
        self.last_used = time.monotonic()
        self.title = ""
        self.label = ""
        self.step = 0
        self._cdp: Any = None
        self._sink: Optional[Callable[[str, bytes], Awaitable[None]]] = None
        self._call_id: Optional[str] = None
        self._last_emit = 0.0
        self._emitting = False
        self._closed = False
        self._tasks: set = set()

    # ── page / screencast plumbing ──
    async def open(self) -> None:
        self.context.on("page", self._on_new_page)
        page = await self.context.new_page()
        self._my_pages.append(page)
        await self._attach(page)

    def _spawn(self, coro: Awaitable[Any]) -> None:
        task = asyncio.ensure_future(coro)
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    def _on_new_page(self, page: Any) -> None:
        # A click that opens a popup / new tab: follow it, like a person would.
        if not self._closed:
            self._spawn(self._attach(page))

    async def _attach(self, page: Any) -> None:
        old = self.page
        if page not in self._my_pages:
            self._my_pages.append(page)
        self.page = page
        page.set_default_timeout(self.m.cfg.action_timeout_ms)
        page.set_default_navigation_timeout(self.m.cfg.nav_timeout_ms)
        page.on("close", lambda *_: self._spawn(self._on_page_closed(page)))
        if old is not None and old is not page:
            await self._stop_screencast()
        await self._start_screencast()

    async def _on_page_closed(self, page: Any) -> None:
        if self._closed or page is not self.page:
            return
        pages = [p for p in self.context.pages if not p.is_closed()]
        if pages:
            await self._attach(pages[-1])
        else:
            await self._attach(await self.context.new_page())

    async def _start_screencast(self) -> None:
        try:
            self._cdp = await self.context.new_cdp_session(self.page)
            self._cdp.on("Page.screencastFrame", self._on_frame)
            await self._cdp.send(
                "Page.startScreencast",
                {"format": "jpeg", "quality": self.m.cfg.frame_quality, "maxWidth": self.m.cfg.frame_max_width, "maxHeight": self.m.cfg.frame_max_width, "everyNthFrame": 1},
            )
        except Exception:
            # Not Chromium, or the page vanished: the final-frame screenshot still works.
            logger.debug("screencast unavailable", exc_info=True)
            self._cdp = None

    async def _stop_screencast(self) -> None:
        cdp, self._cdp = self._cdp, None
        if cdp is not None:
            try:
                await cdp.send("Page.stopScreencast")
                await cdp.detach()
            except Exception:
                pass

    _held = ""
    _flushing = False

    @property
    def pointer(self) -> Any:
        """The pointer and keyboard for the current tab, human-like unless ASTRA_BROWSER_HUMANIZE=0."""
        from astra.tools.browser_tools.humanize import Pointer

        if self._pointer is None:
            self._pointer = Pointer(self.page, humanize=self.m.cfg.humanize)
        self._pointer.rebind(self.page)
        return self._pointer

    @asynccontextmanager
    async def watch(self) -> AsyncIterator["asyncio.Queue[bytes]"]:
        """Subscribe to the page's frames as JPEG bytes, newest wins (a slow watcher skips frames, it never lags behind).
        The current picture is queued first so a new watcher is not looking at a blank."""
        q: "asyncio.Queue[bytes]" = asyncio.Queue(maxsize=2)
        shot = await self.screenshot_b64()
        if shot is not None:
            q.put_nowait(base64.b64decode(shot[0]))
        self._subs.add(q)
        try:
            yield q
        finally:
            self._subs.discard(q)

    def _fan_out(self, b64: str) -> None:
        now = time.monotonic()
        if not b64:
            return
        # Cap the rate, but never lose the last frame of a burst: hold it and send it when the slot opens.
        self._held = b64
        wait = self._last_stream + 1.0 / max(self.m.cfg.stream_fps, 1.0) - now
        if wait > 0:
            if not self._flushing:
                self._flushing = True
                asyncio.get_running_loop().call_later(wait, self._flush)
            return
        self._held, self._last_stream = "", now
        try:
            raw = base64.b64decode(b64)
        except ValueError:
            return
        for q in list(self._subs):
            if q.full():
                try:
                    q.get_nowait()
                except asyncio.QueueEmpty:
                    pass
            q.put_nowait(raw)

    def _flush(self) -> None:
        self._flushing = False
        if self._held:
            self._fan_out(self._held)

    def _on_frame(self, params: Dict[str, Any]) -> None:
        cdp = self._cdp
        if cdp is not None:
            self._spawn(self._ack(cdp, params.get("sessionId")))
        if self._subs:
            self._fan_out(params.get("data", ""))
        now = time.monotonic()
        if self._sink is None or self._emitting or now - self._last_emit < 1.0 / max(self.m.cfg.max_fps, 0.5):
            return  # drop: nobody is watching this call, or we're sending the previous frame
        self._last_emit = now
        meta = params.get("metadata") or {}
        frame = _Frame(params.get("data", ""), int(meta.get("deviceWidth") or 0), int(meta.get("deviceHeight") or 0))
        self._emitting = True
        self._spawn(self._send(frame))

    @staticmethod
    async def _ack(cdp: Any, sid: Any) -> None:
        try:
            await cdp.send("Page.screencastFrameAck", {"sessionId": sid})
        except Exception:
            pass

    async def _send(self, frame: _Frame, final: bool = False) -> None:
        try:
            sink = self._sink
            if sink is None:
                return
            payload = {
                "call_id": self._call_id,
                "image": frame.image_b64,
                "w": frame.width,
                "h": frame.height,
                "url": self.page.url if self.page else "",
                "title": self.title,
                "label": self.label,
                "step": self.step,
                "final": final,
                "needs_human": self.needs_human,
            }
            await sink(FRAME_STREAM, json.dumps(payload).encode())
        except Exception:
            logger.debug("frame emit failed", exc_info=True)
        finally:
            self._emitting = False

    # ── what tools use ──
    @asynccontextmanager
    async def action(self, ctx: ToolContext, label: str) -> AsyncIterator["BrowserSession"]:
        """Serialise the call, point live frames at this call, and always end
        with a full-size frame (also on failure, so the card shows what went wrong)."""
        async with self.lock:
            self.last_used = time.monotonic()
            self._sink, self._call_id, self.label = ctx.emit, ctx.call_id, label
            self.step += 1
            try:
                if self.page is None or self.page.is_closed():
                    await self._attach(await self.context.new_page())
                yield self
            finally:
                try:
                    await self.enforce_policy()
                except ToolError:
                    pass  # the page is blank now; the tool call reports the error itself
                except Exception:
                    logger.debug("policy check failed", exc_info=True)
                try:
                    await self._final_frame()
                except Exception:
                    logger.debug("final frame failed", exc_info=True)
                self._sink = None
                self.last_used = time.monotonic()
                await self.save_state()

    async def _final_frame(self) -> None:
        shot = await self.screenshot_b64()
        if shot is None:
            return
        image, w, h = shot
        self.m.save_frame(self.key, self._call_id, image)
        if self._sink is not None:
            self._emitting = True
            await self._send(_Frame(image, w, h), final=True)

    async def screenshot_b64(self) -> Optional[tuple]:
        if self.page is None or self.page.is_closed():
            return None
        try:
            self.title = (await self.page.title())[:120]
        except Exception:
            pass
        try:
            raw = await self.page.screenshot(type="jpeg", quality=self.m.cfg.final_quality, timeout=5_000)
        except Exception:
            return None
        vw, vh = await self.viewport()
        return base64.b64encode(raw).decode(), vw, vh

    async def viewport(self) -> tuple:
        """The page's size in CSS pixels (our fixed viewport, or the window of an attached browser)."""
        size = self.page.viewport_size if self.page is not None else None
        if size:
            return size["width"], size["height"]
        try:
            return tuple(await self.page.evaluate("() => [window.innerWidth, window.innerHeight]"))
        except Exception:
            return self.m.cfg.viewport_w, self.m.cfg.viewport_h

    async def detect_block(self) -> Optional[str]:
        """Is the page asking for a human (captcha, bot wall, refused sign-in)? Remembers the answer for the card."""
        try:
            self.needs_human = await self.page.evaluate(_BLOCK_JS)
        except Exception:
            self.needs_human = None
        return self.needs_human

    async def save_state(self, force: bool = False) -> None:
        """Keep this user's cookies and local storage so the next browser starts signed in."""
        if self.no_save or not self.owns_context or not self.m.cfg.persist_sessions or not self.user:
            return
        now = time.monotonic()
        if not force and now - self._last_saved < 15:
            return
        self._last_saved = now
        try:
            self.m.write_state(self.user, await self.context.storage_state())
        except Exception:
            logger.debug("could not save browser state", exc_info=True)

    async def settle(self, quiet_ms: int = 350) -> None:
        """After an action: let navigation / XHR finish, but never block for long."""
        page = self.page
        try:
            await page.wait_for_load_state("domcontentloaded", timeout=4_000)
        except Exception:
            pass
        try:
            await page.wait_for_load_state("networkidle", timeout=2_500)
        except Exception:
            pass
        await asyncio.sleep(quiet_ms / 1000)

    async def enforce_policy(self) -> None:
        """If a redirect (or script) carried the page somewhere the URL guard forbids,
        blank it and fail — before any of its content is read or shown."""
        page = self.page
        if page is None or page.is_closed():
            return
        for url in [page.url] + [f.url for f in page.frames if f.url]:
            if url.startswith(("about:", "data:", "blob:", "chrome-error:")):
                continue
            why = await self.m.verdict(url)
            if why:
                try:
                    await page.goto("about:blank")
                except Exception:
                    pass
                raise ToolError(f"The page went to an address that is not allowed, so it was closed. {why}", error_type=DENIED)

    async def snapshot(self, *, text_chars: Optional[int] = None) -> str:
        await self.enforce_policy()
        page = self.page
        data = await page.evaluate(_SNAPSHOT_JS, {"max": self.m.cfg.max_elements, "text": text_chars if text_chars is not None else self.m.cfg.text_chars})
        self.title = (data.get("title") or "")[:120]
        blocked = await self.detect_block()
        lines = [f"Page: {data.get('title') or '(untitled)'}", f"URL: {data.get('url')}"]
        if blocked:
            lines.append(
                f"⚠ NEEDS A HUMAN: {blocked}. Do not retry, reload or look for a way around it. Call browser_handoff so the person "
                "can take over from the live view, then stop and wait for their message."
            )
        if data.get("scrollMax"):
            lines.append(f"Scroll: {data['scrollY']}px of {data['scrollMax']}px")
        items = data.get("items") or []
        if items:
            lines.append("Interactive elements (refs are valid until the next snapshot):")
            for it in items:
                extra = (" [" + "; ".join(it["extra"]) + "]") if it.get("extra") else ""
                off = "" if it.get("inView") else " (off-screen)"
                lines.append(f'- {it["role"]} "{it["name"]}" [ref={it["ref"]}]{extra}{off}')
            if data.get("total", 0) > len(items):
                lines.append(f"... {data['total'] - len(items)} more not listed (scroll down and take a new snapshot).")
        else:
            lines.append("No interactive elements found.")
        if data.get("text"):
            more = " …" if data.get("textLen", 0) > len(data["text"]) else ""
            lines.append("Visible text: " + data["text"] + more)
        return "\n".join(lines)

    def locator(self, ref: str) -> Any:
        if not re.fullmatch(r"e\d{1,5}", ref or ""):
            raise ToolError(f"Invalid ref {ref!r}. Refs look like 'e12' and come from browser_snapshot.", error_type=INVALID_ARGS)
        return self.page.locator(f'[data-astra-ref="{ref}"]').first

    async def close(self) -> None:
        if self._closed:
            return
        await self.save_state(force=True)
        self._closed = True
        self._sink = None
        await self._stop_screencast()
        for t in list(self._tasks):
            t.cancel()
        try:
            if self.owns_context:
                await self.context.close()
            else:  # someone else's browser: close only the tabs we opened
                for p in self._my_pages:
                    if not p.is_closed():
                        await p.close()
        except Exception:
            pass


class BrowserManager:
    def __init__(self, cfg: Optional[BrowserConfig] = None) -> None:
        self.cfg = cfg or BrowserConfig.from_env()
        self._sessions: Dict[str, BrowserSession] = {}
        self._pw: Any = None
        self._browser: Any = None
        self._loop: Optional[asyncio.AbstractEventLoop] = None
        self._start_lock: Optional[asyncio.Lock] = None
        self._reaper: Optional[asyncio.Task] = None
        self._verdicts: Dict[str, tuple] = {}
        self._engine = "playwright"
        self._user_agent: Optional[str] = None
        self._xvfb: Any = None
        self._display: Optional[str] = None

    # ── availability ──
    def available(self) -> bool:
        return self.cfg.enabled and playwright_installed()

    def status(self) -> Dict[str, Any]:
        return {
            "enabled": self.cfg.enabled,
            "installed": playwright_installed(),
            "available": self.available(),
            "active_sessions": len(self._sessions),
            "allow_private": self.cfg.allow_private,
            "viewport": {"w": self.cfg.viewport_w, "h": self.cfg.viewport_h},
            "engine": self._engine,
            "attached": bool(self.cfg.cdp_url),
            "stealth": self.cfg.stealth,
        }

    # ── lifecycle ──
    async def _ensure_browser(self) -> None:
        loop = asyncio.get_running_loop()
        if self._loop is not loop:
            # first use, or a different event loop than the one Playwright was started on
            self._sessions.clear()
            self._pw = self._browser = self._reaper = None
            self._loop = loop
            self._start_lock = asyncio.Lock()
        assert self._start_lock is not None
        async with self._start_lock:
            if self._browser is not None and self._browser.is_connected():
                return
            if not self.available():
                raise ToolError(
                    "Browser tools are not available on this server. Install them with: pip install playwright && playwright install chromium",
                    error_type=UNAVAILABLE,
                )
            errors: List[str] = []
            for module in engine_modules(self.cfg.engine):
                try:
                    pw_mod = __import__(module, fromlist=["async_playwright"])
                    self._pw = await pw_mod.async_playwright().start()
                    self._engine = module.split(".")[0]
                    self._browser = await self._launch(self._pw)
                    break
                except Exception as exc:
                    errors.append(f"{module.split('.')[0]}: {str(exc).splitlines()[0][:160] if str(exc) else exc}")
                    try:
                        if self._pw is not None:
                            await self._pw.stop()
                    except Exception:
                        pass
                    self._pw = self._browser = None
            if self._browser is None:
                raise ToolError(
                    "Could not start the browser: " + " | ".join(errors),
                    error_type=UNAVAILABLE,
                    hint="Run `playwright install chromium` on the server (or set ASTRA_BROWSER_CDP_URL to attach to a running browser).",
                )
            try:
                self._user_agent = chrome_user_agent(self._browser.version)
            except Exception:
                self._user_agent = None
            if self._reaper is None or self._reaper.done():
                self._reaper = asyncio.ensure_future(self._reap_loop())

    async def _ensure_display(self) -> Optional[Dict[str, str]]:
        """Headed Chrome needs a screen. On a Linux box without one, start a virtual display (Xvfb) just for the browser."""
        if self.cfg.headless or self.cfg.cdp_url or os.environ.get("DISPLAY") or platform.system() != "Linux" or not self.cfg.xvfb:
            return None
        exe = shutil.which("Xvfb")
        if not exe:
            logger.warning("ASTRA_BROWSER_HEADLESS=0 but there is no display and Xvfb is not installed; install xvfb or run headless")
            return None
        if self._xvfb is None or self._xvfb.returncode is not None:
            r, w = os.pipe()
            self._xvfb = await asyncio.create_subprocess_exec(
                exe, "-displayfd", str(w), "-screen", "0", "1440x900x24", "-nolisten", "tcp",
                stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL, pass_fds=(w,),
            )
            os.close(w)
            def read_display() -> bytes:
                # Xvfb writes "<number>\n" and then closes its end; closing ours before the newline arrives kills it.
                buf = b""
                while not buf.endswith(b"\n"):
                    chunk = os.read(r, 16)
                    if not chunk:
                        break
                    buf += chunk
                return buf

            try:
                line = await asyncio.wait_for(asyncio.get_running_loop().run_in_executor(None, read_display), 8)
                self._display = f":{line.decode().strip()}"
            except Exception:
                self._xvfb.terminate()
                self._xvfb = None
                self._display = None
                logger.warning("Xvfb did not start", exc_info=True)
            finally:
                os.close(r)
        return {**os.environ, "DISPLAY": self._display} if self._display else None

    async def _launch(self, pw: Any) -> Any:
        if self.cfg.cdp_url:
            return await pw.chromium.connect_over_cdp(self.cfg.cdp_url)
        args = ["--disable-dev-shm-usage"]
        kwargs: Dict[str, Any] = {"headless": self.cfg.headless}
        env = await self._ensure_display()
        if env:
            kwargs["env"] = env
        if not self.cfg.headless:
            args += ["--window-size=1440,900", "--window-position=0,0"]
        if self.cfg.stealth:
            args.append("--disable-blink-features=AutomationControlled")
            kwargs["ignore_default_args"] = ["--enable-automation"]
        kwargs["args"] = args
        if self.cfg.proxy:
            from urllib.parse import urlparse as _up

            u = _up(self.cfg.proxy)
            proxy: Dict[str, Any] = {"server": f"{u.scheme}://{u.hostname}" + (f":{u.port}" if u.port else "")}
            if u.username:
                proxy["username"], proxy["password"] = u.username, u.password or ""
            kwargs["proxy"] = proxy
        if self.cfg.executable_path:
            kwargs["executable_path"] = self.cfg.executable_path
            if self.cfg.stealth and self.cfg.headless:
                args.append("--headless=new")
        elif self.cfg.channel:
            kwargs["channel"] = self.cfg.channel
        elif self.cfg.stealth and self.cfg.headless:
            # The full Chromium in "new headless" mode has plugins and window.chrome like a real
            # Chrome; the default headless shell has neither.
            try:
                return await pw.chromium.launch(channel="chromium", **kwargs)
            except Exception:
                logger.debug("new headless mode unavailable; using the headless shell", exc_info=True)
        return await pw.chromium.launch(**kwargs)

    async def _reap_loop(self) -> None:
        try:
            while True:
                await asyncio.sleep(30)
                now = time.monotonic()
                for key, s in list(self._sessions.items()):
                    if not s.lock.locked() and now - s.last_used > self.cfg.idle_ttl:
                        await self.close_session(key)
        except asyncio.CancelledError:
            pass

    async def get_session(self, ctx: ToolContext) -> BrowserSession:
        await self._ensure_browser()
        key = ctx.session_id or "default"
        existing = self._sessions.get(key)
        if existing is not None and not existing._closed:
            if existing.user not in (None, ctx.user):
                raise ToolError("This browser belongs to another user.", error_type=DENIED)
            return existing
        if len(self._sessions) >= self.cfg.max_sessions:
            idle = sorted((s for s in self._sessions.values() if not s.lock.locked()), key=lambda s: s.last_used)
            if not idle:
                raise ToolError("All browser slots are in use right now.", error_type=BUSY, retryable=True)
            await self.close_session(idle[0].key)
        owns = True
        if self.cfg.cdp_url:
            # Attached browser: use its own window and signed-in profile, and leave it running.
            existing = self._browser.contexts
            if existing:
                context, owns = existing[0], False
            else:
                context = await self._browser.new_context(accept_downloads=False)
        else:
            opts: Dict[str, Any] = {
                "viewport": {"width": self.cfg.viewport_w, "height": self.cfg.viewport_h},
                "accept_downloads": False,
                "locale": "en-US",
            }
            if self.cfg.stealth and self._user_agent and self.cfg.headless:
                opts["user_agent"] = self._user_agent
            state = self.read_state(ctx.user)
            if state:
                opts["storage_state"] = state
            context = await self._browser.new_context(**opts)
        await context.route("**/*", self._guard_route)
        session = BrowserSession(self, key, ctx.user, context, owns_context=owns)
        await session.open()
        self._sessions[key] = session
        return session

    def peek(self, key: str, user: Optional[str] = None) -> Optional[BrowserSession]:
        s = self._sessions.get(key)
        if s is None or s._closed or (user is not None and s.user not in (None, user)):
            return None
        return s

    async def verdict(self, url: str) -> Optional[str]:
        """None if the browser may load ``url``, else why not (cached per host for a minute)."""
        host = urlparse(url).netloc
        cached = self._verdicts.get(host)
        now = time.monotonic()
        if cached and now - cached[0] < 60:
            return cached[1]
        try:
            await check_url(url, self.cfg.allow_private)
            result = None
        except ToolError as exc:
            result = exc.message
        if len(self._verdicts) > 500:
            self._verdicts.clear()
        self._verdicts[host] = (now, result)
        return result

    async def _guard_route(self, route: Any) -> None:
        """Vets every navigation request (top-level and iframes) before it leaves the browser.

        Playwright does not run this again for the hops of a redirect chain, so
        BrowserSession.enforce_policy() re-checks where the page actually ended up
        before anything on it is read or shown."""
        req = route.request
        if req.resource_type != "document":
            await route.continue_()
            return
        if await self.verdict(req.url):
            await route.abort("blockedbyclient")
        else:
            await route.continue_()

    async def close_session(self, key: str) -> bool:
        s = self._sessions.pop(key, None)
        if s is None:
            return False
        await s.close()
        return True

    async def close_all(self) -> None:
        for key in list(self._sessions):
            await self.close_session(key)
        if self._reaper is not None:
            self._reaper.cancel()
            self._reaper = None
        browser, pw = self._browser, self._pw
        self._browser = self._pw = None
        if self._xvfb is not None and self._xvfb.returncode is None:
            self._xvfb.terminate()
        self._xvfb = None
        self._display = None
        try:
            if browser is not None:
                await browser.close()
            if pw is not None:
                await pw.stop()
        except Exception:
            pass

    # ── signed-in state, per user ──
    def _state_path(self, user: str) -> Path:
        return Path(self.cfg.profiles_dir) / f"{self._safe(user)}.json"

    def read_state(self, user: Optional[str]) -> Optional[Dict[str, Any]]:
        if not user or not self.cfg.persist_sessions or self.cfg.cdp_url:
            return None
        try:
            data = json.loads(self._state_path(user).read_text("utf-8"))
            return data if isinstance(data, dict) else None
        except (OSError, ValueError):
            return None

    def write_state(self, user: str, state: Dict[str, Any]) -> None:
        path = self._state_path(user)
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)  # session cookies: owner only
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(state, f)
        os.replace(tmp, path)

    async def forget_user(self, user: Optional[str]) -> bool:
        """Sign the person out of everything the browser remembers: the saved file and any open browser's cookies."""
        found = False
        for s in list(self._sessions.values()):
            if user is not None and s.user == user:
                s.no_save = True
                if s.owns_context:
                    try:
                        await s.context.clear_cookies()
                    except Exception:
                        pass
        try:
            if user:
                self._state_path(user).unlink()
                found = True
        except OSError:
            pass
        return found

    # ── last frames on disk ──
    @staticmethod
    def _safe(part: Optional[str]) -> str:
        return re.sub(r"[^A-Za-z0-9._-]", "_", part or "x")[:120]

    def _frame_path(self, key: str, call_id: Optional[str]) -> Path:
        return Path(self.cfg.frames_dir) / self._safe(key) / f"{self._safe(call_id)}.jpg"

    def save_frame(self, key: str, call_id: Optional[str], image_b64: str) -> None:
        if not call_id:
            return
        try:
            path = self._frame_path(key, call_id)
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(base64.b64decode(image_b64))
            files = sorted(path.parent.glob("*.jpg"), key=lambda p: p.stat().st_mtime)
            for old in files[: max(0, len(files) - self.cfg.frames_keep)]:
                old.unlink(missing_ok=True)
        except Exception:
            logger.debug("could not save browser frame", exc_info=True)

    def read_frame(self, key: str, call_id: str) -> Optional[bytes]:
        path = self._frame_path(key, call_id)
        try:
            return path.read_bytes() if path.is_file() else None
        except OSError:
            return None

    def delete_frames(self, key: str) -> None:
        d = Path(self.cfg.frames_dir) / self._safe(key)
        try:
            for f in d.glob("*.jpg"):
                f.unlink(missing_ok=True)
            d.rmdir()
        except OSError:
            pass

    # ── user takeover (HTTP, not a tool) ──
    async def live_input(self, session_key: str, user: Optional[str], kind: str, **p: Any) -> None:
        """Raw mouse and keyboard from the person watching: no settle, no screenshot (the screencast shows the result)."""
        s = self.peek(session_key, user)
        if s is None or s.page is None or s.page.is_closed():
            raise ToolError("No browser is open for this chat.", error_type=NOT_FOUND)
        if s.lock.locked():
            raise ToolError("The agent is using the browser right now.", error_type=BUSY, retryable=True)
        s.last_used = time.monotonic()
        mouse, keys = s.page.mouse, s.page.keyboard
        if "x" in p:
            vw, vh = await s.viewport()
            await mouse.move(max(0.0, min(1.0, float(p["x"]))) * vw, max(0.0, min(1.0, float(p["y"]))) * vh)
        button = p.get("button") if p.get("button") in ("left", "middle", "right") else "left"
        if kind in ("down", "up"):
            await getattr(mouse, kind)(button=button, click_count=max(1, min(3, int(p.get("n", 1)))))
        elif kind == "wheel":
            await mouse.wheel(float(p.get("dx", 0)), float(p.get("dy", 0)))
        elif kind in ("keydown", "keyup"):
            await getattr(keys, kind[3:])(str(p["key"])[:40])
        elif kind == "paste":
            await keys.insert_text(str(p["text"])[:20000])
        if kind == "up" or (kind == "keyup" and p.get("key") == "Enter"):
            s._spawn(s.detect_block())

    async def user_input(self, session_key: str, user: Optional[str], kind: str, *, settle: bool = True, frame: bool = True, **p: Any) -> Dict[str, Any]:
        s = self.peek(session_key, user)
        if s is None:
            raise ToolError("No browser is open for this chat.", error_type=NOT_FOUND)
        if s.lock.locked():
            raise ToolError("The agent is using the browser right now.", error_type=BUSY, retryable=True)
        async with s.lock:
            s.last_used = time.monotonic()
            page = s.page
            if page is None or page.is_closed():
                raise ToolError("The browser page is closed.", error_type=NOT_FOUND)
            vw, vh = await s.viewport()
            if kind == "click":
                await page.mouse.click(max(0.0, min(1.0, float(p["x"]))) * vw, max(0.0, min(1.0, float(p["y"]))) * vh)
            elif kind == "type":
                await page.keyboard.type(str(p["text"])[:2000])
            elif kind == "key":
                await page.keyboard.press(str(p["key"])[:40])
            elif kind == "scroll":
                await page.mouse.wheel(0, max(-3000.0, min(3000.0, float(p.get("dy", 0)))))
            elif kind == "move":
                await page.mouse.move(max(0.0, min(1.0, float(p["x"]))) * vw, max(0.0, min(1.0, float(p["y"]))) * vh)
            elif kind == "dblclick":
                await page.mouse.dblclick(max(0.0, min(1.0, float(p["x"]))) * vw, max(0.0, min(1.0, float(p["y"]))) * vh)
            elif kind == "refresh":
                pass
            else:
                raise ToolError(f"Unknown input kind {kind!r}", error_type=INVALID_ARGS)
            if settle:
                await s.settle(200)
            shot = await s.screenshot_b64() if frame else ("", 0, 0)
        if shot is None:
            raise ToolError("Could not capture the page.", error_type=TOOL_ERROR)
        image, w, h = shot
        await s.detect_block()
        return {"image": image, "w": w, "h": h, "url": page.url, "title": s.title, "needs_human": s.needs_human}


_manager: Optional[BrowserManager] = None


def get_manager() -> BrowserManager:
    """The process-wide manager (shared by the tools and the API routes)."""
    global _manager
    if _manager is None:
        _manager = BrowserManager()
    return _manager


def configure_browser(cfg: Optional[BrowserConfig] = None, **overrides: Any) -> BrowserManager:
    """Replace the process-wide manager (tests, or hosts that prefer code to env vars)."""
    global _manager
    base = cfg or BrowserConfig.from_env()
    for k, v in overrides.items():
        setattr(base, k, v)
    _manager = BrowserManager(base)
    return _manager
