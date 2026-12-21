"""MCP (Model Context Protocol) as a tool *source*.

Any MCP server — in any language — becomes astra tools with zero glue
code: ``tools/list`` is turned into ``Tool`` objects and each call is
forwarded with ``tools/call``.  Built on the official ``mcp`` Python SDK
(optional extra: ``pip install astra[mcp]``); works with both the 1.x
(camelCase) and 2.x (snake_case) SDK generations.

Design points
  * One long-lived background task per server owns the transport (anyio
    cancel scopes must be entered/exited in the same task).  Calls from
    any task are multiplexed over the one session.
  * Tools are namespaced ``<server>__<tool>`` (collision-free, valid
    provider tool names).
  * **Schema pinning / rug-pull protection**: a tool whose description or
    schema changes after first connect is quarantined (removed) unless the
    server config says ``on_schema_change="warn"``; ``pin`` lets you pin
    expected schema hashes up front.  Tool descriptions are prompt-injected
    into the model, so a silent change is an attack surface.
  * Server-declared annotations (readOnlyHint…) are hints from a possibly
    untrusted party: ignored unless ``trust_annotations=True``.
  * stdio servers get a minimal environment (SDK defaults + ``env`` +
    named ``env_from_host`` variables) — never the whole host environment.
  * Per-call timeout, circuit breaker, per-server concurrency cap.
  * ``list_tools`` cache hints (``ttl_ms``) drive periodic refresh.

MCP connections are bound to the event loop that started them, so call
``await source.start(registry)`` from your app's long-lived loop (e.g. a
FastAPI lifespan) and ``await source.aclose()`` on shutdown.
"""

from __future__ import annotations

import asyncio
import hashlib
import logging
import os
import re
import time
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional

from .core import (
    TIMEOUT,
    TOOL_ERROR,
    UNAVAILABLE,
    Tool,
    ToolAnnotations,
    ToolContext,
    ToolError,
    ToolResult,
)

logger = logging.getLogger(__name__)


def _g(obj: Any, *names: str, default: Any = None) -> Any:
    """Attribute access tolerant of SDK camelCase vs snake_case."""
    for n in names:
        if isinstance(obj, dict):
            if n in obj:
                return obj[n]
        elif hasattr(obj, n):
            return getattr(obj, n)
    return default


@dataclass
class McpServerConfig:
    name: str
    # stdio transport
    command: Optional[str] = None
    args: List[str] = field(default_factory=list)
    env: Optional[Dict[str, str]] = None
    env_from_host: List[str] = field(default_factory=list)
    cwd: Optional[str] = None
    # streamable-HTTP transport
    url: Optional[str] = None
    headers: Optional[Dict[str, str]] = None
    # An httpx-style Auth object for the HTTP transport (e.g. the MCP SDK's
    # OAuthClientProvider for servers that need an interactive sign-in).
    auth: Any = None
    # behaviour
    prefix: Optional[str] = None
    toolset: Optional[str] = None
    timeout: float = 60.0
    connect_timeout: float = 30.0
    allow: Optional[List[str]] = None
    deny: List[str] = field(default_factory=list)
    pin: Optional[Dict[str, str]] = None  # remote tool name -> expected schema hash
    on_schema_change: str = "block"  # block | warn
    trust_annotations: bool = False
    deferred: bool = False
    max_concurrency: Optional[int] = None
    refresh_seconds: Optional[float] = None  # None → follow server ttl_ms (min 60s), 0 → never


def _sanitize(name: str) -> str:
    return re.sub(r"[^A-Za-z0-9_\-]", "_", name)


def namespaced(prefix: str, tool: str) -> str:
    full = f"{_sanitize(prefix)}__{_sanitize(tool)}"
    if len(full) > 64:
        digest = hashlib.sha1(full.encode()).hexdigest()[:8]
        full = full[:55] + "_" + digest
    return full


def schema_digest(name: str, description: str, schema: Any) -> str:
    import json

    blob = json.dumps({"n": name, "d": description or "", "s": schema}, sort_keys=True, default=str)
    return hashlib.sha256(blob.encode()).hexdigest()


class OAuthRequired(Exception):
    """The server needs the user to sign in and nobody can do that right now
    (startup reconnect, or a token refresh that failed)."""


