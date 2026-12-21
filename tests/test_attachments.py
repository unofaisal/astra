"""File support in the harness: the store, the content builder, old-screenshot pruning, upload routes, and a full
agent run in which a tool's screenshot reaches the model."""
import base64
import io
import json
import os
import threading
from http.server import ThreadingHTTPServer

import pytest

from astra.attachments import TOOL_OUTPUT_MARKER, MediaStore, make_builder, prune_tool_images

PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==")


def test_store_keeps_files_per_user_and_refuses_anything_it_did_not_make(tmp_path):
    s = MediaStore(str(tmp_path))
    a = s.save("ann", PNG, "image/png", "../../evil name.png")
    assert a["file_name"] == ".._.._evil_name.png" or "/" not in a["file_name"]
    assert s.read("ann", a["id"]) == PNG and s.read("bob", a["id"]) is None  # one user's files are not another's
    for forged in ("../ann/" + a["id"], "/etc/passwd", "x.png", a["id"] + "/..", ""):
        assert s.path("ann", forged) is None
    with pytest.raises(ValueError):
        s.save("ann", b"x", "application/x-msdownload", "a.exe")
    with pytest.raises(ValueError):
        s.save("ann", b"x" * (21 * 1024 * 1024), "image/png", "big.png")
    assert s.save("ann", PNG, "image/png", "again.png")["id"] == a["id"]  # same bytes, same file
    # a client can only reference what it uploaded; paths and sizes it claims are ignored
    cleaned = s.clean_client_attachments("ann", [{"id": a["id"], "file_name": "shot.png", "file_path": "/etc/passwd", "size": 1}, {"id": "../x"}, {"file_path": "/etc/passwd"}, "junk"])
    assert cleaned == [{"id": a["id"], "user": "ann", "file_name": "shot.png", "mime_type": "image/png", "size": len(PNG)}]
    assert s.clean_client_attachments("bob", [{"id": a["id"]}]) is None


def test_builder_makes_model_content(tmp_path, monkeypatch):
    s = MediaStore(str(tmp_path))
    img = s.save("u", PNG, "image/png", "p.png")
    txt = s.save("u", b"a,b\n1,2\n", "text/csv", "t.csv")
    pdf = s.save("u", b"%PDF-1.4 x", "application/pdf", "d.pdf")
    build = make_builder(s)
    parts = build("look", [img, txt, pdf], True)
    kinds = [p["type"] for p in parts]
    assert kinds == ["text", "image_url", "file"]
    assert parts[1]["image_url"]["url"].startswith("data:image/png;base64,") and "a,b" in parts[0]["text"] and parts[2]["file"]["filename"] == "d.pdf"
    no_img = build("look", [img], False)  # a model that cannot see: a note, not a broken request
    assert isinstance(no_img, str) and "cannot see images" in no_img
    monkeypatch.setenv("ASTRA_VISION", "0")
    assert isinstance(build("look", [img], True), str)
    gone = build("look", [{"id": "0" * 20 + ".png", "user": "u", "file_name": "old.png", "mime_type": "image/png"}], True)
    assert "no longer available" in gone


def test_only_the_newest_screens_keep_their_picture():
    def shot(n):
        return {"role": "user", "content": [{"type": "text", "text": f"{TOOL_OUTPUT_MARKER}screen {n}"}, {"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{n}"}}]}

    mine = {"role": "user", "content": [{"type": "text", "text": "my photo"}, {"type": "image_url", "image_url": {"url": "data:image/png;base64,Z"}}]}
    msgs = [mine, shot(1), {"role": "assistant", "content": "x"}, shot(2), shot(3), shot(4)]
    out = prune_tool_images(list(msgs), 2)
    has_img = [any(p.get("type") == "image_url" for p in m["content"]) if isinstance(m["content"], list) else False for m in out]
    assert has_img == [True, False, False, False, True, True]  # the person's own photo is never dropped
    assert "earlier screenshot omitted" in json.dumps(out[1]) and f"{TOOL_OUTPUT_MARKER}screen 1" in json.dumps(out[1])  # its words stay


# ── through the real API and agent loop ─────────────────────────────

pytest.importorskip("playwright.async_api")
pytest.importorskip("PIL")
from tests.test_api_browser import _events  # noqa: E402
from tests.test_browser_tools import PAGES, mkcfg  # noqa: E402
import tests.test_computer  # noqa: E402,F401  (adds the /grid test page)
from tests.test_browser_tools import _H  # noqa: E402


