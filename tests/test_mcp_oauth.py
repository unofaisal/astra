# tests/test_mcp_oauth.py
"""OAuth sign-in for remote MCP servers ("log in in a new tab"), end to end:
a real OAuth-protected MCP server (dynamic client registration, PKCE,
refresh tokens) and a fake browser that follows the login redirect."""
import asyncio
import sys
import time
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import httpx
import pytest
import pytest_asyncio

pytest.importorskip("mcp")
sys.path.insert(0, str(Path(__file__).parent / "fixtures"))
from mcp_http import FakeLoginMcp, HttpMcp, free_port  # noqa: E402

from astra.tools.decorator import ToolRegistry  # noqa: E402
from astra.tools.mcp_manager import McpManager, McpManagerError  # noqa: E402
from astra.tools.mcp_oauth import RecordTokenStorage  # noqa: E402
from astra.tools.mcp_source import McpSource, inspect_oauth  # noqa: E402
from astra.tools.mcp_store import McpMemoryStore, McpServerRecord, McpSQLiteStore  # noqa: E402

REDIRECT = "http://127.0.0.1:9/mcp/oauth/callback"


@pytest.fixture
def server():
    s = HttpMcp(oauth=True).start()
    yield s
    s.stop()


@pytest.fixture
def open_server():
    s = HttpMcp().start()
    yield s
    s.stop()


async def make(store=None, **kw):
    src = McpSource([])
    reg = ToolRegistry()
    await src.start(reg)
    mgr = McpManager(src, store or McpMemoryStore(), **kw)
    return src, reg, mgr


@pytest_asyncio.fixture
async def env():
    src, reg, mgr = await make()
    yield src, reg, mgr
    await src.aclose()


def tools(reg):
    return sorted(s["function"]["name"] for s in reg.get_tool_schemas())


async def browser(auth_url: str) -> dict:
    """What the person's browser does: open the login page, approve, get
    redirected back. Returns the query the callback receives."""
    async with httpx.AsyncClient(follow_redirects=False) as c:
        r = await c.get(auth_url)
    loc = r.headers["location"]
    assert loc.startswith(REDIRECT), loc
    return {k: v[0] for k, v in parse_qs(urlparse(loc).query).items()}


async def wait_until(cond, timeout=10.0):
    end = time.time() + timeout
    while time.time() < end:
        if cond():
            return
        await asyncio.sleep(0.05)
    raise AssertionError("condition not reached in time")


async def sign_in(mgr, flow):
    q = await browser(flow.authorization_url)
    assert mgr.complete_sign_in(q["state"], code=q["code"]) is flow


# ── the main flow ──────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_sign_in_end_to_end(env, server):
    src, reg, mgr = env
    flow = await mgr.add("demo", server.url, oauth=True, redirect_uri=REDIRECT)
    assert flow is not None and flow.state == "waiting"
    assert flow.authorization_url.startswith(f"http://127.0.0.1:{server.port}/authorize")
    # While waiting: visible to a polling UI, but nothing is registered or saved yet.
    v = mgr.view("demo")
    assert v["status"] == "signing_in" and v["authorization_url"] == flow.authorization_url and v["auth"] == "oauth"
    assert tools(reg) == [] and mgr.store.get("demo") is None

    await sign_in(mgr, flow)
    await wait_until(lambda: mgr.view("demo")["status"] == "connected")
    assert tools(reg) == ["demo__add", "demo__shout"]
    rec = mgr.store.get("demo")
    assert rec.oauth and rec.oauth_data["tokens"]["access_token"] and rec.oauth_data["client_info"]["client_id"]
    v = mgr.view("demo")
    assert v["auth"] == "oauth" and v["needs_sign_in"] is False and v["authorization_url"] is None
    assert "access_token" not in str(v)  # secrets never leave through the view