class SignInDenied(OAuthRequired):
    """The user refused, or the sign-in expired before it was completed."""


class _Connection:
    """One MCP server: a background task owns the transport + session."""

    def __init__(self, cfg: McpServerConfig) -> None:
        self.cfg = cfg
        self.session: Any = None
        self._task: Optional[asyncio.Task] = None
        self._ready: Optional[asyncio.Future] = None
        self._stop: Optional[asyncio.Event] = None
        self.last_error: Optional[str] = None

    @property
    def connected(self) -> bool:
        return self.session is not None and self._task is not None and not self._task.done()

    async def connect(self) -> None:
        loop = asyncio.get_running_loop()
        self._ready = loop.create_future()
        self._stop = asyncio.Event()
        self._task = loop.create_task(self._run(), name=f"astra-mcp-{self.cfg.name}")
        try:
            await asyncio.wait_for(asyncio.shield(self._ready), self.cfg.connect_timeout)
        except BaseException:
            await self.close()
            raise

    async def _run(self) -> None:
        try:
            try:
                from mcp import ClientSession
            except ImportError as exc:  # pragma: no cover
                raise RuntimeError("MCP support requires the 'mcp' package (pip install astra[mcp])") from exc
            async with self._transport() as streams:
                read, write = streams[0], streams[1]
                async with ClientSession(read, write) as session:
                    init = getattr(session, "initialize", None) or getattr(session, "discover")
                    await init()
                    self.session = session
                    if self._ready and not self._ready.done():
                        self._ready.set_result(True)
                    await self._stop.wait()  # type: ignore[union-attr]
        except BaseException as exc:  # noqa: BLE001 - surface anything to connect()
            self.last_error = f"{type(exc).__name__}: {exc}"
            if self._ready and not self._ready.done():
                self._ready.set_exception(exc if isinstance(exc, Exception) else RuntimeError(str(exc)))
            if not isinstance(exc, (asyncio.CancelledError, Exception)):
                raise
        finally:
            self.session = None

    def _transport(self):
        cfg = self.cfg
        if cfg.command:
            from mcp import StdioServerParameters
            from mcp.client.stdio import stdio_client

            env = dict(cfg.env or {})
            for name in cfg.env_from_host:
                if name in os.environ:
                    env[name] = os.environ[name]
            params = StdioServerParameters(command=cfg.command, args=list(cfg.args), env=env or None, cwd=cfg.cwd)
            return stdio_client(params)
        if cfg.url:
            try:  # SDK 2.x
                from mcp.client.streamable_http import create_mcp_http_client, streamable_http_client

                if cfg.headers or cfg.auth is not None:
                    client = create_mcp_http_client(headers=cfg.headers, auth=cfg.auth)
                    return streamable_http_client(cfg.url, http_client=client)
                return streamable_http_client(cfg.url)
            except ImportError:  # SDK 1.x
                from mcp.client.streamable_http import streamablehttp_client  # type: ignore

                return streamablehttp_client(cfg.url, headers=cfg.headers, auth=cfg.auth)
        raise ValueError(f"MCP server '{cfg.name}' needs either 'command' (stdio) or 'url' (HTTP)")

    async def close(self) -> None:
        if self._stop is not None:
            self._stop.set()
        if self._task is not None:
            try:
                await asyncio.wait_for(asyncio.shield(self._task), 5.0)
            except BaseException:
                self._task.cancel()
                try:
                    await self._task
                except BaseException:
                    pass
        self.session = None

    async def list_tools(self) -> tuple[list, Optional[int]]:
        tools: list = []
        cursor = None
        ttl = None
        while True:
            params = None
            if cursor:
                try:
                    from mcp import types as mt

                    params = mt.PaginatedRequestParams(cursor=cursor)
                except Exception:
                    params = None
            res = await self.session.list_tools(params=params) if params is not None else await self.session.list_tools()
            tools += list(_g(res, "tools", default=[]))
            ttl = _g(res, "ttl_ms", "ttlMs", default=ttl)
            cursor = _g(res, "next_cursor", "nextCursor")
            if not cursor:
                return tools, ttl

    async def call(self, name: str, args: Dict[str, Any], timeout: Optional[float]) -> Any:
        if not self.connected:
            raise ConnectionError("MCP server not connected")
        kwargs: Dict[str, Any] = {}
        if timeout is not None:
            kwargs["read_timeout_seconds"] = timeout
            try:
                from datetime import timedelta  # 1.x expects a timedelta

                import inspect as _i

                ann = str(_i.signature(self.session.call_tool).parameters["read_timeout_seconds"].annotation)
                if "timedelta" in ann:
                    kwargs["read_timeout_seconds"] = timedelta(seconds=timeout)
            except Exception:
                pass
        return await self.session.call_tool(name, args, **kwargs)


