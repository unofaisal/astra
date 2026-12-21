# astra

A general-purpose agent harness, ported from a Frappe-native original.
Everything that used to require Frappe (doctypes, Redis, socket.io
realtime, ERPNext-specific tools) has been replaced with small pluggable
protocols so it runs anywhere — a script, FastAPI, a Slack bot, a CLI, tests.

## What's the same as the original

- Turn loop: build messages → call the model → run any tool calls in
  parallel → repeat.
- Full session persistence (messages, tool calls, tokens, cost) with
  checkpointing after every completed step, so a crash mid-run never
  loses more than the in-flight step.
- Tool-call lifecycle: `pending → running → success/error/cancelled/
  awaiting_clarification`.
- Loop detection (same tool + same args N times in a row → hard stop).
- `request_clarification`: a tool can pause the turn to ask the user a
  question; the run resumes later from exactly where it left off.
- `delegate_task`: spin up an isolated sub-agent, depth-limited via a
  ContextVar so it's correct even under concurrent tool calls.
- Reasoning-token buffering/replay, streamed or non-streamed, provider
  by provider (OpenAI/Anthropic/OpenRouter/... reasoning strategies —
  the entire `providers/` tree ported essentially unchanged, since it
  was already Frappe-free).
- Crash recovery: dangling `pending` tool calls get synthesized error
  results so history stays valid for the next call.

## What changed, and why

| Original (Frappe-native) | astra |
|---|---|
| "Agent session" doctype + child tables | `astra.storage.Session` (plain dataclass) behind a `Store` protocol — 4 methods: `get/save/delete/list_sessions`. Default: `SQLiteStore` (one file, zero setup). `MemoryStore` also included. **Bring your own** by implementing the protocol against Postgres, Dynamo, whatever. |
| Redis stop-flag / clarify-resume context | `astra.signals.SignalStore` protocol (`set/get/delete`, TTL). Default: `InMemorySignalStore`. Swap for Redis yourself if you need it shared across worker processes. |
| `frappe.publish_realtime` | `astra.events.Callbacks` — a dataclass of plain callables (`on_token`, `on_reasoning`, `on_tool_start`, `on_tool_result`, `on_clarification_request`, `on_done`, `on_error`, plus a catch-all `on_event`). Wire them to websockets, SSE, a queue, stdout — your call. Sync or async callables both work. |
| Hardcoded ERPNext identity/tool-guidance prompt in `setup.py` | `astra.prompts.PromptBuilder` — join any number of `Callable[[], str]` "parts". `from_markdown_file()` reads a `.md` file fresh each call (matches your "markdown files for system prompt and skills" preference); `from_text()` wraps a static string; `load_skills_index()` auto-lists a skills directory. Build your prompt however you want — it's just text. |
| "Agent Setup" singleton doctype | `astra.config.AgentConfig` / `ProviderCredentials` — plain dataclasses, `from_env()` helper. |
| "Skill" doctype | Markdown files under a directory (`astra/tools/skill_tools/`), via `configure_skills_dir()`. `list_skills`/`view_skill`/`create_skill` tools operate on `*.md` files directly. |
| `frappe_tools/` (ERPNext document/report/workflow tools) | **Dropped entirely**, per your instruction — this is a general harness now. |
| `anomaly/` | **Dropped**, per your instruction. |
| Frappe-specific notification channels (`notify.py`, `human_approval`) | **Dropped for now** — these belonged to the workflow engine, which you asked to defer. |
| `workflow/`, `trigger.py`, `verify.py` | **Deferred**, per your instruction — you'll want multiple entry points later (manual chat, webhook, n8n-style workflow steps). The pieces that make that easy are already in place: `Callbacks` for transport-agnostic events, `Provenance` for trigger bookkeeping, the `ClarificationPending`/pause-marker pattern the workflow engine's `WorkflowPaused` will mirror. |
| `pdf_tools/` (BBS-extractor etc.) | **Dropped** — too domain-specific to the original business to generalize meaningfully. |

## Layout