@pytest.mark.asyncio
async def test_stored_login_is_reused_after_a_restart_without_asking_again(tmp_path, server):
    store = McpSQLiteStore(tmp_path / "m.db")
    src1, reg1, mgr1 = await make(store)
    flow = await mgr1.add("demo", server.url, oauth=True, redirect_uri=REDIRECT)
    await sign_in(mgr1, flow)
    await wait_until(lambda: mgr1.view("demo")["status"] == "connected")
    await src1.aclose()
    assert server.provider.authorize_calls == 1

    src2, reg2, mgr2 = await make(store)  # "restart": nobody is there to log in
    assert await mgr2.load() == {}
    assert tools(reg2) == ["demo__add", "demo__shout"]
    assert server.provider.authorize_calls == 1  # no second login
    await src2.aclose()


@pytest.mark.asyncio
async def test_expired_login_shows_sign_in_again_then_recovers(tmp_path, server):
    store = McpSQLiteStore(tmp_path / "m.db")
    src1, _, mgr1 = await make(store)
    await sign_in(mgr1, await mgr1.add("demo", server.url, oauth=True, redirect_uri=REDIRECT))
    await wait_until(lambda: mgr1.view("demo")["status"] == "connected")
    await src1.aclose()

    server.provider.revoke_all()  # the server forgot us: tokens and refresh tokens are gone
    src2, reg2, mgr2 = await make(store)
    errors = await mgr2.load()  # must not hang waiting for a login nobody can do
    assert "sign" in errors["demo"].lower()
    v = mgr2.view("demo")
    assert v["status"] == "error" and v["needs_sign_in"] is True and tools(reg2) == []

    flow = await mgr2.authorize("demo", REDIRECT)
    assert flow.state == "waiting" and mgr2.view("demo")["status"] == "signing_in"
    await sign_in(mgr2, flow)
    await wait_until(lambda: mgr2.view("demo")["status"] == "connected")
    assert mgr2.view("demo")["needs_sign_in"] is False and len(tools(reg2)) == 2
    await src2.aclose()


# ── things that go wrong ───────────────────────────────────────────


@pytest.mark.asyncio
async def test_refusing_at_the_login_page_saves_nothing(env, server):
    src, reg, mgr = env
    server.provider.deny_next = True
    flow = await mgr.add("demo", server.url, oauth=True, redirect_uri=REDIRECT)
    async with httpx.AsyncClient(follow_redirects=False) as c:
        loc = (await c.get(flow.authorization_url)).headers["location"]
    q = {k: v[0] for k, v in parse_qs(urlparse(loc).query).items()}
    assert q["error"] == "access_denied"
    mgr.complete_sign_in(q["state"], error=q["error"], description=q.get("error_description"))
    await wait_until(lambda: mgr.view("demo")["status"] == "error")
    assert "refused" in mgr.view("demo")["error"].lower()
    assert tools(reg) == [] and mgr.store.get("demo") is None
    # a failed attempt doesn't block trying again
    flow2 = await mgr.add("demo", server.url, oauth=True, redirect_uri=REDIRECT)
    assert flow2.state == "waiting"
    await mgr.remove("demo")


@pytest.mark.asyncio
async def test_a_sign_in_nobody_finishes_times_out_cleanly():
    server = HttpMcp(oauth=True).start()
    src, reg, mgr = await make(sign_in_timeout=1.0)
    try:
        flow = await mgr.add("demo", server.url, oauth=True, redirect_uri=REDIRECT)
        assert flow.state == "waiting"
        await wait_until(lambda: mgr.view("demo")["status"] == "error", timeout=8)
        assert "in time" in mgr.view("demo")["error"]
        assert tools(reg) == [] and mgr.store.get("demo") is None and "demo" not in src.configs
    finally:
        await src.aclose()
        server.stop()


@pytest.mark.asyncio
async def test_abandoning_a_waiting_sign_in_cleans_up(env, server):
    src, reg, mgr = env
    flow = await mgr.add("demo", server.url, oauth=True, redirect_uri=REDIRECT)
    q = await browser(flow.authorization_url)
    await mgr.remove("demo")  # the person closed the dialog
    assert mgr.views() == [] and "demo" not in src.configs and src.conns == {}
    assert mgr.complete_sign_in(q["state"], code=q["code"]) is None  # a late callback is ignored
    with pytest.raises(McpManagerError) as e:
        await mgr.remove("demo")
    assert e.value.kind == "missing"


