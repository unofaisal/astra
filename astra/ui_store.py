# astra/ui_store.py
"""Per-user storage for what the agent puts on the home column and for secrets typed into forms.

Panels are JSON specs (see astra/tools/ui_tools/spec.py) kept in one file per
user under ``ASTRA_UI_DIR`` (default ``astra_ui``), written atomically.

Secrets are passwords and similar values a person types into a chat form. They
live **in this process's memory only**, are never returned by any route or tool
(only their names are listable), and are used by name — for example
``browser_type(ref, secret="instagram_password")``. They are lost when the
server restarts; persisting them (encrypted, for scheduled runs) is a separate decision.
"""

from __future__ import annotations

import json
import os
import re
import tempfile
import threading
from pathlib import Path
from typing import Any, Dict, List, Optional

_SAFE = re.compile(r"[^A-Za-z0-9._-]")
SECRET_NAME = re.compile(r"^[A-Za-z0-9_.-]{1,64}$")
MAX_PANELS = 30
MAX_SECRET_LEN = 4096


class PanelStore:
    def __init__(self, root: Optional[str] = None) -> None:
        self.root = Path(root or os.environ.get("ASTRA_UI_DIR", "astra_ui")) / "panels"
        self._lock = threading.Lock()

    def _path(self, user: Optional[str]) -> Path:
        return self.root / f"{_SAFE.sub('_', user or 'default')[:100]}.json"

    def _read(self, user: Optional[str]) -> List[Dict[str, Any]]:
        try:
            data = json.loads(self._path(user).read_text("utf-8"))
            return data if isinstance(data, list) else []
        except (OSError, ValueError):
            return []

    def _write(self, user: Optional[str], panels: List[Dict[str, Any]]) -> None:
        path = self._path(user)
        path.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=path.parent, suffix=".tmp")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                json.dump(panels, f)
            os.replace(tmp, path)
        finally:
            if os.path.exists(tmp):
                os.unlink(tmp)

    def list(self, user: Optional[str]) -> List[Dict[str, Any]]:
        with self._lock:
            return self._read(user)

    def save(self, user: Optional[str], panel: Dict[str, Any]) -> bool:
        """Insert or replace by id (keeping its place). Returns True if it was new."""
        with self._lock:
            panels = self._read(user)
            for i, p in enumerate(panels):
                if p.get("id") == panel["id"]:
                    panels[i] = panel
                    self._write(user, panels)
                    return False
            if len(panels) >= MAX_PANELS:
                raise ValueError(f"At most {MAX_PANELS} panels. Delete one first.")
            panels.append(panel)
            self._write(user, panels)
            return True

    def delete(self, user: Optional[str], panel_id: str) -> bool:
        with self._lock:
            panels = self._read(user)
            kept = [p for p in panels if p.get("id") != panel_id]
            if len(kept) == len(panels):
                return False
            self._write(user, kept)
            return True


class SecretStore:
    def __init__(self) -> None:
        self._by_user: Dict[str, Dict[str, str]] = {}
        self._lock = threading.Lock()

    def put(self, user: Optional[str], name: str, value: str) -> None:
        if not SECRET_NAME.match(name):
            raise ValueError("Secret names use letters, digits, '_', '.' and '-' (max 64).")
        if not value or len(value) > MAX_SECRET_LEN:
            raise ValueError(f"A secret must be 1 to {MAX_SECRET_LEN} characters.")
        with self._lock:
            self._by_user.setdefault(user or "default", {})[name] = value

    def get(self, user: Optional[str], name: str) -> Optional[str]:
        with self._lock:
            return self._by_user.get(user or "default", {}).get(name)

    def names(self, user: Optional[str]) -> List[str]:
        with self._lock:
            return sorted(self._by_user.get(user or "default", {}))

    def delete(self, user: Optional[str], name: str) -> bool:
        with self._lock:
            return self._by_user.get(user or "default", {}).pop(name, None) is not None


_panels: Optional[PanelStore] = None
_secrets = SecretStore()


def get_panel_store() -> PanelStore:
    global _panels
    if _panels is None:
        _panels = PanelStore()
    return _panels


def configure_panel_store(root: str) -> PanelStore:
    global _panels
    _panels = PanelStore(root)
    return _panels


def get_secret_store() -> SecretStore:
    return _secrets
