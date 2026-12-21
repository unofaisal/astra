"""Add, test, edit and remove MCP servers while the app runs.

McpSource already knows how to connect servers, register their tools,
quarantine tools that silently change, and reconnect. This adds the missing
operational layer a UI needs on top of it: persistence (McpServerStore),
validation, "does this actually connect?" before anything is saved, and a
JSON-friendly view of each server.

Ordering rule that keeps disk and reality in step: a server is written to the
store only AFTER it connected, and removed from the store only AFTER it was
disconnected. A failed add/edit therefore changes nothing.

Everything here must run on the event loop that owns the MCP connections
(your app's long-lived loop, e.g. the FastAPI lifespan loop).
"""

from __future__ import annotations

import asyncio
import ipaddress
import logging
import socket
import time
from typing import Any, Iterable, Optional
from urllib.parse import urlsplit

from ..storage.base import ConcurrentModificationError
from .mcp_oauth import SIGN_IN_TIMEOUT, RecordTokenStorage, SignInCoordinator, SignInFlow
from .mcp_source import (
    McpServerConfig,
    McpSource,
    OAuthRequired,
    SignInDenied,
    _leaves,
    diagnose_http,
    explain_connect_error,
    inspect_oauth,
    probe_server,
    server_wants_oauth,
)
from .mcp_store import McpConfigError, McpServerRecord, McpServerStore, validate_headers, validate_url

logger = logging.getLogger(__name__)

CONNECT_TIMEOUT = 15.0
CALL_TIMEOUT = 60.0


class McpManagerError(Exception):
    """kind: invalid | exists | missing | readonly | connect | unavailable | conflict | sign_in"""

    def __init__(self, kind: str, message: str, steps: Optional[list] = None) -> None:
        super().__init__(message)
        self.kind = kind
        self.steps = steps or []  # per-step results of a sign-in check, when we ran one


def _is_link_local(ip: ipaddress._BaseAddress) -> bool:
    return ip.is_link_local or ip.is_multicast or ip.is_unspecified or str(ip) == "fd00:ec2::254"


async def check_host(url: str, *, allow_private: bool) -> None:
    """Refuse hosts a web form must never be able to point the server at.
    Always blocked: link-local addresses (cloud metadata services live at
    169.254.169.254), multicast and unspecified. Loopback and private
    ranges are allowed by default — a local MCP server is the common
    development case — unless ``allow_private=False`` (use that when this
    API is reachable by people you don't trust)."""
    host = urlsplit(url).hostname or ""
    try:
        infos = await asyncio.get_running_loop().getaddrinfo(host, None, type=socket.SOCK_STREAM)
    except OSError:
        raise McpManagerError("connect", "Couldn't resolve that host name. Check the address.")
    for info in infos:
        ip = ipaddress.ip_address(info[4][0].split("%")[0])
        if _is_link_local(ip):
            raise McpManagerError("invalid", "That address is not allowed (link-local / metadata range).")
        if not allow_private and (ip.is_private or ip.is_loopback):
            raise McpManagerError("invalid", "Private and local addresses are disabled on this server.")


def _config(rec: McpServerRecord, *, auth: Any = None, connect_timeout: float = CONNECT_TIMEOUT) -> McpServerConfig:
    return McpServerConfig(
        name=rec.name,
        url=rec.url,
        headers=dict(rec.headers) or None,
        auth=auth,
        deny=list(rec.deny),
        connect_timeout=connect_timeout,
        timeout=CALL_TIMEOUT,
    )


