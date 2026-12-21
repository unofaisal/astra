# astra/attachments.py
"""Files in the conversation: screenshots a tool returns, and files a person attaches.

The harness (astra.agent.conversation) already knows how to put a tool's ``attachments`` in front of the model and to
call an ``attachments_builder`` when it rebuilds the message list. This module is that builder, plus the store behind it.

* **MediaStore** keeps the bytes on disk, content-addressed, one folder per user. A session only ever stores small
  *references* (``{"id", "file_name", "mime_type", "size"}``), never base64 and never a path, so the session database
  stays small and nothing a client sends can name a file outside the store.
* **build_content_parts** turns those references into OpenAI-style content parts: images become ``image_url`` data URLs,
  text-like files are inlined, PDFs become ``file`` parts. With vision off (``ASTRA_VISION=0``, or a model that cannot see
  images) images become a short note instead, and the tool's own text still tells the model what it needs.
* **Old screenshots are dropped from context** (see Conversation.get_messages): a screen is only worth its tokens while
  it is the current one.
"""

from __future__ import annotations

import base64
import hashlib
import mimetypes
import os
import re
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

MAX_FILE_BYTES = 20 * 1024 * 1024
MAX_INLINE_TEXT = 30_000
IMAGE_TYPES = {"image/png", "image/jpeg", "image/webp", "image/gif"}
TEXT_TYPES = {"application/json", "application/xml", "application/x-yaml", "text/csv"}
PDF = "application/pdf"
_SAFE = re.compile(r"[^A-Za-z0-9._-]")
_ID = re.compile(r"^[0-9a-f]{20}\.[a-z0-9]{1,5}$")

# Marks a user message the harness made up to show the model a tool's output (a screenshot). The chat does not draw
# it, and only the newest few keep their pictures.
TOOL_OUTPUT_MARKER = "[tool-output] "


def vision_enabled() -> bool:
    return os.environ.get("ASTRA_VISION", "1").strip().lower() not in ("0", "false", "no", "off")


def _ext(mime: str, name: str) -> str:
    guess = mimetypes.guess_extension(mime) or Path(name).suffix or ".bin"
    return {"jpe": ".jpg", ".jpeg": ".jpg"}.get(guess, guess).lstrip(".").lower()[:5] or "bin"


def allowed_type(mime: str) -> bool:
    return mime in IMAGE_TYPES or mime == PDF or mime.startswith("text/") or mime in TEXT_TYPES


class MediaStore:
    def __init__(self, root: Optional[str] = None) -> None:
        self.root = Path(root or os.environ.get("ASTRA_MEDIA_DIR", "astra_media"))

    def _dir(self, user: Optional[str]) -> Path:
        return self.root / (_SAFE.sub("_", user or "default")[:100] or "default")

    def save(self, user: Optional[str], data: bytes, mime: str, name: str = "file") -> Dict[str, Any]:
        if len(data) > MAX_FILE_BYTES:
            raise ValueError(f"File is too large (limit {MAX_FILE_BYTES // 1_000_000} MB).")
        if not allowed_type(mime):
            raise ValueError(f"Files of type {mime!r} are not supported (images, PDF, text, CSV, JSON).")
        fid = f"{hashlib.sha256(data).hexdigest()[:20]}.{_ext(mime, name)}"
        d = self._dir(user)
        d.mkdir(parents=True, exist_ok=True)
        path = d / fid
        if not path.exists():
            tmp = path.with_suffix(path.suffix + ".tmp")
            tmp.write_bytes(data)
            os.replace(tmp, path)
        return {"id": fid, "user": user or "default", "file_name": _SAFE.sub("_", name)[:120] or "file", "mime_type": mime, "size": len(data)}

    def path(self, user: Optional[str], fid: str) -> Optional[Path]:
        """Where a stored file is, or None. Only ids this store made are accepted, so no path can be smuggled in."""
        if not isinstance(fid, str) or not _ID.match(fid):
            return None
        p = self._dir(user) / fid
        return p if p.is_file() else None

    def read(self, user: Optional[str], fid: str) -> Optional[bytes]:
        p = self.path(user, fid)
        try:
            return p.read_bytes() if p else None
        except OSError:
            return None

    def prune(self, max_age_days: float = 7.0) -> int:
        """Delete files nobody has touched for a while (screenshots add up). Returns how many went."""
        cutoff, gone = time.time() - max_age_days * 86400, 0
        if not self.root.exists():
            return 0
        for f in self.root.glob("*/*"):
            try:
                if f.is_file() and f.stat().st_mtime < cutoff:
                    f.unlink()
                    gone += 1
            except OSError:
                continue
        return gone

    def clean_client_attachments(self, user: Optional[str], raw: Optional[List[Dict[str, Any]]]) -> Optional[List[Dict[str, Any]]]:
        """What a client may attach: references to files it uploaded, rebuilt from our own record (never its paths)."""
        out = []
        for a in (raw or [])[:10]:
            fid = a.get("id") if isinstance(a, dict) else None
            p = self.path(user, fid) if fid else None
            if p is None:
                continue
            mime = mimetypes.guess_type(p.name)[0] or "application/octet-stream"
            out.append({"id": fid, "user": user or "default", "file_name": _SAFE.sub("_", str(a.get("file_name") or p.name))[:120], "mime_type": mime, "size": p.stat().st_size})
        return out or None


