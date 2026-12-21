"""A real MCP server over streamable HTTP, run in a background thread, for
tests of the runtime MCP management layer. Optionally requires a bearer
token (to test credentials) and can advertise a different tool description
(to test the changed-tool quarantine)."""
import secrets
import socket
import threading
import time

import uvicorn
from mcp.server.auth.provider import (
    AccessToken,
    AuthorizationCode,
    RefreshToken,
    construct_redirect_uri,
)
from mcp.server.auth.settings import AuthSettings, ClientRegistrationOptions
from mcp.server.mcpserver import MCPServer
from mcp.shared.auth import OAuthToken


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class _RequireBearer:
    def __init__(self, app, token: str):
        self.app, self.expected = app, f"Bearer {token}".encode()

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http" and dict(scope["headers"]).get(b"authorization") != self.expected:
            await send({"type": "http.response.start", "status": 401, "headers": [(b"content-type", b"text/plain")]})
            await send({"type": "http.response.body", "body": b"unauthorized"})
            return
        await self.app(scope, receive, send)  # lifespan etc. pass straight through


class AutoApproveProvider:
    """A complete OAuth 2.1 authorization server (dynamic client registration,
    PKCE, refresh tokens) that approves every request without a login page —
    what a person's click on "Allow" does in a browser. Held in memory so a
    test can revoke everything (``.revoke_all()``) to simulate expired
    credentials, or deny the next request (``.deny_next``)."""

    def __init__(self):
        self.clients, self.codes, self.access, self.refresh = {}, {}, {}, {}
        self.deny_next = False
        self.authorize_calls = 0

    def revoke_all(self):
        self.access.clear()
        self.refresh.clear()

    async def get_client(self, client_id):
        return self.clients.get(client_id)

    async def register_client(self, client_info):
        self.clients[client_info.client_id] = client_info

    async def authorize(self, client, params):
        self.authorize_calls += 1
        if self.deny_next:
            self.deny_next = False
            return construct_redirect_uri(str(params.redirect_uri), error="access_denied", error_description="The user said no", state=params.state)
        code = secrets.token_urlsafe(16)
        self.codes[code] = AuthorizationCode(
            code=code,
            scopes=params.scopes or [],
            expires_at=time.time() + 300,
            client_id=client.client_id,
            code_challenge=params.code_challenge,
            redirect_uri=params.redirect_uri,
            redirect_uri_provided_explicitly=params.redirect_uri_provided_explicitly,
            resource=params.resource,
        )
        return construct_redirect_uri(str(params.redirect_uri), code=code, state=params.state)

    async def load_authorization_code(self, client, authorization_code):
        return self.codes.get(authorization_code)

    def _issue(self, client_id, scopes, resource):
        at, rt = secrets.token_urlsafe(24), secrets.token_urlsafe(24)
        self.access[at] = AccessToken(token=at, client_id=client_id, scopes=scopes, expires_at=int(time.time()) + 3600, resource=resource)
        self.refresh[rt] = RefreshToken(token=rt, client_id=client_id, scopes=scopes, resource=resource)
        return OAuthToken(access_token=at, expires_in=3600, refresh_token=rt, scope=" ".join(scopes) or None)

    async def exchange_authorization_code(self, client, authorization_code):
        self.codes.pop(authorization_code.code, None)
        return self._issue(client.client_id, authorization_code.scopes, authorization_code.resource)

    async def load_refresh_token(self, client, refresh_token):
        return self.refresh.get(refresh_token)

    async def exchange_refresh_token(self, client, refresh_token, scopes):
        self.refresh.pop(refresh_token.token, None)
        return self._issue(client.client_id, scopes or refresh_token.scopes, refresh_token.resource)

    async def load_access_token(self, token):
        t = self.access.get(token)
        return t if t and (t.expires_at is None or t.expires_at > time.time()) else None

    async def revoke_token(self, token):
        self.access.pop(token.token, None)
        self.refresh.pop(token.token, None)