@pytest.mark.asyncio
async def test_callbacks_must_match_a_waiting_sign_in(env, server):
    _, _, mgr = env
    assert mgr.complete_sign_in("never-issued", code="x") is None
    flow = await mgr.add("demo", server.url, oauth=True, redirect_uri=REDIRECT)
    q = await browser(flow.authorization_url)
    assert mgr.complete_sign_in(q["state"], code=q["code"]) is flow
    assert mgr.complete_sign_in(q["state"], code=q["code"]) is None  # replay
    await wait_until(lambda: mgr.view("demo")["status"] == "connected")


@pytest.mark.asyncio
async def test_signed_in_servers_cant_be_edited_or_changed_mid_sign_in(env, server):
    src, reg, mgr = env
    flow = await mgr.add("demo", server.url, oauth=True, redirect_uri=REDIRECT)
    await sign_in(mgr, flow)
    await wait_until(lambda: mgr.view("demo")["status"] == "connected")
    with pytest.raises(McpManagerError) as e:
        await mgr.update("demo", server.url, {})
    assert e.value.kind == "invalid" and "remove it and add it again" in str(e.value).lower()
    await mgr.set_denied("demo", ["shout"])  # per-tool switches still work
    assert tools(reg) == ["demo__add"]


@pytest.mark.asyncio
async def test_other_edits_are_refused_while_waiting_for_the_login(tmp_path, server):
    store = McpMemoryStore()
    store.save(McpServerRecord(name="demo", url=server.url, oauth=True, version=1))
    src, reg, mgr = await make(store)
    flow = await mgr.authorize("demo", REDIRECT)
    assert flow.state == "waiting"
    for op in (mgr.set_enabled("demo", False), mgr.set_denied("demo", []), mgr.refresh("demo")):
        with pytest.raises(McpManagerError) as e:
            await op
        assert e.value.kind == "conflict"
    again = await mgr.authorize("demo", REDIRECT)  # asking twice hands back the same login
    assert again is flow
    await mgr.remove("demo")
    await src.aclose()


# ── servers that need no login, and the wrong choice ───────────────


@pytest.mark.asyncio
async def test_sign_in_mode_works_for_servers_that_need_no_login(env, open_server):
    src, reg, mgr = env
    assert await mgr.add("open", open_server.url, oauth=True, redirect_uri=REDIRECT) is None
    assert tools(reg) == ["open__add", "open__shout"] and mgr.view("open")["status"] == "connected"


@pytest.mark.asyncio
async def test_choosing_no_auth_for_a_sign_in_server_explains_what_to_do(env, server):
    _, reg, mgr = env
    with pytest.raises(McpManagerError) as e:
        await mgr.add("demo", server.url)
    assert e.value.kind == "sign_in" and "Sign in" in str(e.value)
    assert tools(reg) == [] and mgr.store.get("demo") is None
    with pytest.raises(McpManagerError) as e:
        await mgr.probe(server.url)  # the Test button gets the same, useful answer
    assert e.value.kind == "sign_in"


@pytest.mark.asyncio
async def test_sign_in_and_custom_headers_are_exclusive(env, server):
    _, _, mgr = env
    with pytest.raises(McpManagerError) as e:
        await mgr.add("demo", server.url, {"X-A": "b"}, oauth=True, redirect_uri=REDIRECT)
    assert e.value.kind == "invalid"


@pytest.mark.asyncio
async def test_sign_in_needs_somewhere_to_come_back_to(env, server):
    _, _, mgr = env
    with pytest.raises(McpManagerError) as e:
        await mgr.add("demo", server.url, oauth=True, redirect_uri=None)
    assert e.value.kind == "invalid"


# ── token storage ──────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_token_storage_roundtrips_and_reports_changes():
    from mcp.shared.auth import OAuthClientInformationFull, OAuthToken

    seen = []
    st = RecordTokenStorage({}, on_change=lambda d: seen.append(dict(d)))
    assert await st.get_tokens() is None and await st.get_client_info() is None
    await st.set_tokens(OAuthToken(access_token="a", refresh_token="r", expires_in=60))
    await st.set_client_info(OAuthClientInformationFull(client_id="c", redirect_uris=[REDIRECT]))
    t = await st.get_tokens()
    assert (t.access_token, t.refresh_token) == ("a", "r")
    assert (await st.get_client_info()).client_id == "c"
    assert len(seen) == 2 and "tokens" in seen[0] and "client_info" in seen[1]


