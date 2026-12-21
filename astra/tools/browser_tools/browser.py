# astra/tools/browser_tools/browser.py
"""``browser_*`` tools: the agent drives a real (headless) Chromium while the
user watches it live in the chat.

Design (the same shape Playwright MCP settled on): the model never guesses
pixels.  ``browser_snapshot`` returns the page as text with a short ``ref`` on
every interactive element, and the action tools take that ref.  Each action
returns a fresh snapshot, so one tool call is normally one step.

The browser is shared by every tool call of a chat session and lives between
turns.  The tools only exist when Playwright is installed (``pip install
playwright && playwright install chromium``) and ``ASTRA_BROWSER`` is not 0.
"""

from typing import Literal, Optional
from urllib.parse import urlparse

from astra.tools.browser_tools.manager import BrowserSession, check_url, get_manager
from astra.tools.core import DENIED, INVALID_ARGS, NOT_FOUND, TIMEOUT, TOOL_ERROR, ToolContext, ToolError
from astra.tools.decorator import define_tool
from astra.ui_store import get_secret_store

_TOOLSET = "browser"


def _available() -> bool:
    return get_manager().available()


def _short(url: str) -> str:
    p = urlparse(url)
    return (p.netloc + p.path).rstrip("/")[:60] or url[:60]


def _translate(exc: Exception) -> ToolError:
    """Playwright errors are long and full of call logs; keep the first line and say what to do."""
    if isinstance(exc, ToolError):
        return exc
    try:
        from playwright.async_api import Error as PWError
        from playwright.async_api import TimeoutError as PWTimeout
    except Exception:  # pragma: no cover
        return ToolError(str(exc), error_type=TOOL_ERROR)
    msg = (str(exc).strip().splitlines() or [type(exc).__name__])[0][:300]
    if isinstance(exc, PWTimeout):
        hint = "The element may be hidden, covered by a popup, or not clickable yet. Close overlays or scroll, then take a new snapshot."
        if "Timeout" in msg and "navigat" in msg.lower():
            hint = "The page is slow or unreachable. Try again or try another URL."
        return ToolError(msg, error_type=TIMEOUT, hint=hint, retryable=True)
    if isinstance(exc, PWError):
        if "ERR_BLOCKED_BY_CLIENT" in msg:
            return ToolError("The browser refused that address (blocked by the safety rules, possibly after a redirect).", error_type=DENIED)
        if "Target page, context or browser has been closed" in msg or "has been closed" in msg:
            return ToolError("The browser page was closed. Navigate again to reopen it.", error_type=TOOL_ERROR, retryable=True)
        if "net::ERR_" in msg:
            return ToolError(msg, error_type=TOOL_ERROR, hint="The site could not be reached. Check the address.")
        return ToolError(msg, error_type=TOOL_ERROR)
    return ToolError(f"{type(exc).__name__}: {msg}", error_type=TOOL_ERROR)


async def _run(ctx: ToolContext, label: str, fn, *, settle: bool = True) -> str:
    mgr = get_manager()
    session = await mgr.get_session(ctx)
    try:
        async with session.action(ctx, label):
            head = await fn(session)
            if settle:
                await session.settle()
            snap = await session.snapshot()
            return f"{head}\n\n{snap}" if head else snap
    except ToolError:
        raise
    except Exception as exc:
        raise _translate(exc)


async def _target(session: BrowserSession, ref: str):
    loc = session.locator(ref)
    if await loc.count() == 0:
        raise ToolError(f"No element with ref {ref}.", error_type=NOT_FOUND, hint="The page changed since the last snapshot. Call browser_snapshot and use a fresh ref.")
    return loc


async def _name_of(loc) -> str:
    try:
        n = await loc.evaluate("e => (e.getAttribute('aria-label') || e.innerText || e.value || e.placeholder || '').trim().replace(/\\s+/g, ' ').slice(0, 40)", timeout=1500)
        return n or "element"
    except Exception:
        return "element"


@define_tool(open_world=True, toolset=_TOOLSET, timeout=60, check=_available, max_output_chars=20_000)
async def browser_navigate(url: str, ctx: ToolContext) -> str:
    """Open a web page in the live browser the user is watching, and return what is on it.

    Use this to start any web task. The result lists the page's interactive elements with refs
    (e.g. [ref=e5]) that the other browser_* tools take.

    Args:
        url: Full address, e.g. https://example.com/search?q=shoes. https:// is added if missing.
    """
    url = (url or "").strip()
    if not url:
        raise ToolError("url is required", error_type=INVALID_ARGS)
    if "://" not in url and not url.startswith("about:"):
        url = "https://" + url
    await check_url(url, get_manager().cfg.allow_private)

    async def go(s: BrowserSession) -> str:
        resp = await s.page.goto(url, wait_until="domcontentloaded")
        status = resp.status if resp else None
        return f"Opened {s.page.url}" + (f" (HTTP {status})" if status and status >= 400 else "")

    return await _run(ctx, f"Opening {_short(url)}", go)


