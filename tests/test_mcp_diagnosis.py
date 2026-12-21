# tests/test_mcp_diagnosis.py
"""When adding a server fails, the person is told WHICH step of the sign-in
setup broke (and on which host), not a vague "couldn't reach"."""
import sys
from pathlib import Path

import pytest

pytest.importorskip("mcp")
sys.path.insert(0, str(Path(__file__).parent / "fixtures"))
from mcp_http import FakeOAuthHost, free_port  # noqa: E402

from astra.tools.decorator import ToolRegistry  # noqa: E402
from astra.tools.mcp_manager import McpManager, McpManagerError  # noqa: E402
from astra.tools.mcp_source import McpSource, inspect_oauth  # noqa: E402
from astra.tools.mcp_store import McpMemoryStore  # noqa: E402


@pytest.fixture
def host():
    made = []

    def make(**kw):
        h = FakeOAuthHost(**kw).start()
        made.append(h)
        return h

    yield make
    for h in made:
        h.stop()


def names(report, ok=None):
    return [s["name"] for s in report["steps"] if ok is None or s["ok"] is ok]


@pytest.mark.asyncio
async def test_a_healthy_setup_passes_every_step(host):
    r = await inspect_oauth(host().url)
    assert r["needs_login"] is True and r["failed"] is None
    assert names(r) == ["Reach the MCP server", "Find the login server", "Read the login server's settings", "Reach the token endpoint", "Reach the registration endpoint"]


@pytest.mark.asyncio
async def test_unreachable_registration_endpoint_names_the_host(host):
    h = host(registration="closed")
    r = await inspect_oauth(h.url)
    f = r["failed"]
    assert f["name"] == "Reach the registration endpoint"
    assert f"127.0.0.1:{h.closed_port}" in f["detail"]


@pytest.mark.asyncio
async def test_no_automatic_registration_is_called_out(host):
    r = await inspect_oauth(host(registration=None).url)
    assert r["failed"]["name"] == "Automatic registration" and "register themselves" in r["failed"]["detail"]


@pytest.mark.asyncio
async def test_missing_login_server_settings(host):
    r = await inspect_oauth(host(as_metadata=False).url)
    assert r["failed"]["name"] == "Read the login server's settings" and "404" in r["failed"]["detail"]


@pytest.mark.asyncio
async def test_servers_without_resource_metadata_still_work(host):
    r = await inspect_oauth(host(prm=False, resource_header=False).url)
    assert r["failed"] is None
    assert any("assuming" in s["detail"] for s in r["steps"])


@pytest.mark.asyncio
async def test_unreachable_mcp_server_names_host_and_cause():
    port = free_port()
    r = await inspect_oauth(f"http://127.0.0.1:{port}/mcp")
    assert r["failed"]["name"] == "Reach the MCP server" and f"127.0.0.1:{port}" in r["failed"]["detail"]


@pytest.mark.asyncio
async def test_a_server_that_asks_for_no_login_is_reported_as_such(host):
    r = await inspect_oauth(host(login_required=False).url)
    assert r["needs_login"] is False and r["failed"] is None


# ── what the person sees through the manager ───────────────────────


async def manager():
    src = McpSource([])
    await src.start(ToolRegistry())
    return src, McpManager(src, McpMemoryStore())


@pytest.mark.asyncio
async def test_test_connection_reports_a_broken_setup_with_its_steps(host):
    src, mgr = await manager()
    try:
        h = host(registration="closed")
        with pytest.raises(McpManagerError) as e:
            await mgr.probe(h.url)
        assert e.value.kind == "connect"
        assert "asks you to sign in, but this backend can't complete it" in str(e.value)
        assert "Reach the registration endpoint" in str(e.value) and f"127.0.0.1:{h.closed_port}" in str(e.value)
        assert [s["ok"] for s in e.value.steps].count(False) == 1
    finally:
        await src.aclose()


@pytest.mark.asyncio
async def test_test_connection_on_a_healthy_setup_passes_the_checklist(host):
    src, mgr = await manager()
    try:
        with pytest.raises(McpManagerError) as e:
            await mgr.probe(host().url)
        assert e.value.kind == "sign_in" and e.value.steps and all(s["ok"] for s in e.value.steps)
    finally:
        await src.aclose()


@pytest.mark.asyncio
async def test_connection_errors_say_which_host_could_not_be_reached():
    src, mgr = await manager()
    try:
        port = free_port()
        with pytest.raises(McpManagerError) as e:
            await mgr.probe(f"http://127.0.0.1:{port}/mcp")
        assert f"127.0.0.1:{port}" in str(e.value)
    finally:
        await src.aclose()