@pytest.mark.asyncio
async def test_a_failing_save_never_breaks_the_connection():
    st = RecordTokenStorage({}, on_change=lambda d: (_ for _ in ()).throw(RuntimeError("disk full")))
    from mcp.shared.auth import OAuthToken

    await st.set_tokens(OAuthToken(access_token="a"))  # must not raise
    assert (await st.get_tokens()).access_token == "a"


# ── a broken sign-in setup is reported precisely, before and after pressing Add ──


@pytest.fixture
def fake():
    made = []

    def make_one(**kw):
        f = FakeLoginMcp(**kw).start()
        made.append(f)
        return f

    yield make_one
    for f in made:
        f.stop()


def failed_step(report):
    return report["failed"]["name"] if report["failed"] else None


@pytest.mark.asyncio
async def test_check_passes_for_a_working_setup(server):
    report = await inspect_oauth(server.url)
    assert report["needs_login"] and report["failed"] is None
    names = [x["name"] for x in report["steps"]]
    assert names[:3] == ["Reach the MCP server", "Find the login server", "Read the login server's settings"]
    assert "Reach the registration endpoint" in names and "Reach the token endpoint" in names


@pytest.mark.asyncio
async def test_check_says_when_no_login_is_needed(open_server):
    report = await inspect_oauth(open_server.url)
    assert report["needs_login"] is False and report["failed"] is None


@pytest.mark.asyncio
async def test_check_names_an_unreachable_registration_endpoint(fake):
    f = fake(registration="closed")
    report = await inspect_oauth(f.url)
    assert failed_step(report) == "Reach the registration endpoint"
    assert f"127.0.0.1:{f.closed_port}" in report["failed"]["detail"]  # which host, so it can be fixed


@pytest.mark.asyncio
async def test_check_names_a_login_server_that_cannot_be_reached(fake):
    dead = free_port()
    f = fake(login_server_port=dead)
    report = await inspect_oauth(f.url)
    assert failed_step(report) == "Read the login server's settings"
    assert f"127.0.0.1:{dead}" in report["failed"]["detail"]


@pytest.mark.asyncio
async def test_check_flags_a_login_server_that_does_not_allow_registration(fake):
    report = await inspect_oauth(fake(registration="missing").url)
    assert failed_step(report) == "Automatic registration"


@pytest.mark.asyncio
async def test_check_works_without_resource_metadata(fake):
    report = await inspect_oauth(fake(prm=False).url)  # older servers: they log in themselves
    assert report["failed"] is None


@pytest.mark.asyncio
async def test_pressing_add_on_a_broken_setup_names_the_failing_step(env, fake):
    _, reg, mgr = env
    f = fake(registration="closed")
    with pytest.raises(McpManagerError) as e:
        await mgr.add("login", f.url, oauth=True, redirect_uri=REDIRECT)
    msg = str(e.value)
    assert "registration endpoint" in msg.lower() and f"127.0.0.1:{f.closed_port}" in msg
    assert "Couldn't reach the server. Check" not in msg  # never the old vague message
    assert tools(reg) == [] and mgr.store.get("login") is None and mgr.views() == []


@pytest.mark.asyncio
async def test_testing_a_broken_setup_reports_the_problem_and_the_steps(env, fake):
    _, _, mgr = env
    with pytest.raises(McpManagerError) as e:
        await mgr.probe(fake(registration="closed").url)
    assert e.value.kind == "connect" and "registration endpoint" in str(e.value).lower()
    assert any(not st["ok"] for st in e.value.steps) and any(st["ok"] for st in e.value.steps)


@pytest.mark.asyncio
async def test_testing_a_working_setup_returns_the_checklist(env, server):
    _, _, mgr = env
    with pytest.raises(McpManagerError) as e:
        await mgr.probe(server.url)
    assert e.value.kind == "sign_in" and e.value.steps and all(st["ok"] for st in e.value.steps)
