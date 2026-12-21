"""OAuth sign-in for remote MCP servers — the "log in in a new tab" flow.

Hosted MCP servers (Frappe, Linear, GitHub, ...) don't take a pasted token;
they send you to their own login page, like ChatGPT and Claude do. The MCP
SDK already implements the protocol (discovery, dynamic client registration,
PKCE, token exchange, refresh). What it cannot do on its own is the human
part, and a web app has to supply two things:

    redirect_handler(url)   "send the user to this page"  -> we hand the URL
                            to the browser (the REST layer returns it)
    callback_handler()      "wait for them to come back"  -> we wait until
                            the REST layer's /mcp/oauth/callback receives the
                            redirect (code + state) and delivers it here

Interactive sign-in only ever happens when a person asked for it. Reconnects
at startup use a non-interactive provider: if the stored tokens can't be
refreshed it raises OAuthRequired immediately (nobody is there to log in)
and the server shows as "sign in again" instead of hanging the app.

Nothing here touches the network itself; the SDK does.
"""

from __future__ import annotations

import asyncio
import logging
import time
from dataclasses import dataclass, field
from typing import Any, Callable, Optional
from urllib.parse import parse_qs, urlparse

from .mcp_source import OAuthRequired, SignInDenied

logger = logging.getLogger(__name__)

SIGN_IN_TIMEOUT = 300.0  # how long a person gets to finish logging in
FINISHED_RETENTION = 120.0  # how long a failed attempt stays visible to a polling UI


class RecordTokenStorage:
    """The SDK's TokenStorage over a plain dict (client registration +
    tokens) so it can live inside an McpServerRecord. ``on_change`` runs
    after every write, which is how refreshed tokens reach the database."""

    def __init__(self, data: Optional[dict] = None, on_change: Optional[Callable[[dict], None]] = None) -> None:
        self.data: dict[str, Any] = data if data is not None else {}
        self._on_change = on_change

    async def get_tokens(self):
        from mcp.shared.auth import OAuthToken

        t = self.data.get("tokens")
        return OAuthToken.model_validate(t) if t else None

    async def set_tokens(self, tokens) -> None:
        self.data["tokens"] = tokens.model_dump(mode="json", exclude_none=True)
        self._changed()

    async def get_client_info(self):
        from mcp.shared.auth import OAuthClientInformationFull

        c = self.data.get("client_info")
        return OAuthClientInformationFull.model_validate(c) if c else None

    async def set_client_info(self, info) -> None:
        self.data["client_info"] = info.model_dump(mode="json", exclude_none=True)
        self._changed()

    def _changed(self) -> None:
        if self._on_change is not None:
            try:
                self._on_change(self.data)
            except Exception:  # noqa: BLE001 - never break a connection over a failed save
                logger.exception("could not persist refreshed OAuth data")


@dataclass
class SignInFlow:
    """One person-in-the-loop sign-in attempt."""

    name: str
    url: str
    redirect_uri: str
    existing: bool = False  # re-signing-in a saved server (vs. adding a new one)
    state: str = "starting"  # starting | waiting | completed | failed
    authorization_url: Optional[str] = None
    error: Optional[str] = None
    error_kind: str = "connect"
    expires_at: float = 0.0
    finished_at: Optional[float] = None
    oauth_state: Optional[str] = None
    task: Optional[asyncio.Task] = None
    url_ready: asyncio.Event = field(default_factory=asyncio.Event)
    result: "asyncio.Future" = field(default_factory=lambda: asyncio.get_running_loop().create_future())

    @property
    def active(self) -> bool:
        return self.state in ("starting", "waiting")


def _code_result(code: str, state: Optional[str], iss: Optional[str]):
    try:
        from mcp.shared.auth import AuthorizationCodeResult  # SDK 2.x

        return AuthorizationCodeResult(code=code, state=state, iss=iss)
    except ImportError:  # SDK 1.x: a plain (code, state) tuple
        return (code, state)


