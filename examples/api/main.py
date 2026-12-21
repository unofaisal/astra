# examples/api/main.py
"""A ready-to-run REST API for astra, built entirely on the public SDK
(astra.create_astra) — no internal astra modules touched directly. This
is the reference for wiring astra into a real HTTP service, and the
backend for examples/frontend/.

Run it:
    export ASTRA_PROVIDER=openai ASTRA_API_KEY=sk-... ASTRA_MODEL=gpt-4o-mini
    uvicorn examples.api.main:app --reload

Also exposes an agent directory (/agents) and group chat (/groups): several
named agents sharing one thread with the user. See "Agent directory" and
"Group chat" below.

Scope, deliberately:
  - No auth. Every endpoint is open, including /config (which can change
    the API key and provider for the ENTIRE process). Add a real auth
    dependency (see the `current_user` stub below) before exposing this
    publicly. Session ownership IS enforced (enforce_ownership=True): once
    `current_user` returns real identities, one user cannot read, continue,
    stop or delete another user's session.
  - Multi-worker: Stop flags and the per-session run lock are shared across
    worker processes if you pass a Redis-backed SignalStore
    (astra.signals_redis.RedisSignalStore) — set ASTRA_REDIS_URL below.
    Without it, the default in-process store only covers ONE worker.
  - Two concurrent runs on the same session are rejected with HTTP 409
    (SessionBusyError) instead of silently corrupting the history.
  - SQLiteStore (WAL mode) by default. Fine for light/moderate volume;
    swap in examples/postgres_store.py's PostgresStore (or your own Store)
    for real multi-process load.
  - GET /metrics exposes astra_app.stats() (tool/LLM/limiter state,
    counters, latency histograms). Graceful shutdown drains in-flight runs.
  - /config mutates process-wide settings (provider/model/api key)
    in-place on astra_app.config — this affects EVERY session on this
    process, not just the caller's. There is no per-user configuration
    yet (there are no users yet, absent auth). The per-request `model`
    field on /chat is a separate, narrower thing: a one-off override for
    a single call, via Agent's existing model_override plumbing, and
    does not touch global config or affect other concurrent requests.
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import time
from typing import Literal, Any, AsyncIterator, Optional

from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse, JSONResponse, Response, StreamingResponse
from pydantic import BaseModel

from dataclasses import asdict

from astra import create_astra
from astra.attachments import get_media_store, make_builder
from astra.events import Callbacks
from astra.projects import Project, ProjectError, ProjectSQLiteStore
from astra.session_index import find_snippet, summarize
from astra.storage import Session
from astra.tools.browser_tools.manager import get_manager as browser_manager
from astra.ui_store import get_panel_store, get_secret_store
from astra.tools.core import BUSY as _TOOL_BUSY, NOT_FOUND as _TOOL_NOT_FOUND, ToolError
from astra.tools.mcp_manager import McpManagerError
from astra.tools.mcp_store import McpSQLiteStore
from astra.providers.catalog import ModelCatalog
from astra.providers.registry import get_provider_choices
from astra.group import AgentDirectoryError, AgentSpec, AgentSQLiteStore, GroupSQLiteStore
from astra.sessions import SessionBusyError, SessionOwnershipError
from astra.storage import SQLiteStore
from astra.storage.base import ConcurrentModificationError

from ..model_catalog import MODEL_CHOICES

# ── App-wide Astra instance — built once at startup, reused per request ──

DEFAULT_USER = "local-user"  # fixed, hardcoded — no auth yet, see module docstring

def _build_signals():
    """Shared Stop flags / session locks across workers when Redis is configured."""
    url = os.environ.get("ASTRA_REDIS_URL")
    if not url:
        return None  # default in-process store (single worker)
    from astra.signals_redis import RedisSignalStore

    return RedisSignalStore(url=url, prefix="astra:")


# Sessions, group chats and the agent directory live in one SQLite file
# (separate tables, same WAL discipline) so there is one thing to back up.
_DB_PATH = os.environ.get("ASTRA_DB_PATH", "astra_api_sessions.db")

# A group chat ends itself after this many speaker turns (see
# astra.group.termination). The library default (20) suits a bounded task;
# a standing chat thread needs a much higher ceiling.
GROUP_MAX_ROUNDS = int(os.environ.get("ASTRA_GROUP_MAX_ROUNDS", "500"))


def _resolve_agent(name: str):
    # delegate_task draws from the same agent directory group chat uses.
    return astra_app.agent_store.get(DEFAULT_USER, name)


try:
    from . import agent_settings, voice, voice_models, voice_proc, voice_test
except ImportError:
    import agent_settings
    import voice
    import voice_proc
    import voice_test
    import voice_models

agent_settings.apply(agent_settings.load())

# Only pages on this machine may call the API, unless ASTRA_CORS_ORIGINS says otherwise.
_ORIGINS = [o for o in os.environ.get("ASTRA_CORS_ORIGINS", "").split(",") if o]
_LOCAL_ORIGIN = r"https?://(localhost|127\.0\.0\.1)(:\d+)?"

astra_app = create_astra(
    skills_dir=agent_settings.SKILLS_DIR,
    provider=os.environ.get("ASTRA_PROVIDER", "openai"),
    api_key=os.environ.get("ASTRA_API_KEY"),
    model=os.environ.get("ASTRA_MODEL", "gpt-4o-mini"),
    store=SQLiteStore(_DB_PATH),
    group_store=GroupSQLiteStore(_DB_PATH),
    agent_store=AgentSQLiteStore(_DB_PATH),
    project_store=ProjectSQLiteStore(_DB_PATH),  # folders for chats, with shared instructions
    mcp_store=McpSQLiteStore(_DB_PATH),  # remote MCP servers added from the UI
    mcp_allow_private_hosts=os.environ.get("ASTRA_MCP_ALLOW_PRIVATE", "1") != "0",
    delegate_resolver=_resolve_agent,
    signals=_build_signals(),
    tools_dir="astra/tools",
    attachments_builder=make_builder(get_media_store()),  # screenshots from tools, files people attach
    enforce_ownership=True,
)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    await astra_app.start()  # connects MCP servers, if any were configured
    try:
        yield
    finally:
        await astra_app.aclose()  # drain in-flight runs, kill child processes, close clients
        await browser_manager().close_all()  # headless Chromium, if any chat used it


app = FastAPI(title="astra REST API", version="0.3.0", lifespan=lifespan)


@app.exception_handler(SessionBusyError)
async def _busy_handler(_request, exc: SessionBusyError):
    from fastapi.responses import JSONResponse

    return JSONResponse(status_code=409, content={"detail": str(exc)})


@app.exception_handler(SessionOwnershipError)
async def _forbidden_handler(_request, exc: SessionOwnershipError):
    from fastapi.responses import JSONResponse

    # 404 rather than 403: don't confirm that someone else's session exists.
    return JSONResponse(status_code=404, content={"detail": "session not found"})

app.add_middleware(
    CORSMiddleware,
    allow_origins=_ORIGINS,
    allow_origin_regex=None if _ORIGINS else _LOCAL_ORIGIN,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# ── Auth stub ──────────────────────────────────────────────────────
# No auth this pass. Replace with a real dependency (API key header /
# JWT / session cookie) and use `user` to scope list_sessions/get_session
# so callers only see their own sessions — nothing enforces that yet.


async def current_user() -> str:
    return DEFAULT_USER


# ── Request / response models ─────────────────────────────────────


class ChatRequest(BaseModel):
    message: str
    session_id: Optional[str] = None
    attachments: Optional[list[dict]] = None
    model: Optional[str] = None  # one-off override for this call only — see module docstring
    # File a NEW chat under this project (ignored when session_id is given:
    # move an existing chat with PATCH /sessions/{id}).
    project_id: Optional[str] = None


class ChatResponse(BaseModel):
    status: str
    final_text: str
    session_id: Optional[str]
    clarification_id: Optional[str] = None
    error: Optional[str] = None
    turns_used: int


class ResumeRequest(BaseModel):
    session_id: str
    clarification_id: str
    answer: str


class RegenerateRequest(BaseModel):
    model: Optional[str] = None


class ConfigResponse(BaseModel):
    provider: str
    model: str
    reasoning_effort: Optional[str]
    base_url_override: Optional[str]
    api_key_set: bool
    api_key_suffix: Optional[str]


class ConfigUpdateRequest(BaseModel):
    provider: Optional[str] = None
    model: Optional[str] = None
    api_key: Optional[str] = None  # only changed if provided (non-empty) — blank means "keep current"
    reasoning_effort: Optional[str] = None
    base_url_override: Optional[str] = None


def _to_response(result) -> ChatResponse:
    return ChatResponse(
        status=result.status,
        final_text=result.final_text,
        session_id=result.session_id,
        clarification_id=result.clarification_id,
        error=result.error,
        turns_used=result.turns_used,
    )


# ── Non-streaming endpoints ────────────────────────────────────────


@app.post("/chat", response_model=ChatResponse)
async def chat(req: ChatRequest, user: str = Depends(current_user)) -> ChatResponse:
    """Send a message and wait for the full result. Omit session_id to
    start a new conversation; pass it back in to continue one."""
    session_id = _session_for_chat(req, user)
    result = await astra_app.chat(
        req.message,
        session_id=session_id,
        user=user,
        attachments=get_media_store().clean_client_attachments(user, req.attachments),
        model_override=req.model,
        system_prompt=_prompt_for_session(session_id, user),
    )
    return _to_response(result)


@app.post("/chat/resume", response_model=ChatResponse)
async def resume(req: ResumeRequest, user: str = Depends(current_user)) -> ChatResponse:
    """Answer a paused clarification and continue the run."""
    try:
        result = await astra_app.resume(
            req.session_id,
            req.clarification_id,
            req.answer,
            user=user,
            system_prompt=_prompt_for_session(req.session_id, user),
        )
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    return _to_response(result)


@app.post("/sessions/{session_id}/regenerate", response_model=ChatResponse)
async def regenerate(session_id: str, req: RegenerateRequest, user: str = Depends(current_user)) -> ChatResponse:
    """Discard the most recent assistant turn and run again."""
    try:
        result = await astra_app.regenerate(
            session_id, model_override=req.model, user=user, system_prompt=_prompt_for_session(session_id, user)
        )
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    return _to_response(result)


@app.post("/sessions/{session_id}/stop")
async def stop(session_id: str, user: str = Depends(current_user)) -> dict:
    """Request a stop. An in-flight LLM call or tool is cancelled within
    ~0.5 s (not only at the next step boundary). Reaches runs on other
    worker processes if a shared (Redis) SignalStore is configured."""
    astra_app.stop(session_id, user=user)
    return {"status": "stop requested", "session_id": session_id}


@app.get("/sessions/{session_id}")
async def get_session(session_id: str, user: str = Depends(current_user)) -> dict:
    session = astra_app.get_session(session_id, user=user)
    if session is None:
        raise HTTPException(status_code=404, detail=f"session '{session_id}' not found")
    return session.to_dict()


def _owned_session(session_id: str, user: str) -> Session:
    session = astra_app.get_session(session_id, user=user)  # ownership check (raises -> 404)
    if session is None:
        raise HTTPException(status_code=404, detail=f"session '{session_id}' not found")
    return session


_BUSY = "This chat is replying right now. Try again when it has finished."


@app.delete("/sessions/{session_id}")
async def delete_session(session_id: str, user: str = Depends(current_user)) -> dict:
    _owned_session(session_id, user)
    try:
        async with astra_app.guard.hold(session_id):  # not while a reply is being written
            astra_app.store.delete(session_id)
    except SessionBusyError:
        raise HTTPException(status_code=409, detail=_BUSY)
    await browser_manager().close_session(session_id)  # the chat's browser and its saved frames go with it
    browser_manager().delete_frames(session_id)
    return {"status": "deleted", "session_id": session_id}


@app.get("/sessions")
async def list_sessions(
    limit: int = 50,
    offset: int = 0,
    view: Literal["full", "summary"] = "full",
    project_id: Optional[str] = None,
    include_empty: bool = False,
    user: str = Depends(current_user),
) -> list[dict]:
    """The caller's sessions, newest first. view=full (default) returns
    whole transcripts; view=summary returns a light row per chat (title,
    preview, counts, token/cost totals) and hides chats with no messages
    yet unless include_empty=true. project_id limits it to one project."""
    sessions = astra_app.list_sessions(user=user, limit=limit, offset=offset, project_id=project_id)
    if view == "full":
        return [s.to_dict() for s in sessions]
    return [summarize(s) for s in sessions if include_empty or s.message_count > 0]


class SessionCreate(BaseModel):
    title: Optional[str] = None
    project_id: Optional[str] = None


class SessionPatch(BaseModel):
    title: Optional[str] = None
    # null moves the chat out of its project. Absent means "leave as is".
    project_id: Optional[str] = None


@app.post("/sessions", status_code=201)
async def create_session(req: SessionCreate, user: str = Depends(current_user)) -> dict:
    """Create an empty chat (optionally inside a project). Most clients don't
    need this: POST /chat with project_id creates the chat with its first message."""
    if req.project_id:
        _owned_project(req.project_id, user)
    session = Session(session_id=astra_app.new_session_id(), user=user, title=(req.title or "").strip()[:72] or None, project_id=req.project_id)
    astra_app.store.save(session)
    return summarize(session)


@app.patch("/sessions/{session_id}")
async def patch_session(session_id: str, req: SessionPatch, user: str = Depends(current_user)) -> dict:
    """Rename a chat and/or move it into (or out of) a project. Refused with
    409 while a reply is running: the running turn holds its own copy of the
    session, and a write from here would make its next save fail."""
    _owned_session(session_id, user)
    changes = req.model_fields_set
    if "project_id" in changes and req.project_id:
        _owned_project(req.project_id, user)
    try:
        async with astra_app.guard.hold(session_id):  # the same lock a chat holds
            session = _owned_session(session_id, user)  # re-read inside the lock
            if "title" in changes:
                session.title = (req.title or "").strip()[:72] or None
            if "project_id" in changes:
                session.project_id = req.project_id or None
            session.version += 1
            try:
                astra_app.store.save(session)
            except ConcurrentModificationError as exc:
                raise HTTPException(status_code=409, detail=str(exc))
            return summarize(session)
    except SessionBusyError:
        raise HTTPException(status_code=409, detail=_BUSY)


# ── Projects ───────────────────────────────────────────────────────
# Folders for chats. A project can carry instructions that are added to the
# system prompt of every chat filed under it.


class ProjectBody(BaseModel):
    name: str
    description: str = ""
    instructions: str = ""


class ProjectPatch(BaseModel):
    name: Optional[str] = None
    description: Optional[str] = None
    instructions: Optional[str] = None


def _owned_project(project_id: str, user: str) -> Project:
    p = astra_app.project_store.get(project_id)
    if p is None or p.user != user:
        raise HTTPException(status_code=404, detail=f"project '{project_id}' not found")  # 404 either way
    return p


def _project_dict(p: Project, stats: dict) -> dict:
    count, last = stats.get(p.project_id, (0, None))
    d = p.to_dict()
    d.pop("user", None)
    return {**d, "session_count": count, "last_active": last or p.updated_at}


def _prompt_for_session(session_id: Optional[str], user: str) -> Optional[str]:
    """The system prompt for a chat: unchanged (None = the app default)
    unless the chat is in a project that has instructions."""
    if not session_id:
        return None
    session = astra_app.store.get(session_id)
    if session is None or not session.project_id:
        return None
    project = astra_app.project_store.get(session.project_id)
    if project is None or project.user != user or not project.instructions:
        return None
    return astra_app.system_prompt_for(project)


def _session_for_chat(req: ChatRequest, user: str, *, create: bool = False) -> Optional[str]:
    """The session a chat request runs in. A new chat asked to live in a
    project is created up front, so its first run already knows the project.
    With create=True every new chat is (the streaming endpoint does this so
    it can tell the client the chat's id before the first token)."""
    if req.session_id or not (req.project_id or create):
        return req.session_id
    project = _owned_project(req.project_id, user) if req.project_id else None
    session = Session(session_id=astra_app.new_session_id(), user=user, project_id=project.project_id if project else None)
    astra_app.store.save(session)  # empty until the run saves its first messages (hidden from summary lists)
    return session.session_id


@app.get("/projects")
async def list_projects(user: str = Depends(current_user)) -> list[dict]:
    stats = astra_app.project_stats(user)
    items = [_project_dict(p, stats) for p in astra_app.project_store.list_projects(user)]
    items.sort(key=lambda d: d["last_active"], reverse=True)
    return items


@app.post("/projects", status_code=201)
async def create_project(req: ProjectBody, user: str = Depends(current_user)) -> dict:
    project = Project(user=user, name=req.name, description=req.description, instructions=req.instructions)
    try:
        project.validate()
    except ProjectError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    project.version = 1
    astra_app.project_store.save(project)
    return _project_dict(project, {})


@app.get("/projects/{project_id}")
async def get_project(project_id: str, limit: int = 100, offset: int = 0, user: str = Depends(current_user)) -> dict:
    project = _owned_project(project_id, user)
    stats = astra_app.project_stats(user)
    sessions = astra_app.list_sessions(user=user, limit=limit, offset=offset, project_id=project_id)
    return {**_project_dict(project, stats), "sessions": [summarize(s) for s in sessions if s.message_count > 0]}


@app.patch("/projects/{project_id}")
async def update_project(project_id: str, req: ProjectPatch, user: str = Depends(current_user)) -> dict:
    project = _owned_project(project_id, user)
    for field_name in req.model_fields_set:
        value = getattr(req, field_name)
        if value is not None:
            setattr(project, field_name, value)
    try:
        project.validate()
    except ProjectError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    project.version += 1
    project.updated_at = time.time()
    try:
        astra_app.project_store.save(project)
    except ConcurrentModificationError as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    return _project_dict(project, astra_app.project_stats(user))


@app.delete("/projects/{project_id}")
async def delete_project(
    project_id: str,
    sessions: Literal["keep", "delete"] = "keep",
    user: str = Depends(current_user),
) -> dict:
    """Delete a project. Its chats are kept and moved out of it (default), or
    deleted with it (?sessions=delete). Refused with 409 while any of its
    chats is replying, so nothing is half-changed."""
    _owned_project(project_id, user)
    members = astra_app.list_sessions(user=user, limit=100_000, project_id=project_id)
    if any(astra_app.guard.is_locked(s.session_id) for s in members):
        raise HTTPException(status_code=409, detail="A chat in this project is replying right now. Try again when it has finished.")
    for member in members:
        try:
            async with astra_app.guard.hold(member.session_id):
                fresh = astra_app.store.get(member.session_id)
                if fresh is None:
                    continue
                if sessions == "delete":
                    astra_app.store.delete(fresh.session_id)
                else:
                    fresh.project_id = None
                    fresh.version += 1
                    astra_app.store.save(fresh)
        except SessionBusyError:
            raise HTTPException(status_code=409, detail=_BUSY)
    astra_app.project_store.delete(project_id)
    return {"status": "deleted", "project_id": project_id, "chats": len(members), "chats_deleted": sessions == "delete"}


# ── Search ─────────────────────────────────────────────────────────


@app.get("/search")
async def search(q: str = "", limit: int = 20, user: str = Depends(current_user)) -> dict:
    """Find chats (by title or anything said in them), group chats and
    projects. Queries shorter than 2 characters return nothing."""
    query = q.strip()
    empty: dict = {"query": query, "sessions": [], "groups": [], "projects": []}
    if len(query) < 2:
        return empty
    low = query.lower()
    limit = max(1, min(limit, 50))

    sessions = [
        {**summarize(s), "snippet": find_snippet(s, query)}
        for s in astra_app.search_sessions(query, user=user, limit=limit)
    ]

    groups = []
    for g in astra_app.group_store.list_groups(user=user, limit=500):
        hit = next(
            (m for m in g.messages if m.content and low in m.content.lower()),
            None,
        )
        if low in (g.title or "").lower() or any(low in p.lower() for p in g.participants) or hit:
            groups.append({**_group_summary(g), "snippet": {"role": hit.author, "text": hit.content[:160]} if hit else None})
        if len(groups) >= limit:
            break

    projects = [
        _project_dict(p, {})
        for p in astra_app.project_store.list_projects(user)
        if low in p.name.lower() or low in p.description.lower() or low in p.instructions.lower()
    ][:limit]
    return {"query": query, "sessions": sessions, "groups": groups, "projects": projects}


@app.get("/providers")
async def list_providers() -> dict:
    """Every provider astra supports, each with a curated starter list of
    models (empty for providers we don't curate). The curated lists are only
    a fallback: POST /providers/models returns what a provider serves now."""
    return {name: MODEL_CHOICES.get(name, []) for name in get_provider_choices()}


# One shared catalog: it caches (per provider + key fingerprint, 10 min) and
# de-duplicates concurrent fetches, so a settings page that re-queries on
# every keystroke costs the provider at most one call.
_model_catalog = ModelCatalog(fallback=MODEL_CHOICES)


class ModelsRequest(BaseModel):
    provider: str
    # Credentials to try instead of the saved ones — lets the settings page
    # list a NEW provider's models before the user has saved anything. Omit
    # api_key (and the saved key is used only if `provider` is the saved one:
    # a key for one provider is never sent to another).
    api_key: Optional[str] = None
    base_url_override: Optional[str] = None  # "" = the provider's default URL
    refresh: bool = False  # bypass the cache


@app.post("/providers/models")
async def provider_models(req: ModelsRequest) -> dict:
    """The models `provider` serves right now (live, cached, stale or the
    curated fallback — see `source`; `error` says why it isn't live). POST
    rather than GET so an API key never lands in a URL or access log."""
    name = req.provider.strip().lower()
    if name not in get_provider_choices():
        raise HTTPException(status_code=404, detail=f"unknown provider '{req.provider}'")
    creds = astra_app.config.credentials
    saved = (creds.provider or "").lower() == name
    key = (req.api_key or "").strip() or (creds.api_key if saved else None)
    base = req.base_url_override if req.base_url_override is not None else (creds.base_url_override if saved else None)
    result = await _model_catalog.get(name, api_key=key, base_url=base, refresh=req.refresh)
    return result.to_dict()


@app.get("/config", response_model=ConfigResponse)
async def get_config() -> ConfigResponse:
    cfg = astra_app.config
    api_key = cfg.credentials.api_key or ""
    return ConfigResponse(
        provider=cfg.credentials.provider,
        model=cfg.model,
        reasoning_effort=cfg.reasoning_effort,
        base_url_override=cfg.credentials.base_url_override,
        api_key_set=bool(api_key),
        api_key_suffix=api_key[-4:] if len(api_key) >= 4 else None,
    )


@app.post("/config", response_model=ConfigResponse)
async def update_config(req: ConfigUpdateRequest) -> ConfigResponse:
    """Mutates the process-wide AgentConfig in place. Since every
    chat()/chat_stream() call reads astra_app.config fresh, this takes
    effect on the very next request — no restart needed. Affects ALL
    sessions on this process (see module docstring)."""
    cfg = astra_app.config
    if req.provider is not None:
        cfg.credentials.provider = req.provider
    if req.model is not None:
        cfg.model = req.model
    if req.api_key:  # blank/omitted means "keep current key"
        cfg.credentials.api_key = req.api_key
    if req.reasoning_effort is not None:
        cfg.reasoning_effort = req.reasoning_effort or None
    if req.base_url_override is not None:
        cfg.credentials.base_url_override = req.base_url_override or None
    return await get_config()


def _version() -> str:
    try:
        from importlib.metadata import version

        return version("astra")
    except Exception:  # noqa: BLE001 - running from a source checkout
        return "dev"


@app.get("/health")
async def health() -> dict:
    return {"status": "ok", "version": _version()}


@app.get("/usage")
async def usage(days: int = 30, tz_offset: int = 0, user: str = Depends(current_user)) -> dict:
    """Tokens and estimated cost per day, model and chat for the last
    `days` days (1–365). `tz_offset` is the caller's UTC offset in minutes
    (a browser's -new Date().getTimezoneOffset()) so days are local days."""
    return astra_app.usage_summary(user=user, days=days, tz_offset_minutes=tz_offset)


@app.get("/metrics")
async def metrics_endpoint() -> dict:
    """Operational snapshot: active runs, tool/LLM limiter state, circuit
    breakers, MCP status, counters and latency histograms."""
    return astra_app.stats()


# ── Streaming endpoint (SSE) ───────────────────────────────────────

_DONE = object()


def _sse(event: str, data: dict[str, Any]) -> str:
    return f"event: {event}\ndata: {json.dumps(data, default=str)}\n\n"


def _stream_callbacks(queue: asyncio.Queue) -> Callbacks:
    async def on_token(delta, **kw):
        await queue.put(_sse("token", {"delta": delta}))

    async def on_reasoning(delta, **kw):
        await queue.put(_sse("reasoning", {"delta": delta}))

    async def on_tool_start(call_id, tool_name, args, **kw):
        await queue.put(_sse("tool_start", {"call_id": call_id, "tool_name": tool_name, "args": args}))

    async def on_tool_result(call_id, tool_name, result, error, is_error, elapsed_ms, **kw):
        await queue.put(
            _sse(
                "tool_result",
                {
                    "call_id": call_id,
                    "tool_name": tool_name,
                    "is_error": is_error,
                    "elapsed_ms": elapsed_ms,
                    "result": result,
                    "error": error,
                },
            )
        )

    async def on_tool_output(call_id, tool_name, stream, data, **kw):
        # Live output of a running tool: stdout/stderr of process tools, and
        # `browser_frame` (a JSON screenshot) from the browser_* tools.
        await queue.put(_sse("tool_output", {"call_id": call_id, "tool_name": tool_name, "stream": stream, "data": data}))

    async def on_clarification_request(clarification_id, question, options, allow_free_text, **kw):
        await queue.put(
            _sse(
                "clarification_request",
                {
                    "clarification_id": clarification_id,
                    "question": question,
                    "options": options,
                    "allow_free_text": allow_free_text,
                },
            )
        )

    return Callbacks(
        on_token=on_token,
        on_reasoning=on_reasoning,
        on_tool_start=on_tool_start,
        on_tool_result=on_tool_result,
        on_tool_output=on_tool_output,
        on_clarification_request=on_clarification_request,
    )


async def _run_streamed(coro_factory, queue: asyncio.Queue, fallback_session_id: Optional[str]) -> None:
    try:
        result = await coro_factory()
        await queue.put(_sse("result", _to_response(result).model_dump()))
    except SessionBusyError as exc:
        await queue.put(_sse("result", {"status": "busy", "error": str(exc), "session_id": fallback_session_id}))
    except Exception as exc:
        await queue.put(_sse("result", {"status": "error", "error": str(exc), "session_id": fallback_session_id}))
    finally:
        await queue.put(_DONE)


async def _drain(queue: asyncio.Queue, task: "asyncio.Task") -> AsyncIterator[str]:
    try:
        while True:
            item = await queue.get()
            if item is _DONE:
                break
            yield item
    finally:
        if not task.done():
            task.cancel()


@app.post("/chat/stream")
async def chat_stream(req: ChatRequest, user: str = Depends(current_user)) -> StreamingResponse:
    """Same as /chat, but streams token/reasoning/tool/clarification
    events as Server-Sent Events while the run is in progress, ending
    with a final `result` event carrying the same payload /chat returns.

    Event types: session (first; the chat's id), token, reasoning,
    tool_start, tool_output, tool_result, clarification_request, result.
    """
    queue: asyncio.Queue = asyncio.Queue()
    callbacks = _stream_callbacks(queue)

    session_id = _session_for_chat(req, user, create=True)
    await queue.put(_sse("session", {"session_id": session_id}))  # first event: lets the client route to the chat at once

    async def run():
        return await astra_app.chat(
            req.message,
            session_id=session_id,
            user=user,
            attachments=get_media_store().clean_client_attachments(user, req.attachments),
            model_override=req.model,
            callbacks=callbacks,
            system_prompt=_prompt_for_session(session_id, user),
        )

    task = asyncio.create_task(_run_streamed(run, queue, session_id))
    return StreamingResponse(_drain(queue, task), media_type="text/event-stream")


@app.post("/sessions/{session_id}/regenerate/stream")
async def regenerate_stream(session_id: str, req: RegenerateRequest, user: str = Depends(current_user)) -> StreamingResponse:
    queue: asyncio.Queue = asyncio.Queue()
    callbacks = _stream_callbacks(queue)

    async def run():
        return await astra_app.regenerate(
            session_id,
            model_override=req.model,
            callbacks=callbacks,
            user=user,
            system_prompt=_prompt_for_session(session_id, user),
        )

    task = asyncio.create_task(_run_streamed(run, queue, session_id))
    return StreamingResponse(_drain(queue, task), media_type="text/event-stream")


@app.post("/chat/resume/stream")
async def resume_stream(req: ResumeRequest, user: str = Depends(current_user)) -> StreamingResponse:
    """Streaming variant of /chat/resume — same event shape as /chat/stream."""
    queue: asyncio.Queue = asyncio.Queue()
    callbacks = _stream_callbacks(queue)

    async def run():
        return await astra_app.resume(
            req.session_id,
            req.clarification_id,
            req.answer,
            callbacks=callbacks,
            user=user,
            system_prompt=_prompt_for_session(req.session_id, user),
        )

    task = asyncio.create_task(_run_streamed(run, queue, req.session_id))
    return StreamingResponse(_drain(queue, task), media_type="text/event-stream")


# ── Agent directory ────────────────────────────────────────────────
# The named agents that group chats (and delegate_task) draw from. Scoped
# to the caller like sessions are: the store is keyed by (user, name).


class AgentFields(BaseModel):
    """Everything about an agent except its name (the name is the identity
    and is immutable — it is what @mentions and group membership refer to)."""

    content: str
    description: str = ""
    model: Optional[str] = None
    reasoning_effort: Optional[str] = None
    tools: Optional[list[str]] = None  # allow-list; null = every tool
    disallowed_tools: list[str] = []
    max_tool_turns: int = 4
    timeout_seconds: Optional[float] = None
    is_enabled: bool = True


class AgentCreate(AgentFields):
    name: str


def _agent_dict(spec: AgentSpec) -> dict:
    d = spec.to_dict()
    d.pop("user", None)
    return d


def _check_tool_names(names: Optional[list[str]], disallowed: list[str]) -> None:
    known = set(astra_app.registry.get_tool_names())
    unknown = sorted((set(names or ()) | set(disallowed or ())) - known)
    if unknown:
        raise HTTPException(status_code=422, detail=f"unknown tools: {', '.join(unknown)}")


def _save_agent(spec: AgentSpec) -> AgentSpec:
    try:
        spec.validate()
    except AgentDirectoryError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    _check_tool_names(spec.tools, spec.disallowed_tools)
    spec.version += 1
    spec.updated_at = time.time()
    try:
        astra_app.agent_store.save(spec)
    except ConcurrentModificationError as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    return spec


@app.get("/agents")
async def list_agents(user: str = Depends(current_user)) -> list[dict]:
    return [_agent_dict(s) for s in astra_app.agent_store.list_agents(user)]


@app.post("/agents", status_code=201)
async def create_agent(req: AgentCreate, user: str = Depends(current_user)) -> dict:
    if astra_app.agent_store.get(user, req.name) is not None:
        raise HTTPException(status_code=409, detail=f"an agent named '{req.name}' already exists")
    spec = AgentSpec(user=user, **req.model_dump())
    return _agent_dict(_save_agent(spec))


@app.get("/agents/{name}")
async def get_agent(name: str, user: str = Depends(current_user)) -> dict:
    spec = astra_app.agent_store.get(user, name)
    if spec is None:
        raise HTTPException(status_code=404, detail=f"agent '{name}' not found")
    return _agent_dict(spec)


@app.put("/agents/{name}")
async def update_agent(name: str, req: AgentFields, user: str = Depends(current_user)) -> dict:
    """Replace an agent's definition (full update). Takes effect on the
    group's next message — participants are rebuilt from the directory on
    every send."""
    current = astra_app.agent_store.get(user, name)
    if current is None:
        raise HTTPException(status_code=404, detail=f"agent '{name}' not found")
    updated = AgentSpec(
        name=current.name,
        user=user,
        created_at=current.created_at,
        version=current.version,
        **req.model_dump(),
    )
    return _agent_dict(_save_agent(updated))


def _groups_using(user: str, name: str) -> list:
    lname = name.lower()
    groups = astra_app.group_store.list_groups(user=user, limit=1000)
    return [g for g in groups if any(p.lower() == lname for p in g.participants)]


@app.delete("/agents/{name}")
async def delete_agent(name: str, force: bool = False, user: str = Depends(current_user)) -> dict:
    """Refuses (409) while any of the caller's groups still include the
    agent, because those groups could not send another message; pass
    ?force=true to delete anyway."""
    if astra_app.agent_store.get(user, name) is None:
        raise HTTPException(status_code=404, detail=f"agent '{name}' not found")
    in_use = _groups_using(user, name)
    if in_use and not force:
        titles = ", ".join(repr(g.title or g.group_id) for g in in_use[:5])
        raise HTTPException(status_code=409, detail=f"'{name}' is a member of {len(in_use)} group(s): {titles}")
    astra_app.agent_store.delete(user, name)
    return {"status": "deleted", "name": name}


@app.get("/tools")
async def list_tools() -> list[str]:
    """Registered tool names — feeds the agent editor's tool allow-list."""
    return astra_app.registry.get_tool_names()


# ── Browser (live view) ─────────────────────────────────────────────
# The browser_* tools (astra/tools/browser_tools) drive one headless Chromium
# per chat. While a tool call runs, its screenshots stream out as `tool_output`
# events (stream = "browser_frame"); the last frame of every call is also kept
# on disk so a reloaded chat can still show it. The routes below serve that
# frame, and let the user take over the page (sign in, solve a captcha) between
# agent steps.


@app.get("/browser/status")
async def browser_status() -> dict:
    """Is the browser tool usable on this server? Feeds the settings screen."""
    return browser_manager().status()


@app.get("/sessions/{session_id}/browser/{call_id}/frame")
async def browser_frame(session_id: str, call_id: str, user: str = Depends(current_user)) -> Response:
    _owned_session(session_id, user)
    data = browser_manager().read_frame(session_id, call_id)
    if data is None:
        raise HTTPException(status_code=404, detail="no saved frame for that call")
    return Response(content=data, media_type="image/jpeg", headers={"Cache-Control": "private, max-age=86400"})


class BrowserInput(BaseModel):
    kind: Literal["click", "type", "key", "scroll", "refresh"]
    x: Optional[float] = None  # 0..1 across the page (clicks)
    y: Optional[float] = None
    text: Optional[str] = None
    key: Optional[str] = None
    dy: Optional[float] = None


@app.post("/sessions/{session_id}/browser/input")
async def browser_input(session_id: str, req: BrowserInput, user: str = Depends(current_user)) -> dict:
    """The user acting on the live page. Returns the page's new frame."""
    _owned_session(session_id, user)
    args = {k: v for k, v in req.model_dump().items() if k != "kind" and v is not None}
    if req.kind == "click" and ("x" not in args or "y" not in args):
        raise HTTPException(status_code=422, detail="click needs x and y")
    if req.kind == "type" and "text" not in args:
        raise HTTPException(status_code=422, detail="type needs text")
    if req.kind == "key" and "key" not in args:
        raise HTTPException(status_code=422, detail="key needs key")
    try:
        return await browser_manager().user_input(session_id, user, req.kind, **args)
    except ToolError as exc:
        code = 404 if exc.error_type == _TOOL_NOT_FOUND else 409 if exc.error_type == _TOOL_BUSY else 400
        raise HTTPException(status_code=code, detail=exc.message)


agent_settings.APP = astra_app
agent_settings.apply_context(agent_settings.load())
_SELF = "http://127.0.0.1:8000"


def _voice_creds() -> dict:
    c = astra_app.config.credentials
    return voice_proc.credentials(agent_settings.load(), c.api_key if (c.provider or "").lower() == "openrouter" else "")


voice_proc.on_installed = lambda: voice_proc.start(_voice_creds(), agent_settings.FILE, _SELF)


def _settings_view() -> dict:
    return {"sections": agent_settings.present(), "voice": voice_proc.status(_voice_creds())}


@app.on_event("startup")
def _start_voice() -> None:
    voice_proc.start(_voice_creds(), agent_settings.FILE, _SELF)


@app.get("/settings")
async def get_settings(user: str = Depends(current_user)) -> dict:
    return _settings_view()


@app.put("/settings")
async def put_settings(changes: dict, user: str = Depends(current_user)) -> dict:
    try:
        agent_settings.save(changes)
    except (ValueError, OSError) as exc:
        raise HTTPException(400, str(exc))
    voice_proc.start(_voice_creds(), agent_settings.FILE, _SELF)
    return _settings_view()


@app.post("/voice/install")
async def voice_install(user: str = Depends(current_user)) -> dict:
    voice_proc.install()
    return _settings_view()


@app.post("/voice/restart")
async def voice_restart(user: str = Depends(current_user)) -> dict:
    voice_proc.start(_voice_creds(), agent_settings.FILE, _SELF)
    return _settings_view()


@app.get("/voice/models")
async def voice_model_catalog(user: str = Depends(current_user)) -> dict:
    return await voice_models.catalog()


@app.post("/voice/test")
async def voice_self_test(user: str = Depends(current_user)) -> list:
    creds = _voice_creds()
    if not creds["openrouter"]:
        raise HTTPException(400, "Add an OpenRouter key first.")
    return await voice_test.run(creds["openrouter"], agent_settings.load())


@app.post("/voice/session")
def voice_session(user: str = Depends(current_user)) -> dict:
    d = agent_settings.load()
    try:
        return voice.create_token(user, d["livekit_url"], d["livekit_key"], d["livekit_secret"])
    except ValueError as exc:
        raise HTTPException(400, str(exc))


@app.websocket("/sessions/{session_id}/browser/stream")
async def browser_stream(ws: WebSocket, session_id: str) -> None:
    """The agent's browser, live. Binary messages are JPEG frames (newest wins; a slow viewer skips, never lags);
    text messages are JSON: {"type":"meta","url","title","needs_human","w","h"} when the page changes, and
    {"type":"busy"} if input arrived while the agent was acting. The viewer may send input as JSON:
    {"kind":"click|dblclick|move","x":0-1,"y":0-1} | {"kind":"type","text"} | {"kind":"key","key"} | {"kind":"scroll","dy"}.
    Waits up to ASTRA_BROWSER_STREAM_WAIT seconds (default 30) for the chat's browser to open, so a card can connect first."""
    origin = ws.headers.get("origin")
    ok = not origin or "*" in _ORIGINS or origin in _ORIGINS or (not _ORIGINS and re.fullmatch(_LOCAL_ORIGIN, origin))
    if not ok:  # a web page on another origin must not drive the browser
        await ws.close(code=1008)
        return
    user = await current_user()
    if astra_app.store.get(session_id) is None:
        await ws.close(code=1008)
        return
    await ws.accept()
    mgr = browser_manager()
    deadline = time.monotonic() + float(os.environ.get("ASTRA_BROWSER_STREAM_WAIT", "30"))
    session = mgr.peek(session_id, user)
    while session is None and time.monotonic() < deadline:
        await asyncio.sleep(0.25)
        session = mgr.peek(session_id, user)
    if session is None:
        await ws.send_json({"type": "none"})
        await ws.close()
        return

    async def pump(q: "asyncio.Queue[bytes]") -> None:
        last: tuple = ()
        while True:
            try:
                raw = await asyncio.wait_for(q.get(), timeout=0.5)
                await ws.send_bytes(raw)
            except asyncio.TimeoutError:
                pass
            page = session.page
            now = (page.url if page else "", session.title, session.needs_human)
            if now != last:
                last = now
                vw, vh = await session.viewport()
                await ws.send_json({"type": "meta", "url": now[0], "title": now[1], "needs_human": now[2], "w": vw, "h": vh})
            if session._closed:
                await ws.send_json({"type": "closed"})
                return

    try:
        async with session.watch() as q:
            sender = asyncio.ensure_future(pump(q))
            try:
                while True:
                    msg = await ws.receive_json()
                    kind = msg.get("kind")
                    live = kind in {"move", "down", "up", "wheel", "keydown", "keyup", "paste"}
                    if not live and kind not in {"click", "dblclick", "type", "key", "scroll"}:
                        continue
                    args = {k: msg[k] for k in ("x", "y", "text", "key", "dx", "dy", "button", "n") if k in msg}
                    try:
                        if live:
                            await mgr.live_input(session_id, user, kind, **args)
                        else:
                            await mgr.user_input(session_id, user, kind, settle=False, frame=False, **args)
                    except ToolError as exc:
                        await ws.send_json({"type": "busy" if exc.error_type == _TOOL_BUSY else "error", "message": exc.message})
                    except (KeyError, ValueError, TypeError):
                        await ws.send_json({"type": "error", "message": "bad input"})
            finally:
                sender.cancel()
    except (WebSocketDisconnect, RuntimeError):
        pass


@app.delete("/browser/profile")
async def forget_browser_profile(user: str = Depends(current_user)) -> dict:
    """Sign out of everything the agent's browser remembers for this user (saved cookies and open browsers)."""
    return {"forgotten": await browser_manager().forget_user(user)}


@app.delete("/sessions/{session_id}/browser")
async def browser_close(session_id: str, user: str = Depends(current_user)) -> dict:
    _owned_session(session_id, user)
    return {"closed": await browser_manager().close_session(session_id)}


# ── Files ───────────────────────────────────────────────────────────
# People attach images, PDFs and text files to a message: upload first, then send the returned reference in
# `attachments`. The bytes stay in the media store; sessions keep only references, never paths.


@app.post("/files")
async def upload_file(request: Request, name: str = "file", user: str = Depends(current_user)) -> dict:
    """Raw body = the file; Content-Type = its type; ?name= its file name."""
    from astra.attachments import MAX_FILE_BYTES

    declared = request.headers.get("content-length")
    if declared and declared.isdigit() and int(declared) > MAX_FILE_BYTES:
        raise HTTPException(status_code=413, detail="file too large")
    data = await request.body()
    mime = (request.headers.get("content-type") or "application/octet-stream").split(";")[0].strip().lower()
    try:
        return get_media_store().save(user, data, mime, name)
    except ValueError as exc:
        raise HTTPException(status_code=415 if "type" in str(exc) else 413, detail=str(exc))


@app.get("/files/{file_id}")
async def get_file(file_id: str, user: str = Depends(current_user)) -> Response:
    store = get_media_store()
    p = store.path(user, file_id)
    if p is None:
        raise HTTPException(status_code=404, detail="no such file")
    import mimetypes as _mt

    guessed = _mt.guess_type(p.name)[0] or "application/octet-stream"
    # Only images and PDFs are shown as themselves; anything else (even "text/html") is served as inert plain text.
    served = guessed if guessed.startswith("image/") or guessed == "application/pdf" else "text/plain; charset=utf-8"
    return Response(content=p.read_bytes(), media_type=served, headers={"Cache-Control": "private, max-age=86400", "Content-Security-Policy": "sandbox; default-src 'none'", "X-Content-Type-Options": "nosniff"})


# ── Home panels and secrets ─────────────────────────────────────────
# Panels are specs the agent saved with the panel_save tool (astra/tools/ui_tools);
# the web app lists them here and draws them under the built-in panels.
# Secrets are values typed into a chat form's password field: stored in memory,
# never returned, used by name (browser_type(secret=...)).


@app.get("/panels")
async def list_panels(user: str = Depends(current_user)) -> dict:
    return {"panels": get_panel_store().list(user)}


@app.delete("/panels/{panel_id}")
async def delete_panel(panel_id: str, user: str = Depends(current_user)) -> dict:
    if not get_panel_store().delete(user, panel_id):
        raise HTTPException(status_code=404, detail="no such panel")
    return {"deleted": panel_id}


class SecretBody(BaseModel):
    value: str


@app.put("/secrets/{name}")
async def put_secret(name: str, body: SecretBody, user: str = Depends(current_user)) -> dict:
    try:
        get_secret_store().put(user, name, body.value)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    return {"stored": name}  # never the value


@app.get("/secrets")
async def list_secrets(user: str = Depends(current_user)) -> dict:
    return {"names": get_secret_store().names(user)}


@app.delete("/secrets/{name}")
async def delete_secret(name: str, user: str = Depends(current_user)) -> dict:
    if not get_secret_store().delete(user, name):
        raise HTTPException(status_code=404, detail="no such secret")
    return {"deleted": name}


# ── Group chat ─────────────────────────────────────────────────────
# One shared thread: the user plus several named agents. A speaker's turn
# (including its internal tool calls) completes atomically — there is no
# token streaming per speaker, only turn_start / turn_end events. The
# stored transcript (GET /groups/{id}) is the source of truth; the stream
# is only the live view of it, so clients should refetch after `result`.


class GroupCreate(BaseModel):
    participants: list[str]  # agent names; the first is the default responder
    title: Optional[str] = None


class GroupPatch(BaseModel):
    title: Optional[str] = None
    participants: Optional[list[str]] = None


class GroupSend(BaseModel):
    message: str


def _group_summary(g) -> dict:
    return {
        "group_id": g.group_id,
        "title": g.title,
        "participants": list(g.participants),
        "round": g.round,
        "ended_reason": g.ended_reason,
        "created_at": g.created_at,
        "last_active": g.last_active,
        "message_count": len(g.messages),
    }


def _group_detail(g) -> dict:
    return {**_group_summary(g), "messages": [asdict(m) for m in g.messages]}


def _owned_group(group_id: str, user: str):
    g = astra_app.group_store.get(group_id)
    if g is None or g.user != user:
        # 404 either way: don't confirm that someone else's group exists.
        raise HTTPException(status_code=404, detail=f"group '{group_id}' not found")
    return g


def _canonical_participants(names: list[str], user: str) -> list[str]:
    """Validate against the directory and return canonical spellings,
    de-duplicated, order preserved."""
    if not names:
        raise HTTPException(status_code=422, detail="a group needs at least one participant")
    try:
        resolved = astra_app.build_participants(names, user=user)
    except AgentDirectoryError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    return list(resolved.keys())


@app.get("/groups")
async def list_groups(limit: int = 50, offset: int = 0, user: str = Depends(current_user)) -> list[dict]:
    return [_group_summary(g) for g in astra_app.group_store.list_groups(user=user, limit=limit, offset=offset)]


@app.post("/groups", status_code=201)
async def create_group(req: GroupCreate, user: str = Depends(current_user)) -> dict:
    names = _canonical_participants(req.participants, user)
    gc = astra_app.make_group(astra_app.build_participants(names, user=user), user=user)
    gc.group.title = (req.title or "").strip() or None
    gc.save()  # persist the empty group so it shows up in the list immediately
    return _group_detail(gc.group)


@app.get("/groups/{group_id}")
async def get_group(group_id: str, user: str = Depends(current_user)) -> dict:
    return _group_detail(_owned_group(group_id, user))


@app.patch("/groups/{group_id}")
async def update_group(group_id: str, req: GroupPatch, user: str = Depends(current_user)) -> dict:
    """Rename a group and/or change its members. Refused with 409 while a
    reply is running: a running turn holds its own copy of the group, and a
    write from here would make its next save fail and lose that reply."""
    _owned_group(group_id, user)
    names = _canonical_participants(req.participants, user) if req.participants is not None else None
    try:
        async with astra_app.guard.hold(group_id):  # the same lock a send holds
            g = _owned_group(group_id, user)  # re-read inside the lock
            if names is not None:
                g.participants = names
            if req.title is not None:
                g.title = req.title.strip()[:80] or None
            g.version += 1
            try:
                astra_app.group_store.save(g)
            except ConcurrentModificationError as exc:
                raise HTTPException(status_code=409, detail=str(exc))
            return _group_detail(g)
    except SessionBusyError:
        raise HTTPException(status_code=409, detail="This group is replying right now. Try again when it has finished.")


@app.delete("/groups/{group_id}")
async def delete_group(group_id: str, user: str = Depends(current_user)) -> dict:
    _owned_group(group_id, user)
    try:
        async with astra_app.guard.hold(group_id):
            astra_app.group_store.delete(group_id)
    except SessionBusyError:
        raise HTTPException(status_code=409, detail="This group is replying right now. Try again when it has finished.")
    return {"status": "deleted", "group_id": group_id}


def _load_group_chat(group_id: str, user: str, callbacks: Optional[Callbacks] = None):
    """Rebuild the live GroupChat from the stored group + the directory's
    CURRENT agent definitions (so editing an agent applies to the next
    message). 409 if a member was deleted or disabled."""
    g = _owned_group(group_id, user)
    try:
        participants = astra_app.build_participants(g.participants, user=user)
    except AgentDirectoryError as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    return astra_app.load_group(
        group_id,
        participants,
        user=user,
        guard=astra_app.guard,  # one lock per group across requests, not one per request
        max_rounds=GROUP_MAX_ROUNDS,
        **({"callbacks": callbacks} if callbacks else {}),
    )


def _prepare_send(gc, text: str) -> str:
    text = (text or "").strip()
    if not text:
        raise HTTPException(status_code=422, detail="message must not be empty")
    # Not rejected here on ended_reason: GroupChat recomputes it on every send
    # (a quota stop clears itself once quota is back), so the library decides
    # and the outcome arrives as the result status.
    if not gc.group.title:
        gc.group.title = text[:60]  # persisted by the send itself
    return text


def _result_payload(result) -> dict:
    return {
        "status": result.status,
        "group_id": result.group_id,
        "error": result.error,
        "speakers": [t.speaker for t in result.turns],
    }


@app.post("/groups/{group_id}/send")
async def group_send(group_id: str, req: GroupSend, user: str = Depends(current_user)) -> dict:
    """Send a message and wait until every selected speaker has replied."""
    gc = _load_group_chat(group_id, user)
    text = _prepare_send(gc, req.message)
    result = await gc.send(text, user=user)
    if result.status == "busy":
        raise HTTPException(status_code=409, detail=result.error or "group is busy")
    return {**_result_payload(result), "group": _group_detail(gc.group)}


@app.post("/groups/{group_id}/stream")
async def group_stream(group_id: str, req: GroupSend, user: str = Depends(current_user)) -> StreamingResponse:
    """Streaming variant of /send. Events: turn_start {speaker},
    turn_end {speaker, message}, result {status, group_id, error, speakers}.
    Errors that happen before the run starts (unknown group, a deleted
    member, empty message) are ordinary HTTP errors, not stream events."""
    queue: asyncio.Queue = asyncio.Queue()
    holder: dict[str, Any] = {}

    async def on_event(**kw):
        kind = kw.get("type")
        if kind == "group_turn_start":
            await queue.put(_sse("turn_start", {"speaker": kw["speaker"]}))
        elif kind == "group_turn_end":
            # GroupChat appends the speaker's message to the group BEFORE it
            # emits turn_end, so the newest stored message is this turn's.
            msg = holder["gc"].group.messages[-1]
            await queue.put(_sse("turn_end", {"speaker": kw["speaker"], "message": asdict(msg)}))

    gc = _load_group_chat(group_id, user, callbacks=Callbacks(on_event=on_event))
    holder["gc"] = gc
    text = _prepare_send(gc, req.message)

    async def run() -> None:
        try:
            result = await gc.send(text, user=user)
            await queue.put(_sse("result", _result_payload(result)))
        except Exception as exc:
            await queue.put(_sse("result", {"status": "error", "error": str(exc), "group_id": group_id}))
        finally:
            await queue.put(_DONE)

    task = asyncio.create_task(run())
    return StreamingResponse(_drain(queue, task), media_type="text/event-stream")


# ── MCP servers ────────────────────────────────────────────────────
# Remote (HTTP) MCP servers added at runtime. Their tools join the shared
# registry as "<server>__<tool>", so they appear in /tools and can be given
# to agents like any other tool. Servers from the server's own config file
# are listed read-only. Secrets (header values) are never returned.

_MCP_HTTP = {
    "invalid": 422,
    "exists": 409,
    "missing": 404,
    "readonly": 409,
    "conflict": 409,
    "connect": 502,
    "unavailable": 501,
    "sign_in": 409,  # wrong auth method chosen, or a stored login stopped working
}


async def _mcp(coro):
    try:
        return await coro
    except McpManagerError as exc:
        raise HTTPException(status_code=_MCP_HTTP.get(exc.kind, 400), detail=str(exc))


class McpTest(BaseModel):
    url: str
    # A null value means "the value already saved for `name`", so an edit
    # form can test the connection without making the user retype a secret.
    headers: dict[str, Optional[str]] = {}
    name: Optional[str] = None


class McpCreate(BaseModel):
    name: str
    url: str
    headers: dict[str, str] = {}
    # "oauth" = sign in at the server's own login page, like ChatGPT/Claude
    # do (works for servers that need no login too). Default: "headers" if
    # any were given, else "none".
    auth: Optional[Literal["none", "headers", "oauth"]] = None


class McpUpdate(BaseModel):
    url: str
    headers: dict[str, Optional[str]] = {}  # names not listed are removed; null keeps the saved value
    enabled: Optional[bool] = None


class McpPatch(BaseModel):
    enabled: Optional[bool] = None
    denied_tools: Optional[list[str]] = None  # remote tool names to hide from the model


@app.get("/mcp/servers")
async def list_mcp_servers() -> dict:
    import importlib.util

    return {
        "available": importlib.util.find_spec("mcp") is not None,  # the optional `mcp` package
        "allow_private_hosts": astra_app.mcp_manager.allow_private_hosts,
        "servers": astra_app.mcp_manager.views(),
    }


@app.post("/mcp/test")
async def test_mcp_server(req: McpTest) -> dict:
    """Connect once and list the tools; registers and saves nothing. A
    failed connection is a normal answer (ok=false), not an HTTP error."""
    try:
        tools = await astra_app.mcp_manager.probe(req.url, req.headers, name=req.name)
    except McpManagerError as exc:
        return {"ok": False, "kind": exc.kind, "error": str(exc), "tools": [], "steps": exc.steps}
    return {"ok": True, "error": None, "tools": tools}


def _callback_url(request: Request) -> str:
    """Where a server's login page sends the browser back to. Set
    ASTRA_PUBLIC_URL when the API is behind a proxy or a different host
    name than the browser uses; otherwise it is derived from the request."""
    base = os.environ.get("ASTRA_PUBLIC_URL") or str(request.base_url)
    return base.rstrip("/") + "/mcp/oauth/callback"


def _sign_in_response(name: str, flow) -> JSONResponse:
    return JSONResponse(
        status_code=202,
        content={
            "status": "sign_in_required",
            "name": name,
            "authorization_url": flow.authorization_url,
            "expires_at": flow.expires_at,
        },
    )


@app.post("/mcp/servers", status_code=201)
async def add_mcp_server(req: McpCreate, request: Request):
    """Connects first; saved only if that works, so a typo never leaves a
    half-registered server behind. With auth="oauth" the answer may be 202
    {status: "sign_in_required", authorization_url}: open that page, log in,
    and the server finishes connecting by itself (poll GET /mcp/servers)."""
    use_oauth = (req.auth or ("headers" if req.headers else "none")) == "oauth"
    flow = await _mcp(
        astra_app.mcp_manager.add(
            req.name,
            req.url,
            req.headers if not use_oauth else {},
            oauth=use_oauth,
            redirect_uri=_callback_url(request) if use_oauth else None,
        )
    )
    if flow is not None:
        return _sign_in_response(req.name, flow)
    return _mcp_view(req.name)


@app.post("/mcp/servers/{name}/authorize")
async def authorize_mcp_server(name: str, request: Request):
    """Sign in again to a server whose saved login stopped working."""
    flow = await _mcp(astra_app.mcp_manager.authorize(name, _callback_url(request)))
    if flow is not None:
        return _sign_in_response(name, flow)
    return _mcp_view(name)


def _callback_page(title: str, message: str, ok: bool) -> HTMLResponse:
    import html as _html

    colour = "#2f9e6e" if ok else "#d9534f"
    body = f"""<!doctype html><meta charset="utf-8"><title>{_html.escape(title)}</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<body style="font-family:system-ui,sans-serif;background:#111;color:#eee;display:grid;place-items:center;min-height:100vh;margin:0">
<main style="max-width:26rem;padding:2rem;text-align:center">
<h1 style="font-size:1.25rem;color:{colour};margin:0 0 .75rem">{_html.escape(title)}</h1>
<p style="color:#bbb;line-height:1.5;margin:0">{_html.escape(message)}</p></main>
<script>if ({str(ok).lower()}) setTimeout(function(){{ window.close(); }}, 1200);</script>"""
    return HTMLResponse(body, status_code=200 if ok else 400)


@app.get("/mcp/oauth/callback")
async def mcp_oauth_callback(
    state: str = "",
    code: Optional[str] = None,
    error: Optional[str] = None,
    error_description: Optional[str] = None,
    iss: Optional[str] = None,
) -> HTMLResponse:
    """Where an MCP server's login page sends the browser back. Unauthenticated
    by necessity (it is a browser redirect); the unguessable `state` ties it
    to the one sign-in that is waiting for it."""
    flow = astra_app.mcp_manager.complete_sign_in(state, code=code, error=error, description=error_description, iss=iss)
    if flow is None:
        return _callback_page(
            "This sign-in link is no longer valid",
            "It expired, was already used, or didn't start here. Go back to Astra and press Add server again.",
            ok=False,
        )
    if error or not code:
        return _callback_page("Sign-in was not completed", "You can close this tab and try again from Astra.", ok=False)
    return _callback_page("You're signed in", "You can close this tab and go back to Astra.", ok=True)


@app.put("/mcp/servers/{name}")
async def update_mcp_server(name: str, req: McpUpdate) -> dict:
    await _mcp(astra_app.mcp_manager.update(name, req.url, req.headers, req.enabled))
    return _mcp_view(name)


@app.patch("/mcp/servers/{name}")
async def patch_mcp_server(name: str, req: McpPatch) -> dict:
    if req.enabled is not None:
        await _mcp(astra_app.mcp_manager.set_enabled(name, req.enabled))
    if req.denied_tools is not None:
        await _mcp(astra_app.mcp_manager.set_denied(name, req.denied_tools))
    return _mcp_view(name)


@app.delete("/mcp/servers/{name}")
async def delete_mcp_server(name: str) -> dict:
    await _mcp(astra_app.mcp_manager.remove(name))
    return {"status": "deleted", "name": name}


@app.post("/mcp/servers/{name}/refresh")
async def refresh_mcp_server(name: str) -> dict:
    """Reconnect if the connection dropped, and re-read the tool list."""
    await _mcp(astra_app.mcp_manager.refresh(name))
    return _mcp_view(name)


@app.post("/mcp/servers/{name}/trust")
async def trust_mcp_server(name: str) -> dict:
    """Accept tools that were quarantined because their description or
    schema changed after first connect."""
    await _mcp(astra_app.mcp_manager.trust(name))
    return _mcp_view(name)


def _mcp_view(name: str) -> dict:
    try:
        return astra_app.mcp_manager.view(name)
    except McpManagerError as exc:
        raise HTTPException(status_code=_MCP_HTTP.get(exc.kind, 400), detail=str(exc))


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="0.0.0.0", port=8000)