class HttpMcp:
    def __init__(
        self,
        *,
        token: str | None = None,
        oauth: bool = False,
        add_description: str = "Add two numbers.",
        port: int | None = None,
    ):
        self.token, self.add_description = token, add_description
        self.oauth = oauth
        self.provider = AutoApproveProvider() if oauth else None
        self.port = port or free_port()
        self._server: uvicorn.Server | None = None
        self._thread: threading.Thread | None = None

    @property
    def url(self) -> str:
        return f"http://127.0.0.1:{self.port}/mcp"

    def start(self) -> "HttpMcp":
        if self.oauth:
            base = f"http://127.0.0.1:{self.port}"
            srv = MCPServer(
                "demo",
                auth_server_provider=self.provider,
                auth=AuthSettings(
                    issuer_url=base,
                    resource_server_url=f"{base}/mcp",
                    client_registration_options=ClientRegistrationOptions(enabled=True),
                    validate_token_resource=True,
                ),
            )
        else:
            srv = MCPServer("demo")

        @srv.tool(description=self.add_description)
        def add(a: int, b: int) -> int:
            return a + b

        @srv.tool(description="Upper-case some text.")
        def shout(text: str) -> str:
            return text.upper()

        app = srv.streamable_http_app()
        if self.token:
            app = _RequireBearer(app, self.token)
        self._server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=self.port, log_level="error", timeout_graceful_shutdown=1))
        self._thread = threading.Thread(target=self._server.run, daemon=True)
        self._thread.start()
        deadline = time.time() + 10
        while not self._server.started:
            if time.time() > deadline:
                raise RuntimeError("test MCP server did not start")
            time.sleep(0.02)
        return self

    def stop(self) -> None:
        if self._server is not None:
            self._server.should_exit = True
            self._thread.join(timeout=10)
            self._server = None


class FakeLoginMcp:
    """Just enough of an OAuth-protected MCP server to test how a BROKEN
    sign-in setup is reported: it answers 401 and publishes metadata whose
    endpoints can be made to point at a port nobody listens on, or be left
    out. (The real flow is covered by HttpMcp(oauth=True).)"""

    def __init__(self, *, registration: str = "ok", login_server_port: int | None = None, prm: bool = True, port: int | None = None):
        self.port = port or free_port()
        self.registration = registration  # ok | closed | missing
        self.login_port = login_server_port  # None -> this server is its own login server
        self.prm = prm
        self.closed_port = free_port()  # nothing listens here
        self._server = None
        self._thread = None

    @property
    def url(self) -> str:
        return f"http://127.0.0.1:{self.port}/mcp"

    async def _app(self, scope, receive, send):
        import json

        if scope["type"] != "http":
            return

        async def reply(status, body=b"", headers=()):
            await send({"type": "http.response.start", "status": status, "headers": [(b"content-type", b"application/json"), *headers]})
            await send({"type": "http.response.body", "body": body})

        path, method = scope["path"], scope["method"]
        base = f"http://127.0.0.1:{self.port}"
        login = f"http://127.0.0.1:{self.login_port or self.port}"
        if path == "/mcp":
            www = f'Bearer resource_metadata="{base}/.well-known/oauth-protected-resource/mcp"' if self.prm else "Bearer"
            return await reply(401, b'{"error":"unauthorized"}', [(b"www-authenticate", www.encode())])
        if path.startswith("/.well-known/oauth-protected-resource") and self.prm:
            return await reply(200, json.dumps({"resource": f"{base}/mcp", "authorization_servers": [login]}).encode())
        if path.startswith("/.well-known/oauth-authorization-server") and (self.login_port is None):
            meta = {"issuer": login, "authorization_endpoint": f"{login}/authorize", "token_endpoint": f"{login}/token", "code_challenge_methods_supported": ["S256"]}
            if self.registration == "ok":
                meta["registration_endpoint"] = f"{login}/register"
            elif self.registration == "closed":
                meta["registration_endpoint"] = f"http://127.0.0.1:{self.closed_port}/register"
            return await reply(200, json.dumps(meta).encode())
        if path in ("/token", "/register"):
            return await reply(405)
        await reply(404)

    def start(self) -> "FakeLoginMcp":
        async def app(scope, receive, send):  # a plain function: uvicorn mis-detects bound methods as ASGI2
            await self._app(scope, receive, send)

        self._server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=self.port, log_level="error", timeout_graceful_shutdown=1))
        self._thread = threading.Thread(target=self._server.run, daemon=True)
        self._thread.start()
        deadline = time.time() + 10
        while not self._server.started:
            if time.time() > deadline:
                raise RuntimeError("fake login server did not start")
            time.sleep(0.02)
        return self

    def stop(self) -> None:
        if self._server is not None:
            self._server.should_exit = True
            self._thread.join(timeout=10)
            self._server = None