def _result_to_content(res: Any) -> Any:
    structured = _g(res, "structured_content", "structuredContent")
    blocks = _g(res, "content", default=[]) or []
    texts: List[str] = []
    for b in blocks:
        btype = _g(b, "type")
        if btype == "text":
            texts.append(str(_g(b, "text", default="")))
        elif btype == "image":
            texts.append(f"[image: {_g(b, 'mime_type', 'mimeType', default='image')}, not shown]")
        elif btype == "resource":
            res_ = _g(b, "resource")
            txt = _g(res_, "text")
            texts.append(str(txt) if txt else f"[resource: {_g(res_, 'uri', default='?')}]")
        elif btype == "resource_link":
            texts.append(f"[resource link: {_g(b, 'uri', default='?')}]")
        else:
            texts.append(f"[{btype or 'content'}]")
    text = "\n".join(t for t in texts if t)
    if structured is not None and (not text or text.strip().startswith(("{", "["))):
        return structured
    return text


class McpHandler:
    def __init__(self, conn: _Connection, remote_name: str, source: "McpSource") -> None:
        self.conn = conn
        self.remote_name = remote_name
        self.source = source

    async def __call__(self, args: Dict[str, Any], ctx: ToolContext) -> Any:
        timeout = self.conn.cfg.timeout
        remaining = ctx.remaining()
        if remaining is not None:
            timeout = min(timeout, max(0.1, remaining))
        try:
            res = await self.conn.call(self.remote_name, args, timeout)
        except asyncio.CancelledError:
            raise
        except ConnectionError as exc:
            await self.source._maybe_reconnect(self.conn)
            raise ToolError(f"MCP server '{self.conn.cfg.name}' is not connected: {exc}", error_type=UNAVAILABLE, retryable=True)
        except Exception as exc:  # noqa: BLE001
            msg = str(exc)
            low = msg.lower()
            if "timed out" in low or isinstance(exc, (asyncio.TimeoutError, TimeoutError)):
                raise ToolError(f"MCP call '{self.remote_name}' timed out after {timeout:.0f}s", error_type=TIMEOUT, retryable=True)
            if "closed" in low or "broken" in low or type(exc).__name__ in ("ClosedResourceError", "BrokenResourceError", "EndOfStream"):
                await self.source._maybe_reconnect(self.conn)
                raise ToolError(f"MCP server '{self.conn.cfg.name}' connection lost: {msg}", error_type=UNAVAILABLE, retryable=True)
            raise ToolError(f"MCP error: {msg}", error_type=TOOL_ERROR)
        if _g(res, "is_error", "isError", default=False):
            raise ToolError(str(_result_to_content(res)) or "MCP tool reported an error", error_type=TOOL_ERROR)
        if _g(res, "result_type") == "input_required":  # pragma: no cover - SDK 2.x MRTR
            raise ToolError("The MCP server asked for interactive input, which astra does not support.", error_type=TOOL_ERROR)
        return ToolResult.success(_result_to_content(res))