@define_tool(read_only=True, idempotent=True, toolset=_TOOLSET, timeout=30, check=_available, max_output_chars=20_000)
async def browser_snapshot(ctx: ToolContext, text_chars: int = 1800) -> str:
    """Read the current page again: its interactive elements (with refs) and its visible text.

    Call this when you need fresh refs, or after something changed the page without you acting
    (a timer, a slow load). Action tools already return a snapshot, so you rarely need this.

    Args:
        text_chars: How much visible page text to include (default 1800, max 12000). Raise it to read an article.
    """
    n = max(200, min(int(text_chars), 12_000))

    session = await get_manager().get_session(ctx)
    try:
        async with session.action(ctx, "Reading the page"):
            return await session.snapshot(text_chars=n)
    except ToolError:
        raise
    except Exception as exc:
        raise _translate(exc)


@define_tool(open_world=True, toolset=_TOOLSET, timeout=45, check=_available, max_output_chars=20_000)
async def browser_click(ref: str, ctx: ToolContext, double: bool = False) -> str:
    """Click an element on the page, by the ref from the latest snapshot.

    Args:
        ref: Element ref such as e12, from the most recent browser_snapshot or action result.
        double: Double-click instead of a single click.
    """

    async def click(s: BrowserSession) -> str:
        loc = await _target(s, ref)
        name = await _name_of(loc)
        s.label = f"Clicking “{name}”"
        await loc.scroll_into_view_if_needed()
        await loc.click(click_count=2 if double else 1)
        return f"Clicked {ref} ({name})"

    return await _run(ctx, "Clicking", click)


_TYPE_DOC = (
    "Type into an input, textarea or editable element (replaces what is there). Passwords and codes never go "
    "through `text`: ask for them with a form that has a secret field (ui_show), then pass the secret's name as "
    "`secret`. The server fills it in and you never see the value."
)


@define_tool(description=_TYPE_DOC, open_world=True, toolset=_TOOLSET, timeout=45, check=_available, max_output_chars=20_000)
async def browser_type(ref: str, ctx: ToolContext, text: str = "", submit: bool = False, secret: Optional[str] = None) -> str:
    """Type into an input, textarea or editable element (replaces what is there).

    Passwords and codes never go through `text`. Ask for them with a form that has a secret field
    (ui_show), then pass the secret's name here: the value is filled in by the server and you never see it.

    Args:
        ref: Element ref such as e5, from the latest snapshot.
        text: The text to enter. Leave empty when using `secret`.
        submit: Press Enter afterwards (to submit a search or form).
        secret: Name of a stored secret to type instead of `text` (see secret_names).
    """
    if bool(text) == bool(secret):
        raise ToolError("Give exactly one of text or secret.", error_type=INVALID_ARGS)
    value = text
    if secret:
        value = get_secret_store().get(ctx.user, secret)
        if value is None:
            raise ToolError(
                f"No secret named {secret!r}.",
                error_type=NOT_FOUND,
                hint="Show the person a form with a secret field (ui_show) and use that field's secretName.",
            )

    async def type_(s: BrowserSession) -> str:
        loc = await _target(s, ref)
        kind = await loc.evaluate("e => (e.type || '').toLowerCase()", timeout=2000)
        if kind == "password" and not secret:
            raise ToolError(
                "Typing into password fields is only allowed with a stored secret.",
                error_type=DENIED,
                hint="Show the person a form with a secret field (ui_show), then call again with secret=<its name>.",
            )
        name = await _name_of(loc)
        s.label = f"Typing in “{name}”"
        await loc.scroll_into_view_if_needed()
        if secret:
            await loc.evaluate("e => e.setAttribute('data-astra-secret', '1')")  # keeps its value out of snapshots
        try:
            await loc.fill(value)
        except Exception:
            # contenteditable and custom widgets: focus, select all, type
            await loc.click()
            await s.page.keyboard.press("ControlOrMeta+A")
            await s.page.keyboard.type(value)
        if submit:
            s.label = f"Submitting “{name}”"
            await s.page.keyboard.press("Enter")
        return f"Typed into {ref} ({name})" + (" from a stored secret" if secret else "") + (" and pressed Enter" if submit else "")

    return await _run(ctx, "Typing", type_)


@define_tool(open_world=True, toolset=_TOOLSET, timeout=30, check=_available, max_output_chars=20_000)
async def browser_press_key(key: str, ctx: ToolContext) -> str:
    """Press a keyboard key on the page, e.g. Enter, Escape, Tab, ArrowDown, PageDown.

    Args:
        key: A Playwright key name; combine with +, e.g. Shift+Tab.
    """
    if not key or len(key) > 40:
        raise ToolError("key is required", error_type=INVALID_ARGS)

    async def press(s: BrowserSession) -> str:
        s.label = f"Pressing {key}"
        await s.page.keyboard.press(key)
        return f"Pressed {key}"

    return await _run(ctx, f"Pressing {key}", press)