class McpManager:
    def __init__(
        self,
        source: McpSource,
        store: McpServerStore,
        *,
        allow_private_hosts: bool = True,
        static: Optional[Iterable[str]] = None,
        sign_in_timeout: float = SIGN_IN_TIMEOUT,
    ) -> None:
        self.source = source
        self.store = store
        self.allow_private_hosts = allow_private_hosts
        self._lock = asyncio.Lock()  # one structural change at a time
        # Servers from AstraSettings.mcp_servers (a config file, possibly
        # stdio): shown, but never editable from here.
        self._static = set(source.configs if static is None else static)
        self.signins = SignInCoordinator(timeout=sign_in_timeout)
        self._needs_sign_in: set[str] = set()  # lower-cased names whose stored login no longer works

    # ── startup ─────────────────────────────────────────────────
    async def load(self) -> dict[str, str]:
        """Connect every enabled stored server. A server that is down must
        not stop the app (or the other servers) from starting: failures are
        recorded and visible in the UI, and can be retried with refresh().
        Signed-in servers reconnect with their stored tokens; if those no
        longer work the server shows "sign in again" (nobody is here to log in)."""
        errors: dict[str, str] = {}
        recs = [r for r in self.store.list_servers() if r.enabled and r.name not in self.source.configs]
        results = await asyncio.gather(*(self._connect(r) for r in recs), return_exceptions=True)
        for rec, res in zip(recs, results):
            if isinstance(res, BaseException):
                errors[rec.name] = str(res) if isinstance(res, McpManagerError) else explain_connect_error(res)
                self.source.errors[rec.name] = errors[rec.name]
                # Keep the config so refresh() can retry it.
                self.source.configs.setdefault(rec.name, _config(rec, auth=self._quiet_auth(rec)))
                logger.warning("MCP server '%s' failed to connect at startup: %s", rec.name, errors[rec.name])
        return errors

    def _persister(self, name: str):
        """Called whenever the SDK refreshes tokens: write them to the store."""

        def persist(data: dict) -> None:
            rec = self.store.get(name)
            if rec is None:
                return
            rec.oauth_data = dict(data)
            self._save(rec)

        return persist

    def _quiet_auth(self, rec: McpServerRecord) -> Any:
        """Non-interactive OAuth for reconnects: reuse and refresh stored
        tokens, never open a login."""
        if not rec.oauth:
            return None
        storage = RecordTokenStorage(rec.oauth_data, self._persister(rec.name))
        return self.signins.provider(rec.url, storage, flow=None)

    async def _connect(self, rec: McpServerRecord) -> list[str]:
        await check_host(rec.url, allow_private=self.allow_private_hosts)
        try:
            names = await self.source.add_server(_config(rec, auth=self._quiet_auth(rec)))
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001
            raise await self._translate(exc, rec.url, rec.headers, oauth=rec.oauth, name=rec.name)
        self._needs_sign_in.discard(rec.name.lower())
        return names

    async def _translate(
        self,
        exc: BaseException,
        url: str,
        headers: dict[str, str],
        *,
        oauth: bool = False,
        name: Optional[str] = None,
    ) -> McpManagerError:
        """Turn a connect failure into the clearest message we can give.
        ``name`` (a saved server) is marked "needs sign-in" when its stored
        login stopped working."""
        msg = explain_connect_error(exc)
        leaves = list(_leaves(exc))
        if any(isinstance(e, OAuthRequired) for e in leaves):
            if name and not any(isinstance(e, SignInDenied) for e in leaves):
                self._needs_sign_in.add(name.lower())
            return McpManagerError("sign_in", msg)
        if msg.startswith("Couldn't connect ("):  # the SDK's generic error: ask the server what it said
            msg = await diagnose_http(url, headers) or msg
        if not oauth and msg.startswith("The server rejected the credentials") and await server_wants_oauth(url):
            # The server wants a login. Before telling the person to use it, check
            # that sign-in can actually work from here, so a broken setup is
            # reported now instead of after they press the button.
            report = await inspect_oauth(url)
            if report["failed"]:
                return McpManagerError(
                    "connect",
                    f"The server asks you to sign in, but this backend can't complete it: "
                    f"{report['failed']['name']} — {report['failed']['detail']}.",
                    report["steps"],
                )
            return McpManagerError(
                "sign_in",
                "This server asks you to sign in. Choose “Sign in” as the authentication method.",
                report["steps"],
            )
        if oauth and (msg.startswith("Couldn't reach") or msg.startswith("Couldn't connect (")):
            # A sign-in attempt failed at the network level: find which step.
            report = await inspect_oauth(url)
            if report["failed"]:
                msg = f"Sign-in setup problem: {report['failed']['name']} — {report['failed']['detail']}."
            return McpManagerError("connect", msg, report["steps"])
        kind = "unavailable" if "isn't installed" in msg else "connect"
        return McpManagerError(kind, msg)

    # ── helpers ─────────────────────────────────────────────────
    def _record(self, name: str, *, allow_signin: bool = False) -> McpServerRecord:
        if name in self._static:
            raise McpManagerError("readonly", f"'{name}' comes from the server's config file and can't be changed here.")
        rec = self.store.get(name)
        if rec is None:
            raise McpManagerError("missing", f"MCP server '{name}' not found.")
        flow = self.signins.get(name)
        if flow is not None and flow.active and not allow_signin:
            raise McpManagerError("conflict", f"'{name}' is waiting for you to finish signing in.")
        return rec

    def _save(self, rec: McpServerRecord) -> None:
        rec.version += 1
        rec.updated_at = time.time()
        try:
            self.store.save(rec)
        except ConcurrentModificationError as exc:
            raise McpManagerError("conflict", str(exc))

    async def _guarded(self, coro) -> Any:
        try:
            return await coro
        except McpManagerError:
            raise
        except McpConfigError as exc:
            raise McpManagerError("invalid", str(exc))
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001
            msg = explain_connect_error(exc)
            kind = "unavailable" if "isn't installed" in msg else "connect"
            raise McpManagerError(kind, msg)

    # ── test connection ─────────────────────────────────────────
    async def probe(self, url: str, headers: Optional[dict[str, Optional[str]]] = None, *, name: str | None = None) -> list[dict]:
        """Connect once and return the server's tools, registering nothing.
        ``headers`` values of None mean "the value already saved for
        ``name``" (so an edit form can test without re-entering a secret)."""
        async def go():
            u = validate_url(url)
            merged = self._merge_headers(headers or {}, self.store.get(name) if name else None)
            await check_host(u, allow_private=self.allow_private_hosts)
            cfg = McpServerConfig(name="probe", url=u, headers=merged or None, connect_timeout=CONNECT_TIMEOUT, timeout=CALL_TIMEOUT)
            try:
                return await probe_server(cfg)
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # noqa: BLE001
                raise await self._translate(exc, u, merged)

        return await self._guarded(go())

    @staticmethod
    def _merge_headers(new: dict[str, Optional[str]], existing: McpServerRecord | None) -> dict[str, str]:
        out: dict[str, str] = {}
        for k, v in new.items():
            if v is None:
                saved = (existing.headers if existing else {}).get(k)
                if saved is None:
                    raise McpConfigError(f"Header '{k}' has no saved value; enter one.")
                out[k] = saved
            else:
                out[k] = v
        return validate_headers(out)

    # ── add / edit / remove ─────────────────────────────────────
    def _ensure_free(self, name: str) -> None:
        if name in self.source.configs or self.store.get(name) is not None:
            raise McpManagerError("exists", f"A server named '{name}' already exists.")
        flow = self.signins.get(name)
        if flow is not None:
            if flow.active:
                raise McpManagerError("exists", f"'{name}' is already waiting for sign-in.")
            self.signins.flows.pop(name.lower(), None)  # a failed earlier attempt: start over

    async def add(
        self,
        name: str,
        url: str,
        headers: Optional[dict[str, str]] = None,
        *,
        oauth: bool = False,
        redirect_uri: Optional[str] = None,
    ) -> Optional[SignInFlow]:
        """Connect and save a server. Returns None when it is connected, or
        a SignInFlow when the person must first log in at the server's own
        page (oauth=True): open ``flow.authorization_url``; the connection
        finishes by itself after they approve, and the server then shows up
        as connected."""

        async def go():
            async with self._lock:
                rec = McpServerRecord(name=name, url=url, headers=dict(headers or {}), oauth=oauth)
                rec.validate()
                self._ensure_free(rec.name)
                if oauth:
                    return await self._begin_sign_in(rec, redirect_uri, existing=False)
                await self._connect(rec)  # raises (and leaves nothing behind) if it can't connect
                try:
                    self._save(rec)
                except BaseException:
                    await self.source.remove_server(rec.name)
                    raise
                return None

        return await self._guarded(go())

    # ── interactive sign-in ─────────────────────────────────────
    async def _begin_sign_in(self, rec: McpServerRecord, redirect_uri: Optional[str], *, existing: bool) -> Optional[SignInFlow]:
        if not redirect_uri:
            raise McpManagerError("invalid", "Signing in needs the address the login page should return to.")
        await check_host(rec.url, allow_private=self.allow_private_hosts)
        data: dict = {}
        if existing:
            # Keep the registration we already have, but only if it was made for THIS return address.
            ci = (rec.oauth_data or {}).get("client_info")
            if ci and redirect_uri in (ci.get("redirect_uris") or []):
                data["client_info"] = ci
        storage = RecordTokenStorage(data)  # persisted by the final save, then by _persister on refresh
        flow = self.signins.create(rec.name, rec.url, redirect_uri, existing=existing)
        provider = self.signins.provider(rec.url, storage, flow=flow, redirect_uri=redirect_uri)
        flow.task = asyncio.create_task(self._run_sign_in(flow, rec, storage, provider), name=f"astra-mcp-signin-{rec.name}")

        # Wait only until we know what to show the person: a login URL, or
        # the answer that no login was needed (or that it failed outright).
        waiter = asyncio.ensure_future(flow.url_ready.wait())
        try:
            await asyncio.wait({waiter, flow.task}, return_when=asyncio.FIRST_COMPLETED, timeout=CONNECT_TIMEOUT)
        finally:
            waiter.cancel()
        if flow.state == "waiting":
            return flow
        if flow.state == "completed":
            return None  # the server needed no sign-in
        if flow.state == "failed":
            self.signins.flows.pop(rec.name.lower(), None)
            raise McpManagerError(flow.error_kind, flow.error or "Couldn't connect.")
        await self.signins.cancel(rec.name)
        raise McpManagerError("connect", "The server didn't respond in time.")

    async def _run_sign_in(self, flow: SignInFlow, rec: McpServerRecord, storage: RecordTokenStorage, provider: Any) -> None:
        """The background half: connects (which blocks until the person has
        logged in), then saves. Never raises — the outcome is recorded on the
        flow, because nobody awaits this task once the login URL was handed out."""
        cfg = _config(rec, auth=provider, connect_timeout=self.signins.timeout + CONNECT_TIMEOUT)
        try:
            await self.source.add_server(cfg)
            rec.oauth = True
            rec.oauth_data = storage.data
            try:
                self._save(rec)
            except BaseException:
                await self.source.remove_server(rec.name)
                raise
            storage._on_change = self._persister(rec.name)  # refreshed tokens are saved from now on
            cfg.auth = self._quiet_auth(rec)  # later reconnects reuse/refresh tokens; they never open a login
            self._needs_sign_in.discard(rec.name.lower())
            self.signins.finish(flow)
        except asyncio.CancelledError:
            self.signins.finish(flow, error="Sign-in was cancelled.")
            raise
        except BaseException as exc:  # noqa: BLE001
            err = await self._translate(exc, rec.url, {}, oauth=True)
            logger.info("MCP sign-in for '%s' did not complete: %s", rec.name, err)
            self.signins.finish(flow, error=str(err), kind=err.kind)

    async def authorize(self, name: str, redirect_uri: str) -> Optional[SignInFlow]:
        """Sign in again to a saved server whose login stopped working."""

        async def go():
            async with self._lock:
                rec = self._record(name, allow_signin=True)
                if not rec.oauth:
                    raise McpManagerError("invalid", "This server doesn't use sign-in.")
                if not rec.enabled:
                    raise McpManagerError("invalid", "This server is disabled. Enable it first.")
                active = self.signins.get(name)
                if active is not None and active.active:
                    return active
                self.signins.flows.pop(name.lower(), None)
                if rec.name in self.source.configs:
                    await self.source.remove_server(rec.name)
                return await self._begin_sign_in(rec, redirect_uri, existing=True)

        return await self._guarded(go())

    def complete_sign_in(
        self,
        state: str,
        *,
        code: Optional[str] = None,
        error: Optional[str] = None,
        description: Optional[str] = None,
        iss: Optional[str] = None,
    ) -> Optional[SignInFlow]:
        """The login page sent the browser back with a code (or a refusal)."""
        return self.signins.deliver(state, code=code, error=error, description=description, iss=iss)

    # ── edit / enable / remove ──────────────────────────────────
    async def update(self, name: str, url: str, headers: dict[str, Optional[str]], enabled: Optional[bool] = None) -> None:
        async def go():
            async with self._lock:
                old = self._record(name)
                if old.oauth:
                    raise McpManagerError(
                        "invalid", "A signed-in server's address can't be edited. Remove it and add it again."
                    )
                new = McpServerRecord(
                    name=old.name,
                    url=url,
                    headers=self._merge_headers(headers, old),
                    enabled=old.enabled if enabled is None else enabled,
                    deny=list(old.deny),
                    created_at=old.created_at,
                    version=old.version,
                )
                new.validate()
                was_connected = old.name in self.source.conns or old.name in self.source.configs
                if was_connected:
                    await self.source.remove_server(old.name)
                if new.enabled:
                    try:
                        await self._connect(new)
                    except BaseException:
                        if old.enabled:  # put the previous, working definition back
                            try:
                                await self._connect(old)
                            except BaseException:  # noqa: BLE001
                                logger.warning("MCP server '%s': could not restore the previous connection", old.name)
                        raise
                self._save(new)

        await self._guarded(go())

    async def set_enabled(self, name: str, enabled: bool) -> None:
        async def go():
            async with self._lock:
                rec = self._record(name)
                if rec.enabled == enabled:
                    return
                if enabled:
                    await self._connect(rec)
                else:
                    await self.source.remove_server(rec.name)
                rec.enabled = enabled
                try:
                    self._save(rec)
                except BaseException:
                    if enabled:
                        await self.source.remove_server(rec.name)
                    raise

        await self._guarded(go())

    async def remove(self, name: str) -> None:
        """Remove a server — or abandon a sign-in that is still waiting."""

        async def go():
            async with self._lock:
                if name in self._static:
                    raise McpManagerError("readonly", f"'{name}' comes from the server's config file and can't be changed here.")
                rec = self.store.get(name)
                flow = self.signins.get(name)
                if rec is None and flow is None:
                    raise McpManagerError("missing", f"MCP server '{name}' not found.")
                await self.signins.cancel(name)
                if rec is not None:
                    await self.source.remove_server(rec.name)
                    self.store.delete(rec.name)
                self._needs_sign_in.discard(name.lower())

        await self._guarded(go())

    # ── tool controls ───────────────────────────────────────────
    async def set_denied(self, name: str, denied: list[str]) -> None:
        async def go():
            async with self._lock:
                rec = self._record(name)
                rec.deny = sorted(set(denied))
                if rec.name in self.source.configs:
                    await self.source.set_deny(rec.name, rec.deny)
                self._save(rec)

        await self._guarded(go())

    async def refresh(self, name: str) -> None:
        """Reconnect if needed and re-read the server's tools."""

        async def go():
            async with self._lock:
                rec = self._record(name)
                if not rec.enabled:
                    raise McpManagerError("invalid", "This server is disabled. Enable it first.")
                await check_host(rec.url, allow_private=self.allow_private_hosts)
                try:
                    if rec.name not in self.source.configs:
                        await self.source.add_server(_config(rec, auth=self._quiet_auth(rec)))
                    else:
                        await self.source.reconnect(rec.name)
                except asyncio.CancelledError:
                    raise
                except Exception as exc:  # noqa: BLE001
                    raise await self._translate(exc, rec.url, rec.headers, oauth=rec.oauth, name=rec.name)
                self.source.errors.pop(rec.name, None)
                self._needs_sign_in.discard(rec.name.lower())

        await self._guarded(go())

    async def trust(self, name: str) -> None:
        """Accept tools quarantined for changing since first connect."""

        async def go():
            async with self._lock:
                rec = self._record(name)
                await self.source.trust(rec.name)

        await self._guarded(go())

    # ── views ───────────────────────────────────────────────────
    def _view(
        self,
        name: str,
        *,
        url: str,
        header_names: list[str],
        enabled: bool,
        origin: str,
        oauth: bool = False,
    ) -> dict:
        st = self.source.server_state(name)
        flow = self.signins.get(name)
        needs = name.lower() in self._needs_sign_in
        error = st["error"]
        auth_url = None
        if flow is not None and flow.active:
            status, error, auth_url = "signing_in", None, flow.authorization_url
        elif flow is not None and flow.state == "failed":
            status, error = "error", flow.error
        elif not enabled:
            status = "disabled"
        elif st["connected"]:
            status = "connected"
        else:
            status = "error"
        return {
            "name": name,
            "url": url,
            "source": origin,  # "ui" (editable) | "config" (read-only)
            "enabled": enabled,
            "status": status,  # connected | error | disabled | signing_in
            "error": error if status == "error" else None,
            "auth": "oauth" if oauth else ("headers" if header_names else "none"),
            "needs_sign_in": bool(oauth and needs and status == "error"),
            "authorization_url": auth_url,
            "headers": sorted(header_names),  # names only — never the values
            "tools": st["tools"],
            "quarantined": [{"name": k, "reason": v} for k, v in st["quarantined"].items()],
        }

    def views(self) -> list[dict]:
        self.signins.prune()
        out: list[dict] = []
        for name in sorted(self._static):
            cfg = self.source.configs.get(name)
            if cfg is None:
                continue
            out.append(
                self._view(name, url=cfg.url or "(local command)", header_names=list((cfg.headers or {}).keys()), enabled=True, origin="config")
            )
        saved = set()
        for rec in self.store.list_servers():
            if rec.name in self._static:
                continue
            saved.add(rec.name.lower())
            out.append(self._view(rec.name, url=rec.url, header_names=list(rec.headers), enabled=rec.enabled, origin="ui", oauth=rec.oauth))
        # A sign-in for a server that isn't saved yet (still waiting, or just failed).
        for key, flow in list(self.signins.flows.items()):
            if key not in saved:
                out.append(self._view(flow.name, url=flow.url, header_names=[], enabled=True, origin="ui", oauth=True))
        return out

    def view(self, name: str) -> dict:
        for v in self.views():
            if v["name"].lower() == name.lower():
                return v
        raise McpManagerError("missing", f"MCP server '{name}' not found.")