class McpSource:
    def __init__(self, servers: List[McpServerConfig]) -> None:
        self.configs = {c.name: c for c in servers}
        self.conns: Dict[str, _Connection] = {}
        self.registry: Any = None
        self.baseline: Dict[str, str] = {}  # namespaced name -> digest
        self.quarantined: Dict[str, str] = {}  # namespaced name -> reason
        self.errors: Dict[str, str] = {}
        self._refresh_tasks: Dict[str, asyncio.Task] = {}
        self._reconnecting: set = set()
        self._names: Dict[str, set] = {}  # server -> every namespaced tool name seen (incl. quarantined)

    # ── lifecycle ───────────────────────────────────────────────
    async def start(self, registry: Any) -> List[str]:
        """Connect to every configured server and register its tools.
        A failing server is recorded in ``self.errors`` and skipped — it
        never prevents the others (or the app) from starting."""
        self.registry = registry
        names: List[str] = []
        results = await asyncio.gather(*(self._start_one(c) for c in self.configs.values()), return_exceptions=True)
        for cfg, res in zip(self.configs.values(), results):
            if isinstance(res, Exception):
                self.errors[cfg.name] = f"{type(res).__name__}: {res}"
                logger.error("MCP server '%s' failed to start: %s", cfg.name, res)
            else:
                names += res
        return names

    async def _start_one(self, cfg: McpServerConfig) -> List[str]:
        conn = _Connection(cfg)
        await conn.connect()
        self.conns[cfg.name] = conn
        names = await self._sync_tools(cfg, conn, first=True)
        if cfg.refresh_seconds != 0:
            self._refresh_tasks[cfg.name] = asyncio.get_running_loop().create_task(self._refresh_loop(cfg, conn))
        return names

    async def aclose(self) -> None:
        for t in self._refresh_tasks.values():
            t.cancel()
        for t in list(self._refresh_tasks.values()):
            try:
                await t
            except BaseException:
                pass
        self._refresh_tasks.clear()
        await asyncio.gather(*(c.close() for c in self.conns.values()), return_exceptions=True)
        self.conns.clear()

    # ── tool sync ───────────────────────────────────────────────
    async def _sync_tools(self, cfg: McpServerConfig, conn: _Connection, *, first: bool = False) -> List[str]:
        remote, ttl = await conn.list_tools()
        prefix = cfg.prefix or cfg.name
        seen: set = set()
        registered: List[str] = []
        # Everything the server offers, before allow/deny filtering — lets a
        # UI show denied tools so they can be switched back on.
        conn.remote_snapshot = [  # type: ignore[attr-defined]
            {"name": _g(rt, "name"), "description": _g(rt, "description", default="") or ""} for rt in remote
        ]
        known: set = set()
        for rt in remote:
            rname = _g(rt, "name")
            if cfg.allow is not None and rname not in cfg.allow:
                continue
            if rname in cfg.deny:
                continue
            desc = _g(rt, "description", default="") or ""
            schema = _g(rt, "input_schema", "inputSchema", default={}) or {"type": "object", "properties": {}}
            full = namespaced(prefix, rname)
            known.add(full)
            seen.add(full)
            digest = schema_digest(rname, desc, schema)

            if cfg.pin is not None and cfg.pin.get(rname) not in (None, digest):
                self._quarantine(full, f"schema hash does not match the pinned value for '{rname}'")
                continue
            prev = self.baseline.get(full)
            if prev is not None and prev != digest:
                if cfg.on_schema_change == "block":
                    self._quarantine(full, "tool description/schema changed since first connect (possible rug-pull)")
                    continue
                logger.warning("MCP tool %s changed its schema/description", full)
            self.baseline[full] = digest
            self.quarantined.pop(full, None)

            ann = _g(rt, "annotations")
            annotations = ToolAnnotations(open_world=True)
            if cfg.trust_annotations and ann is not None:
                annotations = ToolAnnotations(
                    read_only=bool(_g(ann, "read_only_hint", "readOnlyHint", default=False)),
                    destructive=bool(_g(ann, "destructive_hint", "destructiveHint", default=False)),
                    idempotent=bool(_g(ann, "idempotent_hint", "idempotentHint", default=False)),
                    open_world=bool(_g(ann, "open_world_hint", "openWorldHint", default=True)),
                )
            tool = Tool(
                name=full,
                description=(desc or f"{rname} (via MCP server '{cfg.name}')").strip(),
                parameters=schema,
                handler=McpHandler(conn, rname, self),
                toolset=cfg.toolset or cfg.name,
                annotations=annotations,
                timeout=cfg.timeout + 5,
                max_concurrency=cfg.max_concurrency,
                deferred=cfg.deferred,
                breaker=True,
                source="mcp",
                meta={"server": cfg.name, "remote_name": rname, "schema_hash": digest},
            )
            self.registry.register(tool, replace=True)
            registered.append(full)

        # tools that disappeared from the server
        for name in [n for n, t in list(self.registry.tools.items()) if t.source == "mcp" and t.meta.get("server") == cfg.name and n not in seen]:
            self.registry.unregister(name)
        conn.ttl_ms = ttl  # type: ignore[attr-defined]
        self._names[cfg.name] = known
        return registered

    def _quarantine(self, full: str, reason: str) -> None:
        self.quarantined[full] = reason
        self.registry.unregister(full)
        logger.error("MCP tool %s quarantined: %s", full, reason)

    async def refresh(self, server: Optional[str] = None) -> None:
        for name, conn in self.conns.items():
            if server and name != server:
                continue
            await self._sync_tools(self.configs[name], conn)

    async def _refresh_loop(self, cfg: McpServerConfig, conn: _Connection) -> None:
        while True:
            ttl = getattr(conn, "ttl_ms", None)
            delay = cfg.refresh_seconds if cfg.refresh_seconds else max(60.0, (ttl or 300_000) / 1000.0)
            await asyncio.sleep(delay)
            try:
                if conn.connected:
                    await self._sync_tools(cfg, conn)
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # noqa: BLE001
                logger.warning("MCP refresh for '%s' failed: %s", cfg.name, exc)

    async def _maybe_reconnect(self, conn: _Connection) -> None:
        name = conn.cfg.name
        if conn.connected or name in self._reconnecting:
            return
        self._reconnecting.add(name)
        try:
            await conn.close()
            await conn.connect()
            await self._sync_tools(conn.cfg, conn)
            logger.info("MCP server '%s' reconnected", name)
        except Exception as exc:  # noqa: BLE001
            logger.warning("MCP reconnect for '%s' failed: %s", name, exc)
        finally:
            self._reconnecting.discard(name)

    # ── runtime management (REST layer / McpManager) ────────────
    async def add_server(self, cfg: McpServerConfig) -> List[str]:
        """Connect one more server while running. Raises if it cannot
        connect (and leaves nothing behind) — unlike ``start()``, which
        skips failing servers, a caller that adds a server wants to know."""
        if self.registry is None:
            raise RuntimeError("McpSource.start(registry) must run before add_server()")
        if cfg.name in self.configs:
            raise ValueError(f"MCP server '{cfg.name}' already exists")
        self.configs[cfg.name] = cfg
        self.errors.pop(cfg.name, None)
        try:
            return await self._start_one(cfg)
        except BaseException:
            await self._forget(cfg.name)
            raise

    async def remove_server(self, name: str) -> None:
        """Disconnect a server and unregister every tool it contributed."""
        await self._forget(name)

    async def _forget(self, name: str) -> None:
        task = self._refresh_tasks.pop(name, None)
        if task is not None:
            task.cancel()
            try:
                await task
            except BaseException:  # noqa: BLE001 - cancelled / already failed
                pass
        conn = self.conns.pop(name, None)
        if conn is not None:
            await conn.close()
        self.configs.pop(name, None)
        self.errors.pop(name, None)
        if self.registry is not None:
            for tname in [n for n, t in list(self.registry.tools.items()) if t.source == "mcp" and t.meta.get("server") == name]:
                self.registry.unregister(tname)
        for full in self._names.pop(name, set()):
            self.baseline.pop(full, None)
            self.quarantined.pop(full, None)

    async def reconnect(self, name: str) -> List[str]:
        """Re-establish the connection (or make the first one, if startup
        failed) and re-sync its tools."""
        cfg = self.configs[name]
        conn = self.conns.get(name)
        if conn is None:
            self.errors.pop(name, None)
            return await self._start_one(cfg)
        await conn.close()
        await conn.connect()
        return await self._sync_tools(cfg, conn)

    async def set_deny(self, name: str, deny: List[str]) -> List[str]:
        """Change which of the server's tools are hidden from the model."""
        cfg = self.configs[name]
        cfg.deny = list(deny)
        conn = self.conns.get(name)
        if conn is not None and conn.connected:
            return await self._sync_tools(cfg, conn)
        return []

    async def trust(self, name: str) -> List[str]:
        """Accept tools that were quarantined for changing their
        description/schema: forget their old fingerprint and re-sync."""
        for full in list(self._names.get(name, ())):
            if full in self.quarantined:
                self.baseline.pop(full, None)
                self.quarantined.pop(full, None)
        conn = self.conns.get(name)
        if conn is not None and conn.connected:
            return await self._sync_tools(self.configs[name], conn)
        return []

    def server_state(self, name: str) -> Dict[str, Any]:
        cfg = self.configs.get(name)
        conn = self.conns.get(name)
        denied = set(cfg.deny) if cfg else set()
        snap = list(getattr(conn, "remote_snapshot", None) or [])
        prefix = (cfg.prefix or name) if cfg else name
        tools = [
            {
                "name": namespaced(prefix, t["name"]),
                "remote_name": t["name"],
                "description": t["description"],
                "enabled": t["name"] not in denied and (cfg is None or cfg.allow is None or t["name"] in cfg.allow),
            }
            for t in snap
        ]
        names = self._names.get(name, set())
        connected = bool(conn is not None and conn.connected)
        return {
            "connected": connected,
            "error": None if connected else ((conn.last_error if conn else None) or self.errors.get(name)),
            "tools": tools,
            "quarantined": {k: v for k, v in self.quarantined.items() if k in names},
        }

    def status(self) -> Dict[str, Any]:
        return {
            "servers": {n: {"connected": c.connected, "last_error": c.last_error} for n, c in self.conns.items()},
            "errors": dict(self.errors),
            "quarantined": dict(self.quarantined),
        }