def make_builder(store: MediaStore):
    """The ``attachments_builder`` for create_astra(): (text, attachments, allow_images) -> content.
    Every attachment names its owner (``user``) because files are kept per user."""

    def build(text: str, attachments: List[Dict[str, Any]], allow_images: bool = True):
        parts: List[Dict[str, Any]] = []
        notes: List[str] = []
        for a in attachments or []:
            if not isinstance(a, dict):
                continue
            name = str(a.get("file_name") or a.get("id") or "file")
            mime = str(a.get("mime_type") or "")
            data = store.read(a.get("user"), a.get("id", "")) if a.get("id") else None
            if data is None:
                notes.append(f"[{name}: no longer available]")
                continue
            if mime in IMAGE_TYPES:
                if allow_images and vision_enabled():
                    b64 = base64.b64encode(data).decode()
                    parts.append({"type": "image_url", "image_url": {"url": f"data:{mime};base64,{b64}"}})
                else:
                    notes.append(f"[image {name}: not shown, this model cannot see images]")
            elif mime == PDF:
                b64 = base64.b64encode(data).decode()
                parts.append({"type": "file", "file": {"filename": name, "file_data": f"data:{PDF};base64,{b64}"}})
            else:
                body = data.decode("utf-8", errors="replace")
                cut = " …(truncated)" if len(body) > MAX_INLINE_TEXT else ""
                notes.append(f"File {name}:\n```\n{body[:MAX_INLINE_TEXT]}{cut}\n```")
        head = "\n\n".join([t for t in [text, *notes] if t])
        if not parts:
            return head
        return [{"type": "text", "text": head or "(attached)"}, *parts]

    return build


def prune_tool_images(messages: List[Dict[str, Any]], keep: int) -> List[Dict[str, Any]]:
    """Keep pictures only in the newest ``keep`` tool-made user messages; older ones keep their text and lose the image."""
    idx = [
        i for i, m in enumerate(messages)
        if m.get("role") == "user" and isinstance(m.get("content"), list)
        and any(isinstance(p, dict) and p.get("type") == "text" and str(p.get("text", "")).startswith(TOOL_OUTPUT_MARKER) for p in m["content"])
        and any(isinstance(p, dict) and p.get("type") == "image_url" for p in m["content"])
    ]
    for i in idx[: max(0, len(idx) - max(0, keep))]:
        kept = [p for p in messages[i]["content"] if p.get("type") != "image_url"]
        kept.append({"type": "text", "text": "[earlier screenshot omitted to save context]"})
        messages[i] = {**messages[i], "content": kept}
    return messages


_media: Optional[MediaStore] = None


def get_media_store() -> MediaStore:
    """The process-wide store the tools save to and the builder reads from."""
    global _media
    if _media is None:
        _media = MediaStore()
    return _media


def configure_media_store(root: str) -> MediaStore:
    global _media
    _media = MediaStore(root)
    return _media