```
astra/
  config.py           AgentConfig / ProviderCredentials (plain dataclasses)
  events.py           Callbacks — your event hooks
  signals.py           SignalStore — stop flags, clarification resume-context
  prompts.py           PromptBuilder — markdown-file or callable-based prompt assembly
  storage/
    base.py             Session/MessageRow/ToolCallRow + Store protocol
    sqlite_store.py      default Store (zero setup)
    memory_store.py       in-memory Store (tests/ephemeral)
  providers/            ported ~as-is (already Frappe-free): provider configs,
                         registry, OpenAI-compatible client w/ streaming + retries
  tools/
    decorator.py, loader.py, executor.py   ported ~as-is (already Frappe-free)
    clarify_approval_tools/   request_clarification
    delegate_tools/            delegate_task (needs configure_delegate() at startup)
    skill_tools/                list/view/create skill (markdown files)
  agent/
    conversation.py     session state, history reconstruction, tool lifecycle, events
    agent.py             the turn loop
    runner.py             convenience entry points (run_turn, resume_after_clarification, ...)
  agent_types/messages.py   Message/MessageList aliases
examples/
  quickstart.py         end-to-end wiring example
```

## Quickstart

```bash
pip install -e .
export ASTRA_PROVIDER=openai ASTRA_API_KEY=sk-... ASTRA_MODEL=gpt-4o-mini
python examples/cli.py
```

### The SDK — one import, configure once, reuse everywhere

`astra.create_astra(...)` is the single entry point. It builds and holds
the shared `Store`/`ToolRegistry`/`SignalStore` once; you call `.chat()`
per message from anywhere in your app afterward.

```python
from astra import create_astra

app = create_astra(
    provider="openai",
    api_key="sk-...",
    model="gpt-4o-mini",
    tools_dir="astra/tools",         # auto-loads every tool group
    system_prompt="You are helpful.",
)

result = await app.chat("Hello!")
print(result.final_text, result.session_id)

# continue the same conversation later, anywhere, just by passing the id back:
result = await app.chat("And then?", session_id=result.session_id)
```

Handling a clarification pause:

```python
result = await app.chat("Cancel my order")
if result.status == "clarification_pending":
    answer = input("...")  # or however your UI collects it
    result = await app.resume(result.session_id, result.clarification_id, answer)
```

Stopping a run cooperatively (checked at the next loop/tool boundary):

```python
app.stop(session_id)
```

For full control over every knob (pricing lookup, attachments builder,
delegate resolver, a custom `Store`), build `AstraSettings` directly:

```python
from astra import Astra, AstraSettings
from astra.config import AgentConfig, ProviderCredentials

settings = AstraSettings(
    agent_config=AgentConfig(credentials=ProviderCredentials(provider="anthropic", api_key="...")),
    store=my_custom_store,          # any object matching the Store protocol
    skills_dir="skills",
    delegate_resolver=my_agent_lookup_fn,
)
app = Astra(settings)
```

A full terminal chat client built entirely on this SDK (streaming
tokens, tool activity, clarification prompts) is in `examples/cli.py`.

### REST API

A ready-to-run FastAPI app, also built entirely on the SDK, is in
`examples/api/main.py`.

```bash
pip install -e ".[api]"
export ASTRA_PROVIDER=openai ASTRA_API_KEY=sk-... ASTRA_MODEL=gpt-4o-mini
uvicorn examples.api.main:app --reload
```