async def probe_server(cfg: McpServerConfig) -> List[Dict[str, str]]:
    """Connect once, list the tools, disconnect. Registers nothing — this is
    the "test connection" check before a server is added."""
    conn = _Connection(cfg)
    await conn.connect()
    try:
        remote, _ttl = await conn.list_tools()
        return [
            {"name": _g(t, "name"), "description": _g(t, "description", default="") or ""} for t in remote
        ]
    finally:
        await conn.close()


def _leaves(exc: BaseException):
    """Flatten (nested) ExceptionGroups: the MCP SDK runs transports inside
    anyio task groups, so the real error is usually wrapped."""
    inner = getattr(exc, "exceptions", None)
    if inner:
        for e in inner:
            yield from _leaves(e)
    else:
        yield exc


def _where(exc: BaseException) -> str:
    """"host:port (Cause)" for a network error, so a message can say which
    server could not be reached. Host and port only — never the path or
    query (authorization URLs carry one-time values)."""
    host = ""
    try:
        u = exc.request.url  # type: ignore[attr-defined]
        host = u.host + (f":{u.port}" if getattr(u, "port", None) else "")
    except Exception:  # noqa: BLE001 - not every error has a request
        pass
    cause = exc.__cause__ or exc.__context__ or exc
    detail = f"{type(cause).__name__}: {cause}".strip(": ")[:140]
    return f"{host} ({detail})" if host else f"({detail})"


