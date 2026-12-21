# tests/test_api_mcp.py
"""The /mcp endpoints of examples/api/main.py against a real HTTP MCP
server. The TestClient runs as a context manager so the app's lifespan loop
(which owns the MCP connections) stays alive across requests."""
import os
import sys
from pathlib import Path

import pytest

pytest.importorskip("mcp")
sys.path.insert(0, str(Path(__file__).parent / "fixtures"))
from mcp_http import HttpMcp, free_port  # noqa: E402

os.environ.setdefault("ASTRA_API_KEY", "fake")


@pytest.fixture
def server():
    s = HttpMcp().start()
    yield s
    s.stop()


@pytest.fixture
def secured():
    s = HttpMcp(token="s3cret").start()
    yield s
    s.stop()


@pytest.fixture
def api(tmp_path, monkeypatch, server, secured):
    monkeypatch.setenv("ASTRA_DB_PATH", str(tmp_path / "t.db"))
    import importlib

    import examples.api.main as api_main

    importlib.reload(api_main)
    from fastapi.testclient import TestClient

    with TestClient(api_main.app) as tc:
        yield tc, api_main
    api_main.app.dependency_overrides.clear()


def add(tc, name="demo", url=None, headers=None, server=None):
    return tc.post("/mcp/servers", json={"name": name, "url": url or server.url, "headers": headers or {}})


def tool_names(tc):
    return sorted(tc.get("/tools").json())


def test_empty_list_reports_availability(api):
    tc, _ = api
    body = tc.get("/mcp/servers").json()
    assert body["available"] is True and body["servers"] == [] and body["allow_private_hosts"] is True


def test_test_endpoint_reports_failures_as_data_not_errors(api, server, secured):
    tc, _ = api
    ok = tc.post("/mcp/test", json={"url": server.url}).json()
    assert ok["ok"] is True and sorted(t["name"] for t in ok["tools"]) == ["add", "shout"]
    bad = tc.post("/mcp/test", json={"url": secured.url})
    assert bad.status_code == 200
    assert bad.json()["ok"] is False and "rejected the credentials" in bad.json()["error"]
    gone = tc.post("/mcp/test", json={"url": f"http://127.0.0.1:{free_port()}/mcp"}).json()
    assert gone["ok"] is False and "reach" in gone["error"]
    wrong_path = tc.post("/mcp/test", json={"url": server.url.replace("/mcp", "/nope")}).json()
    assert wrong_path["ok"] is False and "404" in wrong_path["error"]
    assert tc.get("/mcp/servers").json()["servers"] == []  # testing registers nothing
    assert not any(n.startswith("demo__") for n in tool_names(tc))


def test_add_makes_tools_available_to_agents(api, server):
    tc, _ = api
    r = add(tc, server=server)
    assert r.status_code == 201
    v = r.json()
    assert v["status"] == "connected" and v["source"] == "ui" and v["headers"] == []
    assert {"demo__add", "demo__shout"} <= set(tool_names(tc))
    # the agent editor's tool allow-list accepts them straight away
    r = tc.post("/agents", json={"name": "calc", "content": "You calculate.", "tools": ["demo__add"]})
    assert r.status_code == 201


def test_credentials_are_used_but_never_returned(api, secured):
    tc, _ = api
    r = add(tc, "sec", secured.url, {"Authorization": "Bearer wrong"})
    assert r.status_code == 502 and "rejected the credentials" in r.json()["detail"]
    assert tc.get("/mcp/servers").json()["servers"] == []  # a failed add leaves nothing behind
    r = add(tc, "sec", secured.url, {"Authorization": "Bearer s3cret"})
    assert r.status_code == 201 and r.json()["headers"] == ["Authorization"]
    assert "s3cret" not in r.text and "s3cret" not in tc.get("/mcp/servers").text


def test_validation_errors(api, server):
    tc, _ = api
    assert add(tc, "bad name", server.url).status_code == 422
    assert add(tc, "x", "ftp://x.example/mcp").status_code == 422
    assert add(tc, "x", "https://user:pw@x.example/mcp").status_code == 422
    assert add(tc, "x", server.url, {"Host": "evil"}).status_code == 422
    assert add(tc, "x", "http://169.254.169.254/latest/meta-data").status_code == 422
    assert add(tc, "ok", server=server).status_code == 201
    assert add(tc, "OK", server=server).status_code == 409


def test_private_hosts_can_be_disabled(api, server):
    tc, api_main = api
    api_main.astra_app.mcp_manager.allow_private_hosts = False
    r = add(tc, "local", server.url)
    assert r.status_code == 422 and "disabled" in r.json()["detail"]
    assert tc.get("/mcp/servers").json()["allow_private_hosts"] is False