| Endpoint | Purpose |
|---|---|
| `POST /chat` | Send a message, wait for the full result |
| `POST /chat/stream` | Same, but Server-Sent Events (`token`, `reasoning`, `tool_start`, `tool_result`, `clarification_request`, `result`) |
| `POST /chat/resume` | Answer a paused clarification |
| `POST /sessions/{id}/stop` | Cooperative stop |
| `GET /sessions/{id}` | Fetch a session's full state |
| `GET /sessions` | List sessions (optionally `?user=...`) |
| `GET /health` | Health check; includes the backend `version` |
| `GET/POST /projects`, `GET/PATCH/DELETE /projects/{id}` | Projects: folders for chats, with shared instructions. `DELETE ?sessions=keep\|delete` says what happens to the chats |
| `GET /sessions`, `POST /sessions`, `PATCH /sessions/{id}` | List chats (`?project_id=`, `?unassigned=true`, `?q=`); create an empty chat in a project; rename a chat and/or move it between projects |
| `GET /search?q=` | Search chats (title and message text, with a snippet), group chats and projects in one call |
| `GET /usage?days=30&tz_offset=` | Tokens and estimated cost per day, model and chat (local days; `tz_offset` in minutes) |
| `GET/POST /agents`, `GET/PUT/DELETE /agents/{name}` | Agent directory (named agents for group chat and `delegate_task`) |
| `GET /providers`, `POST /providers/models` | Every supported provider; and the models one serves *right now* (live → cached → stale → built-in fallback) |
| `GET /mcp/servers`, `POST /mcp/servers`, `PUT/PATCH/DELETE /mcp/servers/{name}` | Remote MCP servers added at runtime: list, add, edit, enable/disable, per-tool switches, remove |
| `GET /mcp/oauth/callback`, `POST /mcp/servers/{name}/authorize` | Where a server's login page sends the browser back; sign in again to a saved server |
| `POST /mcp/test`, `POST /mcp/servers/{name}/refresh`, `POST /mcp/servers/{name}/trust` | Test a connection without saving; reconnect + re-read tools; accept tools quarantined for changing |
| `GET /tools` | Registered tool names (for an agent's tool allow-list) |
| `GET/POST /groups`, `GET/PATCH/DELETE /groups/{id}` | Group chats: several agents + you in one thread |
| `POST /groups/{id}/send`, `POST /groups/{id}/stream` | Send a message; the stream emits `turn_start`, `turn_end`, `result` |

**Projects.** A project (`POST /projects {name, description, instructions}`)
groups chats. Start a chat inside one with `project_id` on `/chat` or
`/chat/stream`, or move an existing chat with `PATCH /sessions/{id}
{project_id}` (`null` removes it). A project's `instructions` are added to
the system prompt of every chat in it, from the next message on. Renames and
moves take the chat's lock, so they return 409 while that chat is replying
instead of corrupting it. Deleting a project keeps its chats unless
`?sessions=delete`. Persistence: `ProjectSQLiteStore` in the same database
file as sessions (`astra/projects.py`).

**Usage.** `GET /usage` is computed from the stored transcripts (every
assistant message records its model and token counts), so there is no second
source of truth; days are the caller's local days. Cost is `0` until the
provider's pricing is known.

**Group chat over REST.** Define agents once (`POST /agents`: name, system
prompt, optional model / tool allow-list), create a group from their names
(`POST /groups`), then `POST /groups/{id}/stream`. A speaker's turn arrives
whole (`turn_start` → `turn_end` with the stored message); there is no
per-token streaming inside a group. `@name` addresses an agent,
`@everyone` all of them, no mention → the group's first participant.
`GET /groups/{id}` is the source of truth — clients should refetch it after
`result`. Participants are rebuilt from the directory on every message, so
editing an agent applies to the next reply. Aborting the stream request
cancels the run (that is the UI's Stop button); nothing half-written is
stored. Config: `ASTRA_GROUP_MAX_ROUNDS` (default 500) caps total speaker
turns per group. Sessions, groups and agents share the one SQLite file
(`ASTRA_DB_PATH`).

**Live model lists.** Providers add and retire models constantly, so
`POST /providers/models {provider, api_key?, base_url_override?, refresh?}`
asks the provider's own `/models` endpoint (`astra/providers/catalog.py`).
It never errors: the answer's `source` is `live`, `cached` (10 min, per
provider + key fingerprint), `stale` (provider down, older result) or
`fallback` (the curated short list), with `error` saying why. A saved key is
only ever used for the provider it belongs to, so the settings page can list a
*new* provider's models by passing the key being typed. No key → no request.
Obvious non-chat models (embeddings, speech, image) are filtered; the list can
still be incomplete, so the UI always allows typing a model id.

**MCP servers at runtime.** `POST /mcp/servers {name, url, headers}` connects
to a remote (streamable-HTTP) MCP server and, only if that works, saves it
(`astra/tools/mcp_manager.py` + `mcp_store.py`, persisted in the same SQLite
file and reconnected on startup; a server that is down at boot never blocks
the app and can be retried with `/refresh`). Its tools join the shared
registry as `<server>__<tool>`, so they show up in `/tools` and in agents'
tool allow-lists. `POST /mcp/test` checks a URL + credentials first; a failure
comes back as `{ok:false, error}` with a plain reason (bad token, wrong path,
redirect, not an MCP server, unreachable).
**Servers that need you to sign in (OAuth).** Hosted MCP servers (Frappe,
Linear, GitHub, ...) don't take a pasted token: they send you to their own
login page, as ChatGPT and Claude do. `POST /mcp/servers {auth: "oauth"}`
answers `202 {status: "sign_in_required", authorization_url}`; open that URL in
a browser tab, log in and approve, and the server finishes connecting by
itself (poll `GET /mcp/servers`: `status` goes `signing_in` → `connected`).
The MCP SDK does the protocol (discovery, dynamic client registration, PKCE,
token refresh); `astra/tools/mcp_oauth.py` supplies the person-in-the-loop
part. The login page sends the browser back to `GET /mcp/oauth/callback` on
THIS API, so the browser must be able to reach the API at the address in the
request (set `ASTRA_PUBLIC_URL` when it sits behind a proxy or another host
name). Tokens are stored with the server record; after a restart they are
reused and refreshed without asking again, and if they stop working the server
shows `needs_sign_in` and `POST /mcp/servers/{name}/authorize` starts a new
login. Sign-in mode also works for servers that need no login at all.

Safety: only HTTP(S) servers can be added from the API (spawning local
commands from a web form would be remote code execution; stdio servers stay a
server-side `AstraSettings.mcp_servers` entry and show up read-only). Header
values (e.g. a bearer token) are stored in plain text in the database file and
never returned by the API. Link-local / cloud-metadata addresses are always
refused; set `ASTRA_MCP_ALLOW_PRIVATE=0` to also refuse loopback/private
addresses when the API is reachable by people you don't trust. A tool whose
description or schema changes after first connect is quarantined until you
call `/trust` (the UI's "I've reviewed the changes" button). Needs the
optional `mcp` package (`pip install "astra[mcp]"`).

**Deliberately out of scope for this pass** (see the module docstring
in `examples/api/main.py` for detail):
- **No auth.** Every endpoint is open — add a real auth dependency
  before exposing this publicly; nothing currently stops one caller
  from reading/resuming/stopping another's session by guessing its id.
- **Single worker only.** The default `SignalStore` (stop-flags) is
  in-process — `stop()` only reaches a run on the *same* worker. A
  Redis-backed `SignalStore` (same 3-method contract) is the fix for
  multi-worker/multi-replica deployments — not built this pass.
- **`SQLiteStore` by default** — fine for light/moderate load; swap in
  `examples/postgres_store.py`'s `PostgresStore` for real concurrent
  traffic.

### Testing

```bash
pip install -e ".[dev]"
pytest tests/ -q
```

59 tests covering: basic/multi-turn chat, parallel tool calls, loop
detection (both "model recovers" and "model never listens → max_turns"
cases), provider errors, model-stops-mid-thought handling, cooperative
stop, every callback hook (sync and async), a hand-written duck-typed
`Store` with zero astra imports, `SQLiteStore` durability across
separate instances, clarification pause/resume (including resolving one
after many unrelated sessions ran to completion in between), crash
recovery, `delegate_task` (basic/unknown-agent/disabled/unconfigured/
depth-limit-enforced), Provenance-tagged cron/webhook-style invocations,
a regression test for a real module-identity bug in the tool loader,
and the full REST API (including SSE streaming and clarification-over-
SSE). No network calls — a scriptable `FakeProvider` in
`tests/conftest.py` stands in for the LLM everywhere.

### Lower-level access, if you need it

Everything `Astra` wraps is still directly usable — `Conversation`,
`Agent`, `Store`, `Callbacks`, `ToolRegistry`, `run_turn` etc. — for
cases the SDK doesn't cover (e.g. holding onto an `Agent` instance
mid-run, or building your own orchestration around `Conversation`
directly instead of per-call session construction):

```python
from astra.storage import SQLiteStore
from astra.tools.decorator import ToolRegistry
from astra.tools.loader import load_tools
from astra.agent.conversation import Conversation
from astra.agent.runner import run_turn
from astra.config import AgentConfig

store = SQLiteStore("sessions.db")
registry = ToolRegistry()
load_tools(registry, "astra/tools")

conversation = Conversation(store=store, user="alice")
config = AgentConfig.from_env()

result = await run_turn(conversation, registry, config, "Hello!", system_prompt="You are helpful.")
print(result.final_text)
```

## Browser tool (live view)

The agent can drive a real headless Chromium while the user watches it in the chat.
Tools: `browser_navigate`, `browser_snapshot`, `browser_click`, `browser_type`,
`browser_press_key`, `browser_scroll`, `browser_select_option`, `browser_back`,
`browser_wait`, `browser_close` (`astra/tools/browser_tools/`).

```
pip install -e ".[browser]" && playwright install chromium     # then restart the API
```

* **How the model sees a page.** Each call returns text: the page's interactive
  elements with short refs (`[ref=e12]`) plus its visible text. Actions take a ref and
  return a fresh snapshot, so one tool call is one step. (Same idea as Playwright MCP.)
* **Live view.** While a call runs, throttled screenshots go out as
  `tool_output` SSE events (`stream: "browser_frame"`, JSON with `image`, `url`,
  `title`, `label`, `call_id`); every call ends with a full-size frame, saved to
  `ASTRA_BROWSER_DIR` so a reloaded chat still shows it
  (`GET /sessions/{id}/browser/{call_id}/frame`).
* **Take control.** `POST /sessions/{id}/browser/input` (click / type / key / scroll /
  refresh) lets the user sign in or solve a captcha between agent steps; the agent
  cannot type into password fields. `DELETE /sessions/{id}/browser` closes it;
  `GET /browser/status` says whether the tool is usable.
* **One browser per chat**, kept between turns, closed when idle or when the chat is deleted.

| Env var | Default | |
|---|---|---|
| `ASTRA_BROWSER` | `1` | `0` hides the tools |
| `ASTRA_BROWSER_HEADLESS` | `1` | |
| `ASTRA_BROWSER_ALLOW_PRIVATE` | `0` | `1` lets it open localhost / LAN pages. Link-local and cloud-metadata addresses are always refused |
| `ASTRA_BROWSER_MAX_SESSIONS` | `3` | least-recently-used idle one is closed |
| `ASTRA_BROWSER_IDLE_TTL` | `600` | seconds |
| `ASTRA_BROWSER_MAX_FPS` | `3` | live frame rate |
| `ASTRA_BROWSER_DIR` | `astra_browser` | saved last frames |
| `ASTRA_BROWSER_CHANNEL` / `_EXECUTABLE` | unset | use installed Chrome |
| `ASTRA_BROWSER_ENGINE` | `auto` | `auto`, `patchright` or `playwright` |
| `ASTRA_BROWSER_STEALTH` | `1` | look like an ordinary Chrome |
| `ASTRA_BROWSER_STREAM_FPS` | `15` | live view frame-rate cap |
| `ASTRA_BROWSER_XVFB` | `1` | with HEADLESS=0 and no display, start a virtual one |
| `ASTRA_BROWSER_STREAM_WAIT` | `30` | seconds the stream waits for a chat's browser to open |
| `ASTRA_BROWSER_CDP_URL` | unset | attach to a running Chrome or a hosted browser instead of launching one |
| `ASTRA_BROWSER_PROFILES` / `ASTRA_BROWSER_PERSIST` | `astra_browser/profiles` / `1` | keep each user's sign-in |

Safety notes: only http(s); each navigation is checked before it is sent. Playwright
does not re-run that check on redirect hops, so after every action the page's final
URL is re-checked and the page is blanked *before* anything is read if it ended up
somewhere forbidden (the redirect request itself may already have been sent). Treat
page content as untrusted input to the model.

### The `computer` tool: use the browser like a screen

`computer(actions=[...])` is the main browser tool for doing a task end to end. The model sees a screenshot (exactly the
page's viewport, one image pixel per page pixel) with a **numbered box on every clickable element**, plus the same elements
as text, and acts on it: click a number or a pixel, type, press keys, scroll, drag, wait, open a page, zoom into a region.
Up to 8 related actions go in one call. Why it is reliable:

* **Aim is checked, not hoped for.** A click on a number goes to that element's current box (scrolled into view first)
  and is refused, with what is in the way, if something else would take it. A click on a pixel says what was actually
  under it ("link "Docs"", or "not on anything clickable"). The next screenshot draws a ring where the pointer pressed.
* **Silent failures are called out.** Typing with nothing focused fails with a reason; a click that changed nothing says
  "NOTHING CHANGED" (DOM mutations and pixels outside the pointer's own hover are compared); three useless steps in a row
  tell the model to change approach.
* **The batch stops when the page moves**, since the rest of the plan was made for the old page.
* **The screen is quiet before it is photographed** (DOM settled, network idle).
* **Pointer and keyboard behave like a person's** (`humanize.py`): curved, eased mouse paths that land exactly on the target,
  a beat before pressing, a human-length button hold, uneven typing, long text typed then pasted. `ASTRA_BROWSER_HUMANIZE=0`
  removes the pauses.
* **No vision, no problem**: with `ASTRA_VISION=0` (or a model that cannot see images) the picture is left out and the
  element list carries the task.
* Passwords come only from stored secrets (`type` with `secret`); a human check hands off to the person (`browser_handoff`).
* `ASTRA_BROWSER_PROXY=http://user:pass@host:port` routes the browser through a proxy: an address that looks like a home
  connection matters more to Instagram and Google than any flag.

### Files in the harness (`astra/attachments.py`)

Any tool can show the model a file: return `{"text": ..., "attachments": [ref], "inject_message": ...}`; the model gets the
text as the tool result and the file as the next message. People attach files too: `POST /files` (raw body, `?name=`), then
send `attachments: [{"id": ...}]` with the message. Images become `image_url` parts, PDFs `file` parts, text/CSV/JSON are
inlined. Bytes live in `ASTRA_MEDIA_DIR`, per user; sessions keep only small references (never base64, never a path, and a
client cannot name a file it did not upload). Screens a tool showed are dropped from context except the newest
`ASTRA_MAX_TOOL_IMAGES` (default 3); `GET /files/{id}` serves images and PDFs, and anything else as inert plain text.

### Real-time view and a virtual desktop

* **The view is continuous.** `GET ws://…/sessions/{id}/browser/stream` sends the browser's picture as it changes (binary JPEG,
  newest frame wins, `ASTRA_BROWSER_STREAM_FPS` cap, default 15): a playing video moves, a loading page fills in, and it keeps
  going between agent steps. Measured here on one CPU core with a real 30 fps video: about 12 fps, every frame different.
  The same socket carries the viewer's input (click, move, type, key, scroll), so taking over is not one HTTP request per click.
  There is no audio. The socket checks the `Origin` header against `ASTRA_CORS_ORIGINS` (set it in production), and
  `current_user` must be replaced with real auth before this is exposed beyond your machine.
* **Headed Chrome on a virtual screen** (`ASTRA_BROWSER_HEADLESS=0`): on Linux with no display the manager starts Xvfb for the
  browser and stops it with the browser. A headed browser has no headless tells and is the closest to a person's Chrome.
* **A desktop container** (`deploy/browser-vm/`): Xvfb + headed Google Chrome + a profile volume + the DevTools port, with a
  `login` mode (noVNC, no debugging port) to sign in once to Google/Instagram in an un-automated browser, then the `agent` mode
  that Astra attaches to (`ASTRA_BROWSER_CDP_URL=http://127.0.0.1:9222`). `entrypoint.sh` is tested natively; the Dockerfile and
  compose file were written without Docker available and are untested.

### Sign-in, captchas and "this browser may not be secure"

Sites (Google above all) detect automated browsers and refuse them. What the browser tools do about it, and what they cannot:

* **Looks like an ordinary Chrome** (`ASTRA_BROWSER_STEALTH`, on by default): new headless mode, no automation flag, a normal
  user agent instead of "HeadlessChrome", plugins and `window.chrome` present. Measured here: `navigator.webdriver` goes from
  `true` to `false`, and "Headless" disappears from the user agent and the client hints.
* **Patchright** (`ASTRA_BROWSER_ENGINE=auto|patchright|playwright`): a Chromium-only Playwright fork that also avoids the
  `Runtime.enable` tell. `auto` uses it when installed (`pip install patchright && patchright install chromium`) and falls back
  to Playwright. The whole browser test suite passes on both engines. Its extra stealth could not be measured offline.
* **Signed-in state is kept** per user (cookies and local storage, owner-only file under `ASTRA_BROWSER_PROFILES`), so a sign-in
  carries over to new chats and restarts. `DELETE /browser/profile` forgets it.
* **A human check hands off to the person.** Captchas, bot walls and Google's refusal are detected after every step; the tool result
  says so and the live view shows "Needs you" with a Take over button; the agent can also call `browser_handoff`. When the person
  finishes (Done, continue) the agent gets a hidden "[ui] I finished the step in the browser" message.
* **Automatic captcha solving is not free.** The open-source browser servers (for example Steel's Apache-2.0 server) ship without it;
  solving, residential proxies and managed stealth are paid cloud features of Steel, Browserbase, Browserless, Anchor, Hyperbrowser.
  Point `ASTRA_BROWSER_CDP_URL` at one of those (a `wss://` endpoint) and the same tools drive it.
* **Google sign-in specifically** rejects any browser under automation control. The dependable route is to sign in once in your own
  normal Chrome, then attach to it: start Chrome with a dedicated profile (`--user-data-dir=~/.astra-chrome`), sign in without any
  debugging flag, close it, restart it with `--remote-debugging-port=9222`, and set `ASTRA_BROWSER_CDP_URL=http://127.0.0.1:9222`.
  The agent then uses that already-signed-in profile and leaves the browser running when it is done.

## Cards, panels and forms (rich UI)

The agent can answer with more than text. Three tools put structured UI in front of the person; the
web app (hark-frontend, `src/features/ui`) draws it from the JSON spec, so a new kind of card is a new
spec, not new code.

| Tool | What it does |
|---|---|
| `ui_show(card)` | A card in the chat: information, approval, notification, recommendation, task, progress, statistics, form, or anything built from blocks (text, stats, bar/line chart, progress, list/tiles/tasks/transactions, table, key-value, calendar, media, form, tabs, section, notice, buttons). |
| `panel_save(panel)` / `panel_list` / `panel_delete` | A panel on the home column that the agent keeps current (an insights digest, a tracker). Saved per user under `ASTRA_UI_DIR` (default `astra_ui/`); listed by `GET /panels`. |
| `secret_names` | Names (never values) of secrets the person stored. |

* **Specs are validated in the tool call** (`astra/tools/ui_tools/spec.py`) and errors name the path
  (`card.blocks[2].items[0]: 'value' is required`) so the model can fix and retry. The browser also
  sanitizes whatever arrives: unknown parts dropped, https-only links and images, no HTML.
* **Buttons and forms talk back as the person.** An action's `message`, or a form's answers, become the
  person's next chat message. Tools never block: show the card, say what you need, wait.
* **Passwords never reach the model.** A form field of type `secret` is sent to `PUT /secrets/{name}`
  (held in server memory, never returned) and the agent only learns the name; it then calls
  `browser_type(ref, secret="name")` and the server types it. Without a secret, `browser_type` refuses
  password fields. Secrets are lost on restart; persisting them (encrypted) is needed before scheduled
  unattended runs can sign in.
* **Not built yet: scheduling.** Daily/custom-interval runs ("every morning, pull my Instagram saves and
  refresh the insights panel") need a scheduler that starts an agent run on a timer and re-uses stored
  sessions/secrets. The panel and form pieces above are what such a run would use.

## Using `delegate_task`

Via the SDK, just pass a resolver at construction:

```python
app = create_astra(..., delegate_resolver=my_agent_lookup_fn)
# my_agent_lookup_fn(name) -> object with .content/.is_agent/.is_enabled, or None
```

Or configure it manually for lower-level usage:

```python
from astra.tools.delegate_tools.delegate import DelegateContext, configure_delegate

configure_delegate(DelegateContext(
    resolve_agent=my_agent_lookup_fn,
    store=store,
    config=config,
    registry=registry,
))
```

## Using clarification pause/resume

```python
result = await run_turn(conversation, registry, config, "Cancel my order")
if result.status == "clarification_pending":
    # ... surface result.clarification_id + the question (from your
    # on_clarification_request callback) to the user, get their answer ...
    result = await resume_after_clarification(
        store, registry, config, conversation.session_id,
        result.clarification_id, answer="#123",
    )
```

## Not yet ported (by design — deferred per your instructions)

- **Workflow engine** (n8n-style step graph: tool/branch/loop/trigger
  steps, pause/resume). Reference: the original `workflow/engine.py`.
- **Trigger entry point** (webhook / scheduled / event-driven agent
  firing). Reference: the original `trigger.py`.
- **Manual-chat HTTP entry point** (SSE streaming, stop/feedback
  endpoints). Reference: the original `verify.py`. You said you'd wire
  this into FastAPI or similar yourself — `Callbacks` + `AgentResult` +
  `Conversation.request_stop()`/`is_stop_requested()` are the surface to
  build routes on top of.

When you're ready for those, the shapes they'll plug into are already
here: `Provenance` on `Session` for trigger bookkeeping, `Callbacks` for
transport-agnostic streaming, and the `ClarificationPending` pause
pattern for the workflow engine's step-pause equivalent.