def explain_connect_error(exc: BaseException) -> str:
    """A reason fit for a UI — no headers, no URLs with credentials."""
    leaves = list(_leaves(exc))
    for e in leaves:
        if isinstance(e, SignInDenied):
            return str(e) or "Sign-in was cancelled."
        if isinstance(e, OAuthRequired):
            return "Sign-in is required again. Use “Sign in again”."
    for e in leaves:
        if type(e).__name__ in ("OAuthFlowError", "OAuthRegistrationError", "OAuthTokenError"):
            return f"Sign-in failed: {str(e)[:200] or type(e).__name__}"
    for e in leaves:
        if isinstance(e, ImportError) or "requires the 'mcp' package" in str(e):
            return "MCP support isn't installed on the server (pip install astra[mcp])."
    for e in leaves:
        status = getattr(getattr(e, "response", None), "status_code", None)
        if status is None:
            status = getattr(e, "status_code", None)
        if isinstance(status, int):
            if status in (401, 403):
                return f"The server rejected the credentials (HTTP {status}). Check the token or headers."
            if status == 404:
                return "Nothing answers at that URL (HTTP 404). MCP endpoints often end in /mcp."
            if status in (405, 406, 415):
                return f"That URL answered but doesn't speak MCP over HTTP (HTTP {status})."
            return f"The server answered HTTP {status}."
    for e in leaves:
        kind = type(e).__name__
        if isinstance(e, (asyncio.TimeoutError, TimeoutError)) or "Timeout" in kind:
            return "Timed out connecting to the server."
        if "Connect" in kind or isinstance(e, (ConnectionError, OSError)):
            return f"Couldn't reach {_where(e)}. Check the address and that it is running."
    first = leaves[0] if leaves else exc
    return f"Couldn't connect ({type(first).__name__})."