def test_unknown_server_is_404_everywhere(api):
    tc, _ = api
    assert tc.patch("/mcp/servers/ghost", json={"enabled": False}).status_code == 404
    assert tc.delete("/mcp/servers/ghost").status_code == 404
    assert tc.post("/mcp/servers/ghost/refresh").status_code == 404
    assert tc.post("/mcp/servers/ghost/trust").status_code == 404
    assert tc.put("/mcp/servers/ghost", json={"url": "https://x.example/mcp"}).status_code == 404


def test_enable_disable_and_per_tool_switches(api, server):
    tc, _ = api
    add(tc, server=server)
    v = tc.patch("/mcp/servers/demo", json={"denied_tools": ["shout"]}).json()
    assert "demo__shout" not in tool_names(tc) and "demo__add" in tool_names(tc)
    assert {t["remote_name"]: t["enabled"] for t in v["tools"]} == {"add": True, "shout": False}
    v = tc.patch("/mcp/servers/demo", json={"enabled": False}).json()
    assert v["status"] == "disabled" and not any(n.startswith("demo__") for n in tool_names(tc))
    v = tc.patch("/mcp/servers/demo", json={"enabled": True}).json()
    assert v["status"] == "connected" and "demo__add" in tool_names(tc)
    assert "demo__shout" not in tool_names(tc)  # the per-tool choice survives disable/enable


def test_edit_keeps_secret_when_value_is_null(api, secured):
    tc, _ = api
    add(tc, "sec", secured.url, {"Authorization": "Bearer s3cret"})
    r = tc.put("/mcp/servers/sec", json={"url": secured.url, "headers": {"Authorization": None}})
    assert r.status_code == 200 and r.json()["status"] == "connected"
    t = tc.post("/mcp/test", json={"url": secured.url, "name": "sec", "headers": {"Authorization": None}}).json()
    assert t["ok"] is True
    bad = tc.put("/mcp/servers/sec", json={"url": secured.url, "headers": {"X-New": None}})
    assert bad.status_code == 422  # null for a header with no saved value


def test_delete_removes_tools_and_record(api, server):
    tc, _ = api
    add(tc, server=server)
    assert tc.delete("/mcp/servers/demo").status_code == 200
    assert tc.get("/mcp/servers").json()["servers"] == []
    assert not any(n.startswith("demo__") for n in tool_names(tc))
    assert add(tc, server=server).status_code == 201  # the name is free again


def test_agent_tool_lists_notice_when_a_server_goes_away(api, server):
    tc, _ = api
    add(tc, server=server)
    tc.post("/agents", json={"name": "calc", "content": "x", "tools": ["demo__add"]})
    tc.delete("/mcp/servers/demo")
    # saving the agent again now fails loudly instead of silently keeping a dead tool
    r = tc.put("/agents/calc", json={"content": "x", "tools": ["demo__add"]})
    assert r.status_code == 422 and "demo__add" in r.json()["detail"]


# ── OAuth sign-in through the REST API ─────────────────────────────

import time  # noqa: E402
from urllib.parse import parse_qs, urlparse  # noqa: E402

import httpx  # noqa: E402

PUBLIC = "http://127.0.0.1:9"


@pytest.fixture
def oauth_server():
    s = HttpMcp(oauth=True).start()
    yield s
    s.stop()


@pytest.fixture
def oapi(api, monkeypatch):
    monkeypatch.setenv("ASTRA_PUBLIC_URL", PUBLIC)
    return api


def browser(auth_url: str) -> dict:
    """The person's browser: open the login page, approve, get sent back."""
    loc = httpx.get(auth_url, follow_redirects=False).headers["location"]
    assert loc.startswith(f"{PUBLIC}/mcp/oauth/callback"), loc
    return {k: v[0] for k, v in parse_qs(urlparse(loc).query).items()}


def wait_status(tc, name, status, timeout=10.0):
    end = time.time() + timeout
    while time.time() < end:
        v = next((s for s in tc.get("/mcp/servers").json()["servers"] if s["name"] == name), None)
        if v and v["status"] == status:
            return v
        time.sleep(0.05)
    raise AssertionError(f"{name} never reached {status}: {v}")


def test_sign_in_through_the_api(oapi, oauth_server):
    tc, _ = oapi
    r = tc.post("/mcp/servers", json={"name": "demo", "url": oauth_server.url, "auth": "oauth"})
    assert r.status_code == 202
    body = r.json()
    assert body["status"] == "sign_in_required" and body["authorization_url"].startswith(f"http://127.0.0.1:{oauth_server.port}/authorize")
    assert "redirect_uri=http%3A%2F%2F127.0.0.1%3A9%2Fmcp%2Foauth%2Fcallback" in body["authorization_url"]  # ASTRA_PUBLIC_URL is honoured

    waiting = wait_status(tc, "demo", "signing_in")  # a polling UI sees it, even after a page reload
    assert waiting["authorization_url"] == body["authorization_url"] and waiting["auth"] == "oauth"
    assert not any(n.startswith("demo__") for n in tool_names(tc))

    q = browser(body["authorization_url"])
    page = tc.get("/mcp/oauth/callback", params=q)
    assert page.status_code == 200 and "signed in" in page.text.lower()

    v = wait_status(tc, "demo", "connected")
    assert v["auth"] == "oauth" and v["needs_sign_in"] is False and v["authorization_url"] is None
    assert {"demo__add", "demo__shout"} <= set(tool_names(tc))
    secret = next(iter(oauth_server.provider.access))
    assert secret not in tc.get("/mcp/servers").text  # tokens never leave the server