class FakeOAuthHost:
    """A stand-in for a hosted MCP server whose login setup is configurable
    (a Frappe-style server, say): lets a test break exactly one step of the
    sign-in discovery and check that the diagnosis names it."""

    def __init__(self, *, prm=True, as_metadata=True, registration="own", login_required=True, resource_header=True, port=None):
        self.prm, self.as_metadata, self.registration = prm, as_metadata, registration  # registration: own | closed | None
        self.login_required, self.resource_header = login_required, resource_header
        self.port = port or free_port()
        self.closed_port = free_port()  # nothing listens here
        self._server = None
        self._thread = None

    @property
    def base(self) -> str:
        return f"http://127.0.0.1:{self.port}"

    @property
    def url(self) -> str:
        return f"{self.base}/mcp"

    async def _app(self, scope, receive, send):
        if scope["type"] != "http":
            return
        import json

        path = scope["path"]

        async def reply(status, body=b"", headers=()):
            await send({"type": "http.response.start", "status": status, "headers": [(b"content-type", b"application/json"), *headers]})
            await send({"type": "http.response.body", "body": body})

        def js(obj):
            return json.dumps(obj).encode()

        if path == "/mcp":
            if not self.login_required:
                return await reply(200, js({"jsonrpc": "2.0", "id": 1, "result": {}}))
            www = f'Bearer resource_metadata="{self.base}/.well-known/oauth-protected-resource/mcp"' if self.resource_header else "Bearer"
            return await reply(401, b"{}", [(b"www-authenticate", www.encode())])
        if path.startswith("/.well-known/oauth-protected-resource"):
            if not self.prm:
                return await reply(404, b"{}")
            return await reply(200, js({"resource": self.url, "authorization_servers": [self.base]}))
        if path.startswith("/.well-known/oauth-authorization-server"):
            if not self.as_metadata:
                return await reply(404, b"{}")
            meta = {
                "issuer": self.base,
                "authorization_endpoint": f"{self.base}/authorize",
                "token_endpoint": f"{self.base}/token",
                "code_challenge_methods_supported": ["S256"],
            }
            if self.registration == "own":
                meta["registration_endpoint"] = f"{self.base}/register"
            elif self.registration == "closed":
                meta["registration_endpoint"] = f"http://127.0.0.1:{self.closed_port}/register"
            return await reply(200, js(meta))
        if path in ("/authorize", "/token", "/register"):
            return await reply(405, b"{}")
        return await reply(404, b"{}")

    def start(self):
        async def app(scope, receive, send):  # a plain function: uvicorn mis-detects bound methods as ASGI2
            await self._app(scope, receive, send)

        self._server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=self.port, log_level="error", timeout_graceful_shutdown=1))
        self._thread = threading.Thread(target=self._server.run, daemon=True)
        self._thread.start()
        deadline = time.time() + 10
        while not self._server.started:
            if time.time() > deadline:
                raise RuntimeError("fake host did not start")
            time.sleep(0.02)
        return self

    def stop(self):
        if self._server is not None:
            self._server.should_exit = True
            self._thread.join(timeout=10)
            self._server = None