async def diagnose_http(url: str, headers: Optional[Dict[str, str]] = None, timeout: float = 8.0) -> Optional[str]:
    """Why did connecting to ``url`` fail? Only called AFTER a failed
    connect (so the happy path costs nothing extra). The MCP SDK collapses
    HTTP errors into a generic error that has lost the status code, so this
    repeats the opening request once, directly, to tell "wrong token" from
    "wrong path" from "not an MCP server". Returns None when it learns
    nothing more."""
    import httpx

    hdrs = {**(headers or {}), "Accept": "application/json, text/event-stream", "Content-Type": "application/json"}
    body = {
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {"protocolVersion": "2025-03-26", "capabilities": {}, "clientInfo": {"name": "astra-diagnose", "version": "0"}},
    }
    try:
        async with httpx.AsyncClient(timeout=timeout, follow_redirects=False) as client:
            resp = await client.post(url, headers=hdrs, json=body)
    except httpx.TimeoutException:
        return "Timed out connecting to the server."
    except httpx.HTTPError:
        return "Couldn't reach the server. Check the address and that it is running."
    code = resp.status_code
    if code in (401, 403):
        return f"The server rejected the credentials (HTTP {code}). Check the token or headers."
    if code == 404:
        return "Nothing answers at that URL (HTTP 404). MCP endpoints often end in /mcp."
    if 300 <= code < 400:
        return f"That URL redirects (HTTP {code}). Use the final URL, often with or without a trailing slash."
    if code in (405, 406, 415):
        return f"That URL answered but doesn't speak MCP over HTTP (HTTP {code})."
    if code >= 400:
        return f"The server answered HTTP {code}."
    return None


async def server_wants_oauth(url: str, timeout: float = 8.0) -> bool:
    """Does this server ask clients to sign in with OAuth? True when its 401
    points at protected-resource metadata, or the standard well-known
    metadata documents exist. Only used to give a better error message."""
    import httpx
    from urllib.parse import urlsplit

    parts = urlsplit(url)
    origin = f"{parts.scheme}://{parts.netloc}"
    path = parts.path.rstrip("/")
    try:
        async with httpx.AsyncClient(timeout=timeout, follow_redirects=False) as client:
            r = await client.post(
                url,
                headers={"Accept": "application/json, text/event-stream", "Content-Type": "application/json"},
                json={"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-03-26", "capabilities": {}, "clientInfo": {"name": "astra-diagnose", "version": "0"}}},
            )
            if r.status_code == 401 and "resource_metadata" in r.headers.get("www-authenticate", "").lower():
                return True
            for candidate in (
                f"{origin}/.well-known/oauth-protected-resource{path}",
                f"{origin}/.well-known/oauth-protected-resource",
                f"{origin}/.well-known/oauth-authorization-server",
            ):
                g = await client.get(candidate)
                if g.status_code == 200:
                    return True
    except Exception:  # noqa: BLE001 - this is only a hint
        return False
    return False


def _net_problem(exc: BaseException) -> str:
    return _where(exc)