def test_callback_with_an_unknown_or_replayed_state_is_rejected(oapi, oauth_server):
    tc, _ = oapi
    r = tc.get("/mcp/oauth/callback", params={"state": "made-up", "code": "x"})
    assert r.status_code == 400 and "no longer valid" in r.text
    assert tc.get("/mcp/oauth/callback").status_code == 400  # no parameters at all
    body = tc.post("/mcp/servers", json={"name": "demo", "url": oauth_server.url, "auth": "oauth"}).json()
    q = browser(body["authorization_url"])
    assert tc.get("/mcp/oauth/callback", params=q).status_code == 200
    assert tc.get("/mcp/oauth/callback", params=q).status_code == 400  # the second use fails
    wait_status(tc, "demo", "connected")


def test_callback_page_does_not_reflect_input(oapi):
    tc, _ = oapi
    r = tc.get("/mcp/oauth/callback", params={"state": "<script>alert(1)</script>", "code": "x"})
    assert "<script>alert(1)</script>" not in r.text


def test_the_login_page_refusing_is_reported_not_saved(oapi, oauth_server):
    tc, _ = oapi
    oauth_server.provider.deny_next = True
    body = tc.post("/mcp/servers", json={"name": "demo", "url": oauth_server.url, "auth": "oauth"}).json()
    q = browser(body["authorization_url"])
    assert q["error"] == "access_denied"
    assert tc.get("/mcp/oauth/callback", params=q).status_code == 400
    v = wait_status(tc, "demo", "error")
    assert "refused" in v["error"].lower()
    assert not any(n.startswith("demo__") for n in tool_names(tc))
    assert tc.delete("/mcp/servers/demo").status_code == 200  # dismissing the failed attempt
    assert tc.get("/mcp/servers").json()["servers"] == []


def test_choosing_no_auth_for_a_sign_in_server_explains_it(oapi, oauth_server):
    tc, _ = oapi
    r = tc.post("/mcp/servers", json={"name": "demo", "url": oauth_server.url})
    assert r.status_code == 409 and "Sign in" in r.json()["detail"]
    t = tc.post("/mcp/test", json={"url": oauth_server.url}).json()
    assert t["ok"] is False and t["kind"] == "sign_in"


def test_abandoning_a_waiting_sign_in(oapi, oauth_server):
    tc, _ = oapi
    body = tc.post("/mcp/servers", json={"name": "demo", "url": oauth_server.url, "auth": "oauth"}).json()
    q = browser(body["authorization_url"])
    assert tc.delete("/mcp/servers/demo").status_code == 200
    assert tc.get("/mcp/servers").json()["servers"] == []
    assert tc.get("/mcp/oauth/callback", params=q).status_code == 400  # too late; harmless


def test_signing_in_again_after_the_server_forgot_us(oapi, oauth_server):
    tc, _ = oapi
    body = tc.post("/mcp/servers", json={"name": "demo", "url": oauth_server.url, "auth": "oauth"}).json()
    tc.get("/mcp/oauth/callback", params=browser(body["authorization_url"]))
    wait_status(tc, "demo", "connected")

    oauth_server.provider.revoke_all()
    r = tc.post("/mcp/servers/demo/refresh")
    assert r.status_code == 409 and "sign" in r.json()["detail"].lower()
    v = next(s for s in tc.get("/mcp/servers").json()["servers"] if s["name"] == "demo")
    assert v["status"] == "error" and v["needs_sign_in"] is True

    r = tc.post("/mcp/servers/demo/authorize")
    assert r.status_code == 202
    tc.get("/mcp/oauth/callback", params=browser(r.json()["authorization_url"]))
    v = wait_status(tc, "demo", "connected")
    assert v["needs_sign_in"] is False and "demo__add" in tool_names(tc)


def test_authorize_on_a_server_without_sign_in_is_refused(oapi, server):
    tc, _ = oapi
    add(tc, server=server)
    r = tc.post("/mcp/servers/demo/authorize")
    assert r.status_code == 422 and "doesn't use sign-in" in r.json()["detail"]


def test_a_server_that_needs_no_login_connects_straight_away_in_sign_in_mode(oapi, server):
    tc, _ = oapi
    r = tc.post("/mcp/servers", json={"name": "open", "url": server.url, "auth": "oauth"})
    assert r.status_code == 201 and r.json()["status"] == "connected"
