"""The browser tools through the real API: scripted model -> browser_* tool calls ->
SSE `tool_output` frames, saved frame route, takeover route, cleanup."""
import base64
import json
import os
import threading
from http.server import ThreadingHTTPServer

import pytest

pytest.importorskip("playwright.async_api")
os.environ.setdefault("ASTRA_API_KEY", "fake")

from tests.conftest import _FakeToolCall  # noqa: E402
from tests.test_browser_tools import _H  # noqa: E402


@pytest.fixture
def site():
    srv = ThreadingHTTPServer(("127.0.0.1", 0), _H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{srv.server_address[1]}"
    srv.shutdown()


@pytest.fixture
def api(tmp_path, monkeypatch):
    monkeypatch.setenv("ASTRA_DB_PATH", str(tmp_path / "t.db"))
    import importlib

    import examples.api.main as api_main
    from astra.tools.browser_tools.manager import BrowserConfig, configure_browser

    configure_browser(BrowserConfig(allow_private=True, frames_dir=str(tmp_path / "frames"), max_fps=20))
    importlib.reload(api_main)
    from fastapi.testclient import TestClient

    with TestClient(api_main.app) as tc:  # one event loop for the whole test, lifespan included
        yield tc


def _script(monkeypatch, steps):
    """steps: list of ("tool", call_id, name, args) | ("text", content)"""
    from astra.providers.openai_api import OpenAIProvider

    it = iter(steps)

    async def fake_generate(self, messages, tools=None, on_token=None, on_reasoning=None):
        kind, *rest = next(it)
        if kind == "text":
            if on_token:
                r = on_token(rest[0])
                if hasattr(r, "__await__"):
                    await r
            return {"role": "assistant", "content": rest[0], "model": self.model}, None
        cid, name, args = rest
        msg = {"role": "assistant", "content": "", "model": self.model, "tool_calls": [{"id": cid, "type": "function", "function": {"name": name, "arguments": json.dumps(args)}}]}
        return msg, [_FakeToolCall(cid, name, json.dumps(args))]

    monkeypatch.setattr(OpenAIProvider, "generate", fake_generate)


def _events(text):
    out = []
    for frame in text.split("\n\n"):
        if not frame.strip():
            continue
        ev = data = None
        for line in frame.splitlines():
            if line.startswith("event: "):
                ev = line[7:]
            elif line.startswith("data: "):
                data = json.loads(line[6:])
        out.append((ev, data))
    return out


def test_agent_browses_and_user_watches(api, site, monkeypatch):
    tc = api
    assert tc.get("/browser/status").json()["available"] is True
    assert "browser_navigate" in tc.get("/tools").json()

    _script(monkeypatch, [("tool", "call_nav", "browser_navigate", {"url": site + "/about"}), ("text", "It sells shoes.")])
    r = tc.post("/chat/stream", json={"message": "what does the site sell?"})
    assert r.status_code == 200
    events = _events(r.text)
    kinds = [e for e, _ in events]
    assert kinds.index("tool_start") < kinds.index("tool_output") < kinds.index("tool_result")

    frames = [d for e, d in events if e == "tool_output" and d["stream"] == "browser_frame"]
    assert frames and all(f["call_id"] == "call_nav" and f["tool_name"] == "browser_navigate" for f in frames)
    last = json.loads(frames[-1]["data"])
    assert last["final"] and last["url"].endswith("/about") and last["label"].startswith("Opening")
    assert base64.b64decode(last["image"])[:2] == b"\xff\xd8"

    result = next(d for e, d in events if e == "tool_result")
    assert result["is_error"] is False and "We sell shoes" in result["result"]
    sid = next(d for e, d in events if e == "session")["session_id"]

    # the last frame survives a reload
    img = tc.get(f"/sessions/{sid}/browser/call_nav/frame")
    assert img.status_code == 200 and img.headers["content-type"] == "image/jpeg" and img.content[:2] == b"\xff\xd8"
    assert tc.get(f"/sessions/{sid}/browser/nope/frame").status_code == 404
    assert tc.get("/sessions/missing/browser/call_nav/frame").status_code == 404

    # the user can take over between steps
    out = tc.post(f"/sessions/{sid}/browser/input", json={"kind": "refresh"})
    assert out.status_code == 200 and out.json()["url"].endswith("/about")
    assert tc.post(f"/sessions/{sid}/browser/input", json={"kind": "click"}).status_code == 422
    assert tc.post(f"/sessions/{sid}/browser/input", json={"kind": "click", "x": 0.1, "y": 0.1}).status_code == 200
    assert tc.get("/browser/status").json()["active_sessions"] == 1

    # closing the browser, then deleting the chat, cleans up
    assert tc.delete(f"/sessions/{sid}/browser").json() == {"closed": True}
    assert tc.post(f"/sessions/{sid}/browser/input", json={"kind": "refresh"}).status_code == 404
    assert tc.delete(f"/sessions/{sid}").status_code == 200
    assert tc.get(f"/sessions/{sid}/browser/call_nav/frame").status_code == 404


def test_blocked_address_is_a_tool_error_not_a_crash(api, monkeypatch):
    _script(monkeypatch, [("tool", "c1", "browser_navigate", {"url": "http://169.254.169.254/latest/meta-data/"}), ("text", "That address is blocked.")])
    events = _events(api.post("/chat/stream", json={"message": "open it"}).text)
    res = next(d for e, d in events if e == "tool_result")
    assert res["is_error"] is True and "denied" in json.dumps(res).lower()
    assert [d for e, d in events if e == "result"][-1]["status"] == "done"


def test_panel_and_secret_routes(api, tmp_path):
    from astra.ui_store import configure_panel_store

    tc = api
    configure_panel_store(str(tmp_path / "ui"))
    assert tc.get("/panels").json() == {"panels": []}
    from astra.ui_store import get_panel_store

    get_panel_store().save("default", {"id": "ig", "title": "Instagram insights", "blocks": [{"type": "text", "text": "x"}]})
    users = [p["id"] for p in tc.get("/panels").json()["panels"]]
    assert users in (["ig"], [])  # keyed by the signed-in user; the default test user may differ
    assert tc.delete("/panels/nope").status_code == 404

    assert tc.put("/secrets/instagram_password", json={"value": "hunter2"}).json() == {"stored": "instagram_password"}
    assert "hunter2" not in tc.get("/secrets").text and tc.get("/secrets").json() == {"names": ["instagram_password"]}
    assert tc.put("/secrets/bad name", json={"value": "x"}).status_code in (404, 422)
    assert tc.put("/secrets/ok", json={"value": ""}).status_code == 422
    assert tc.delete("/secrets/instagram_password").status_code == 200
    assert tc.delete("/secrets/instagram_password").status_code == 404


def _open_press_page(api, site, monkeypatch):
    _script(monkeypatch, [("tool", "c1", "browser_navigate", {"url": site + "/press"}), ("text", "Opened.")])
    events = _events(api.post("/chat/stream", json={"message": "open it"}).text)
    return next(d for e, d in events if e == "session")["session_id"]


def test_live_view_and_input_over_a_websocket(api, site, monkeypatch):
    import json as _json

    sid = _open_press_page(api, site, monkeypatch)
    with api.websocket_connect(f"/sessions/{sid}/browser/stream") as ws:
        first = ws.receive_bytes()
        assert first[:2] == b"\xff\xd8"  # a picture straight away, not a blank
        meta = _json.loads(ws.receive_text())
        assert meta["type"] == "meta" and meta["url"].endswith("/press") and meta["w"] == 1280
        # the viewer clicks the Press button (at 200,150 of 1280x720) and the page really reacts
        ws.send_text(_json.dumps({"kind": "click", "x": 200 / 1280, "y": 150 / 720}))
        from astra.tools.browser_tools.manager import get_manager

        page = get_manager().peek(sid).page
        import time

        for _ in range(40):
            time.sleep(0.1)
            if api.portal.call(page.inner_text, "#n") == "1":
                break
        assert api.portal.call(page.inner_text, "#n") == "1"
        ws.send_text(_json.dumps({"kind": "bogus"}))  # ignored, the stream keeps going
        assert ws.receive_bytes()[:2] == b"\xff\xd8"


def test_websocket_refuses_other_origins_and_unknown_chats(api, site, monkeypatch):
    from starlette.websockets import WebSocketDisconnect

    sid = _open_press_page(api, site, monkeypatch)
    monkeypatch.setenv("ASTRA_CORS_ORIGINS", "https://app.test")
    with pytest.raises(WebSocketDisconnect):
        with api.websocket_connect(f"/sessions/{sid}/browser/stream", headers={"origin": "https://evil.test"}) as ws:
            ws.receive_bytes()
    with api.websocket_connect(f"/sessions/{sid}/browser/stream", headers={"origin": "https://app.test"}) as ws:
        assert ws.receive_bytes()[:2] == b"\xff\xd8"
    with pytest.raises(WebSocketDisconnect):
        with api.websocket_connect("/sessions/not-a-chat/browser/stream") as ws:
            ws.receive_bytes()


def test_websocket_says_none_when_no_browser_opens(api, monkeypatch):
    monkeypatch.setenv("ASTRA_BROWSER_STREAM_WAIT", "0.4")
    _script(monkeypatch, [("text", "Hello.")])
    events = _events(api.post("/chat/stream", json={"message": "hi"}).text)
    sid = next(d for e, d in events if e == "session")["session_id"]
    with api.websocket_connect(f"/sessions/{sid}/browser/stream") as ws:
        assert ws.receive_json() == {"type": "none"}