@pytest.fixture
def grid():
    srv = ThreadingHTTPServer(("127.0.0.1", 0), _H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{srv.server_address[1]}"
    srv.shutdown()


@pytest.fixture
def app(tmp_path, monkeypatch):
    monkeypatch.setenv("ASTRA_DB_PATH", str(tmp_path / "t.db"))
    monkeypatch.setenv("ASTRA_API_KEY", "fake")
    import importlib

    import examples.api.main as api_main
    from astra.attachments import configure_media_store
    from astra.tools.browser_tools.manager import configure_browser

    configure_media_store(str(tmp_path / "media"))
    configure_browser(mkcfg(allow_private=True, frames_dir=str(tmp_path / "f"), profiles_dir=str(tmp_path / "p"), humanize=False))
    importlib.reload(api_main)
    from fastapi.testclient import TestClient

    with TestClient(api_main.app) as tc:
        yield tc


def script_and_capture(monkeypatch, steps):
    """Like the other scripted models, but records the exact messages sent on every call."""
    from astra.providers.openai_api import OpenAIProvider
    from tests.conftest import _FakeToolCall

    seen, it = [], iter(steps)

    async def fake_generate(self, messages, tools=None, on_token=None, on_reasoning=None):
        seen.append(json.loads(json.dumps(messages)))
        kind, *rest = next(it)
        if kind == "text":
            return {"role": "assistant", "content": rest[0], "model": self.model}, None
        cid, name, args = rest
        msg = {"role": "assistant", "content": "", "model": self.model, "tool_calls": [{"id": cid, "type": "function", "function": {"name": name, "arguments": json.dumps(args)}}]}
        return msg, [_FakeToolCall(cid, name, json.dumps(args))]

    monkeypatch.setattr(OpenAIProvider, "generate", fake_generate)
    return seen


def images_in(messages):
    return [m for m in messages if m["role"] == "user" and isinstance(m["content"], list) and any(p["type"] == "image_url" for p in m["content"])]


def test_a_screenshot_reaches_the_model_and_old_ones_are_dropped(app, grid, monkeypatch):
    monkeypatch.setenv("ASTRA_MAX_TOOL_IMAGES", "1")
    seen = script_and_capture(monkeypatch, [
        ("tool", "c1", "computer", {"actions": [{"action": "goto", "url": grid + "/grid"}]}),
        ("tool", "c2", "computer", {"actions": [{"action": "click", "x": 114, "y": 114}]}),
        ("text", "Done."),
    ])
    events = _events(app.post("/chat/stream", json={"message": "open the grid and press A"}).text)
    assert [d["status"] for e, d in events if e == "result"][-1] == "done"
    assert len(seen) == 3

    # step 2: the model got the tool's words AND the picture
    tool_msg = next(m for m in seen[1] if m["role"] == "tool")
    assert "Actions:" in tool_msg["content"] and "1. ✓ opened" in tool_msg["content"] and 'button "A"' in tool_msg["content"]
    pics = images_in(seen[1])
    assert len(pics) == 1
    text = next(p["text"] for p in pics[0]["content"] if p["type"] == "text")
    assert text.startswith(TOOL_OUTPUT_MARKER)
    url = next(p["image_url"]["url"] for p in pics[0]["content"] if p["type"] == "image_url")
    from PIL import Image

    raw = base64.b64decode(url.split(",", 1)[1])
    assert url.startswith("data:image/jpeg;base64,") and Image.open(io.BytesIO(raw)).size == (1280, 720)

    # step 3: only the newest screen still has its picture; the first keeps its words
    assert len(images_in(seen[2])) == 1
    assert any("earlier screenshot omitted" in json.dumps(m) for m in seen[2])

    # what is stored is small: a reference, never the picture
    sid = next(d for e, d in events if e == "session")["session_id"]
    stored = json.dumps(app.get(f"/sessions/{sid}").json())
    assert "base64" not in stored and ".jpg" in stored
    assert len(stored) < 60_000


def test_a_model_that_cannot_see_still_gets_the_map(app, grid, monkeypatch):
    monkeypatch.setenv("ASTRA_VISION", "0")
    seen = script_and_capture(monkeypatch, [("tool", "c1", "computer", {"actions": [{"action": "goto", "url": grid + "/grid"}]}), ("text", "ok")])
    app.post("/chat/stream", json={"message": "open it"})
    assert images_in(seen[1]) == []  # no picture it cannot read ...
    assert 'button "A"' in next(m for m in seen[1] if m["role"] == "tool")["content"]  # ... but the element list is all there


def test_upload_attach_and_serve_safely(app, monkeypatch):
    up = app.post("/files?name=shot.png", content=PNG, headers={"content-type": "image/png"})
    assert up.status_code == 200
    ref = up.json()
    assert app.get(f"/files/{ref['id']}").content == PNG
    assert app.post("/files?name=x.exe", content=b"MZ", headers={"content-type": "application/x-msdownload"}).status_code == 415
    html = app.post("/files?name=x.html", content=b"<script>alert(1)</script>", headers={"content-type": "text/html"}).json()
    served = app.get(f"/files/{html['id']}")
    assert served.headers["content-type"].startswith("text/plain") and "sandbox" in served.headers["content-security-policy"]
    assert app.get("/files/..%2Fsecret").status_code in (404, 422)

    seen = script_and_capture(monkeypatch, [("text", "I see it.")])
    app.post("/chat/stream", json={"message": "what is this?", "attachments": [{"id": ref["id"], "file_name": "shot.png"}, {"file_path": "/etc/passwd"}]})
    msg = [m for m in seen[0] if m["role"] == "user"][-1]
    assert [p["type"] for p in msg["content"]] == ["text", "image_url"]  # the upload arrived; the forged path did not
    assert "/etc/passwd" not in json.dumps(seen[0])