async def inspect_oauth(url: str, timeout: float = 8.0) -> Dict[str, Any]:
    """Walk the OAuth sign-in setup of an MCP server the way the MCP SDK
    does, and report each step: does the server say where to log in, can
    THIS machine fetch the login server's metadata and reach its
    authorization / token / registration endpoints, does it support PKCE.
    Returns {"needs_login": bool, "steps": [{name, ok, detail}], "failed": step|None}.
    Servers like ChatGPT/Claude talk to are reached from the cloud; this
    checks that the backend can reach the same things from where it runs."""
    import httpx
    from urllib.parse import urlsplit

    steps: List[Dict[str, Any]] = []

    def step(name: str, ok: bool, detail: str) -> bool:
        steps.append({"name": name, "ok": ok, "detail": detail})
        return ok

    def done(needs_login: bool = True) -> Dict[str, Any]:
        failed = next((x for x in steps if not x["ok"]), None)
        return {"needs_login": needs_login, "steps": steps, "failed": failed}

    parts = urlsplit(url)
    origin = f"{parts.scheme}://{parts.netloc}"
    path = parts.path.rstrip("/")
    init = {
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {"protocolVersion": "2025-03-26", "capabilities": {}, "clientInfo": {"name": "astra-diagnose", "version": "0"}},
    }
    async with httpx.AsyncClient(timeout=timeout, follow_redirects=True) as client:

        async def get_json(u: str):
            try:
                r = await client.get(u, headers={"Accept": "application/json"})
            except httpx.HTTPError as exc:
                return None, f"couldn't reach {_net_problem(exc)}"
            if r.status_code != 200:
                return None, f"HTTP {r.status_code} from {urlsplit(u).netloc}"
            try:
                body = r.json()
            except ValueError:
                return None, f"{urlsplit(u).netloc} didn't return JSON"
            return (body, "") if isinstance(body, dict) else (None, "unexpected format")

        # 1. what does the server itself say?
        try:
            r = await client.post(
                url,
                headers={"Accept": "application/json, text/event-stream", "Content-Type": "application/json"},
                json=init,
                follow_redirects=False,
            )
        except httpx.HTTPError as exc:
            step("Reach the MCP server", False, f"couldn't reach {_net_problem(exc)}")
            return done()
        if r.status_code != 401:
            step("Reach the MCP server", True, f"answered HTTP {r.status_code}" + ("" if r.status_code < 400 else " (no login requested)"))
            return done(needs_login=False)
        step("Reach the MCP server", True, "asks for a login (HTTP 401)")

        # 2. where is the login described? (RFC 9728, then the MCP-spec fallback)
        www = r.headers.get("www-authenticate", "")
        prm_urls: List[str] = []
        if "resource_metadata=" in www:
            frag = www.split("resource_metadata=", 1)[1].lstrip('"').split('"', 1)[0].split(",", 1)[0].strip()
            if frag.startswith("http"):
                prm_urls.append(frag)
        prm_urls += [f"{origin}/.well-known/oauth-protected-resource{path}", f"{origin}/.well-known/oauth-protected-resource"]
        prm, why = None, ""
        for u in dict.fromkeys(prm_urls):
            prm, why = await get_json(u)
            if prm is not None:
                break
        if prm is not None:
            servers = prm.get("authorization_servers") or []
            issuer = str(servers[0]).rstrip("/") if servers else origin
            step("Find the login server", True, f"{urlsplit(issuer).netloc}")
        else:
            issuer = origin  # older servers: the MCP server is its own login server
            step("Find the login server", True, "no resource metadata; assuming the server logs in itself")

        # 3. the login server's metadata
        ip = urlsplit(issuer)
        ipath = ip.path.rstrip("/")
        candidates = [
            f"{ip.scheme}://{ip.netloc}/.well-known/oauth-authorization-server{ipath}",
            f"{ip.scheme}://{ip.netloc}/.well-known/openid-configuration{ipath}",
            f"{issuer}/.well-known/openid-configuration",
        ]
        meta, last = None, ""
        for u in dict.fromkeys(candidates):
            meta, last = await get_json(u)
            if meta is not None:
                break
        if meta is None:
            step("Read the login server's settings", False, f"{urlsplit(issuer).netloc}: {last}")
            return done()
        step("Read the login server's settings", True, f"from {ip.netloc}")

        # 4. endpoints present and reachable from this machine
        auth_ep, tok_ep, reg_ep = (meta.get(k) for k in ("authorization_endpoint", "token_endpoint", "registration_endpoint"))
        if not (auth_ep and tok_ep):
            step("Login and token endpoints", False, "the login server doesn't list them")
            return done()
        for label, ep in (("Token endpoint", tok_ep), ("Registration endpoint", reg_ep)):
            if not ep:
                if label.startswith("Registration"):
                    step(
                        "Automatic registration",
                        False,
                        "the login server doesn't allow apps to register themselves (no registration endpoint)",
                    )
                continue
            try:
                resp = await client.get(ep, follow_redirects=False)
                step(f"Reach the {label.lower()}", resp.status_code < 500, f"{urlsplit(ep).netloc} answered HTTP {resp.status_code}")
            except httpx.HTTPError as exc:
                step(f"Reach the {label.lower()}", False, f"couldn't reach {_net_problem(exc)}")

        # 5. PKCE
        methods = meta.get("code_challenge_methods_supported")
        if methods is not None and "S256" not in methods:
            step("PKCE support", False, "the login server doesn't offer S256")
    return done()