@define_tool(open_world=True, toolset=_TOOLSET, timeout=30, check=_available, max_output_chars=20_000)
async def browser_scroll(ctx: ToolContext, direction: Literal["down", "up", "top", "bottom"] = "down", amount: int = 600) -> str:
    """Scroll the page, then return the new snapshot (elements off-screen are marked).

    Args:
        direction: down, up, top or bottom.
        amount: Pixels for down/up (default 600).
    """

    async def scroll(s: BrowserSession) -> str:
        if direction == "top":
            await s.page.evaluate("window.scrollTo(0, 0)")
        elif direction == "bottom":
            await s.page.evaluate("window.scrollTo(0, document.documentElement.scrollHeight)")
        else:
            dy = max(1, min(int(amount), 5000)) * (1 if direction == "down" else -1)
            await s.page.mouse.wheel(0, dy)
        await s.page.wait_for_timeout(250)
        return f"Scrolled {direction}"

    return await _run(ctx, f"Scrolling {direction}", scroll)


@define_tool(open_world=True, toolset=_TOOLSET, timeout=30, check=_available, max_output_chars=20_000)
async def browser_select_option(ref: str, value: str, ctx: ToolContext) -> str:
    """Choose an option in a <select> dropdown.

    Args:
        ref: Ref of the dropdown (role combobox), from the latest snapshot.
        value: The option's visible text (preferred) or its value.
    """

    async def select(s: BrowserSession) -> str:
        loc = await _target(s, ref)
        s.label = f"Choosing “{value[:30]}”"
        try:
            await loc.select_option(label=value)
        except Exception:
            await loc.select_option(value=value)
        return f"Selected {value!r} in {ref}"

    return await _run(ctx, "Choosing an option", select)


@define_tool(open_world=True, toolset=_TOOLSET, timeout=30, check=_available, max_output_chars=20_000)
async def browser_back(ctx: ToolContext) -> str:
    """Go back one page in the browser history."""

    async def back(s: BrowserSession) -> str:
        resp = await s.page.go_back(wait_until="domcontentloaded")
        return "Went back" if resp is not None else "There is no earlier page"

    return await _run(ctx, "Going back", back)


@define_tool(read_only=True, toolset=_TOOLSET, timeout=30, check=_available, max_output_chars=20_000)
async def browser_wait(ctx: ToolContext, seconds: float = 2.0, text: Optional[str] = None) -> str:
    """Wait for the page to change, then return the new snapshot.

    Args:
        seconds: How long to wait at most (0.5 to 15).
        text: If given, return as soon as this text appears on the page.
    """
    secs = max(0.5, min(float(seconds), 15.0))

    async def wait(s: BrowserSession) -> str:
        if text:
            s.label = f"Waiting for “{text[:30]}”"
            try:
                await s.page.get_by_text(text).first.wait_for(timeout=int(secs * 1000))
                return f"Found {text!r}"
            except Exception:
                return f"{text!r} did not appear within {secs:g}s"
        s.label = f"Waiting {secs:g}s"
        await s.page.wait_for_timeout(int(secs * 1000))
        return f"Waited {secs:g}s"

    return await _run(ctx, "Waiting", wait, settle=False)


@define_tool(toolset=_TOOLSET, timeout=20, check=_available)
async def browser_close(ctx: ToolContext) -> str:
    """Close the browser (frees memory; its cookies and tabs are discarded). The next browser_navigate opens a fresh one."""
    closed = await get_manager().close_session(ctx.session_id or "default")
    return "Browser closed" if closed else "No browser was open"


@define_tool(toolset=_TOOLSET, timeout=20, check=_available, max_output_chars=2_000)
async def browser_handoff(reason: str, ctx: ToolContext) -> str:
    """Ask the person to take over the browser: a captcha, a bot check, a sign-in the site refuses to let you do,
    a phone approval. The live view shows a "needs you" prompt with a Take over button.

    After calling this, say what they need to do in one sentence, then stop and wait: they will message you when
    they are done. Never retry, reload or look for a way around a captcha or bot check yourself.

    Args:
        reason: What the person has to do, e.g. "Solve the captcha", "Approve the sign-in on your phone".
    """
    session = await get_manager().get_session(ctx)
    async with session.action(ctx, "Needs you: " + (reason or "take over")[:60]):
        session.needs_human = (reason or "needs you")[:200]
        session.title = (await session.page.title())[:120] if session.page else ""
    return "The person has been asked to take over the browser. Stop and wait for their message."