class SignInCoordinator:
    def __init__(self, *, timeout: float = SIGN_IN_TIMEOUT) -> None:
        self.timeout = timeout
        self.flows: dict[str, SignInFlow] = {}  # by lower-cased server name
        self._by_state: dict[str, SignInFlow] = {}

    # ── flows ────────────────────────────────────────────────────
    def get(self, name: str) -> Optional[SignInFlow]:
        return self.flows.get(name.lower())

    def create(self, name: str, url: str, redirect_uri: str, *, existing: bool = False) -> SignInFlow:
        flow = SignInFlow(name=name, url=url, redirect_uri=redirect_uri, existing=existing)
        self.flows[name.lower()] = flow
        return flow

    def finish(self, flow: SignInFlow, *, error: Optional[str] = None, kind: str = "connect") -> None:
        flow.finished_at = time.time()
        if error is None:
            flow.state = "completed"
        else:
            flow.state, flow.error, flow.error_kind = "failed", error, kind
        if flow.oauth_state:
            self._by_state.pop(flow.oauth_state, None)
        if flow.state == "completed" and self.flows.get(flow.name.lower()) is flow:
            del self.flows[flow.name.lower()]  # the saved record takes over from here

    async def cancel(self, name: str) -> None:
        flow = self.flows.pop(name.lower(), None)
        if flow is None:
            return
        if flow.oauth_state:
            self._by_state.pop(flow.oauth_state, None)
        if flow.task is not None and not flow.task.done():
            flow.task.cancel()
            try:
                await flow.task
            except BaseException:  # noqa: BLE001 - cancelled, or already failed
                pass

    def prune(self) -> None:
        now = time.time()
        for key, flow in list(self.flows.items()):
            if flow.state == "failed" and flow.finished_at and now - flow.finished_at > FINISHED_RETENTION:
                del self.flows[key]

    def deliver(
        self,
        state: str,
        *,
        code: Optional[str] = None,
        error: Optional[str] = None,
        description: Optional[str] = None,
        iss: Optional[str] = None,
    ) -> Optional[SignInFlow]:
        """Called by the REST layer when the browser comes back from the
        login page. Returns the flow it belonged to, or None if the state is
        unknown or already used (expired, replayed, or someone else's)."""
        flow = self._by_state.pop(state, None)
        if flow is None or flow.result.done():
            return None
        if error or not code:
            flow.result.set_exception(SignInDenied(f"Sign-in was refused: {description or error or 'no code returned'}"[:200]))
        else:
            flow.result.set_result(_code_result(code, state, iss))
        return flow

    # ── the SDK provider ─────────────────────────────────────────
    def provider(
        self,
        url: str,
        storage: RecordTokenStorage,
        *,
        flow: Optional[SignInFlow],
        redirect_uri: Optional[str] = None,
    ):
        """An OAuthClientProvider. With a ``flow`` it is interactive (hands
        the login URL out, waits for the callback); without one it only
        reuses/refreshes stored tokens and raises OAuthRequired if a login
        would be needed."""
        from mcp.client.auth import OAuthClientProvider
        from mcp.shared.auth import OAuthClientMetadata

        async def redirect_handler(auth_url: str) -> None:
            # A finished flow must never open a new login: the connection it
            # created keeps this provider, and a later token failure would
            # otherwise wait on a flow nobody is watching.
            if flow is None or not flow.active:
                raise OAuthRequired("sign-in required")
            flow.oauth_state = (parse_qs(urlparse(auth_url).query).get("state") or [None])[0]
            if flow.oauth_state:
                self._by_state[flow.oauth_state] = flow
            flow.authorization_url = auth_url
            flow.expires_at = time.time() + self.timeout
            flow.state = "waiting"
            flow.url_ready.set()

        async def callback_handler():
            if flow is None:  # pragma: no cover - redirect_handler already raised
                raise OAuthRequired("sign-in required")
            try:
                return await asyncio.wait_for(asyncio.shield(flow.result), self.timeout)
            except asyncio.TimeoutError:
                raise SignInDenied("Sign-in wasn't completed in time.")

        registered = (storage.data.get("client_info") or {}).get("redirect_uris") or []
        uri = redirect_uri or (registered[0] if registered else "http://127.0.0.1/mcp/oauth/callback")
        metadata = OAuthClientMetadata(
            client_name="Astra",
            redirect_uris=[uri],
            grant_types=["authorization_code", "refresh_token"],
            response_types=["code"],
            token_endpoint_auth_method="none",  # a public client: PKCE instead of a secret
        )
        return OAuthClientProvider(
            server_url=url,
            client_metadata=metadata,
            storage=storage,
            redirect_handler=redirect_handler,
            callback_handler=callback_handler,
        )
