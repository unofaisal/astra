# Computer-use tool and file support

`computer` tool (numbered screenshots, verified clicks, change detection, human-like input), `astra/attachments.py` (file store,
attachments builder, screenshot pruning), `POST/GET /files`, Conversation unwraps `{text, attachments}` tool results.

---

# Realtime browser view, virtual display, desktop container

WebSocket live view + input (`/sessions/{id}/browser/stream`), Xvfb for headed Chrome, `deploy/browser-vm/` (entrypoint tested natively;
Dockerfile/compose untested). Tests: `test_browser_stream.py`, `test_browser_vm_entrypoint.py`, WebSocket cases in `test_api_browser.py`.

---

# Browser: stealth, sessions, hand-off; UI: site icons, silent answers

Stealth launch + optional Patchright engine, per-user signed-in state, `ASTRA_BROWSER_CDP_URL` attach, human-check detection and
`browser_handoff`, `DELETE /browser/profile`; `icons`/`site:` icons and `silent` actions in the card spec.

---

# Rich UI: cards, panels, forms, secrets

New `astra/tools/ui_tools/` (`ui_show`, `panel_save/list/delete`, `secret_names`), `astra/ui_store.py`
(per-user panel files, in-memory secrets), routes `/panels`, `/secrets`, and `browser_type(secret=...)`.
Tests: `test_ui_tools.py`, plus additions to `test_browser_tools.py` / `test_api_browser.py`.

---

# Browser tool (live view)

New `astra/tools/browser_tools/` (Playwright, optional extra `browser`), API events/routes
(`tool_output` SSE event, `/browser/*`, `/sessions/{id}/browser/*`), tests
`test_browser_tools.py` and `test_api_browser.py`. See README → "Browser tool".

---

# Changes in this pass

This document summarizes what was added/changed on top of the original
astra codebase, why, and what stayed the same. All 70 original tests pass
unmodified; 84 new tests were added (154 total).

## Why

Three questions drove this work, in order:
1. How should tool registration work so CLI tools, Python tools, and
   tools in other languages don't each need their own subprocess code?
2. What in the current code limits performance or capability at scale
   (many concurrent users)?
3. Is `delegate_task` the right way to do multi-agent orchestration?

## 1. Tool layer (astra/tools/)

**New files:** `core.py` (was `types.py` — renamed to dodge a stdlib
`types` circular import), `validation.py`, `process.py`, `sandbox.py`,
`handlers.py`, `runtime.py`, `manifest.py`, `mcp_source.py`,
`exec_tools/`, `discovery_tools/`.

**Changed:** `decorator.py`, `executor.py`, `loader.py` — all backward
compatible. Every old entry point (`@tool(schema_name=...)`,
`registry.load_schemas`, `registry.register_tool`, `registry.executors`,
`executor._dispatch`, `configure_delegate`, `configure_skills_dir`) still
works exactly as before.

**What's new:**
- A `Tool` object separates *what* a tool is from *how* it runs (a
  `Handler`): `FunctionHandler` (Python), `ProcessHandler` (any CLI/any
  language via one shared `run_process`), `McpHandler` (any MCP server).
  This directly answers question 1 — a CLI tool is now a `tool.json`
  manifest with zero Python code, not a hand-written subprocess wrapper.
- `run_process` is the ONE place subprocess code lives: no shell ever,
  minimal environment by default, byte-capped streaming output, timeout
  with SIGTERM→grace→SIGKILL on the whole process *group* (kills
  grandchildren too — verified: a background `sleep` spawned by a test
  process is killed, not orphaned as a zombie), and cancellation-safe.
- `ToolExecutor` gained: JSON-Schema argument validation (with a
  dependency-free fallback), timeouts, output truncation (with an
  artifact spill), an allow/deny policy hook, a public `execute()` →
  `ToolResult`, and — this fixes a real bug — retries that are **opt-in**
  (`idempotent=True`) instead of retrying every failing tool 3x
  regardless of side effects.
- `ToolRuntime` is the shared, process-wide execution environment:
  concurrency caps (global/per-tenant/per-tool) with a bounded wait queue
  (overload → a typed `busy` result, not an unbounded pile-up), a
  separate cap on concurrent child *processes*, per-tool circuit
  breakers, the sandbox runner, and shutdown (kills tracked processes).
- `McpSource` registers any MCP server's tools with zero glue code,
  built on the official SDK. Includes schema-pinning / quarantine
  (a tool whose description changes after first connect is removed, not
  silently updated — protects against a compromised/updated server
  changing what it tells the model to do), per-server env allowlisting,
  and reconnect-on-drop.
- `exec_tools/exec.py`: an opt-in generic command runner (the
  Claude-Code/Codex-CLI pattern — a shell tool + skills) for cases where
  wrapping every CLI individually isn't worth it. Disabled by default;
  needs an explicit allow-list.
- `discovery_tools/search.py` + `deferred=True`: tools can be hidden from
  the model's context until searched for, for accounts with many tools.

## 2. Scale / safety fixes

Each of these was *measured* before being changed (see the session
history / your saved research) — not guessed.

| Problem (measured) | Fix |
|---|---|
| `SQLiteStore.save()` blocked the event loop; 64 sessions/s at 500 concurrent, p99 loop-lag 1.3s | WAL mode + `synchronous=NORMAL` by default → 4x throughput. Still synchronous by design (an async store would break the Frappe/Django adapters, which rely on Frappe's per-thread context / `async_to_sync`) |
| Two concurrent runs on one session corrupted the history (lost update) | `SessionGuard`: in-process lock (Redis-backed lease across processes, if you configure a `SignalStore` with `set_if_absent`). A second run gets `SessionBusyError` fast, not silent corruption |
| No ownership check — loading someone else's `session_id` worked | `Conversation(..., enforce_owner=True)` / `Astra(..., enforce_ownership=True)`. Off by default (backward compatible) |
| A new LLM HTTP client was built on every `build_agent()` call (~20ms blocking + a new connection pool each time) | `ProviderPool`: clients cached per (endpoint, key-hash, loop) |
| SDK's own retries (2) stacked under astra's (3) → up to 9 tries; no `Retry-After` handling; no way to cap concurrent LLM calls | `sdk_max_retries=0` by default, astra owns the single retry loop, honors `Retry-After`, optional per-endpoint concurrency cap + circuit breaker |
| `max_context_chars` was defined but never used; full history replayed every turn | `ContextManager`: replay-time trimming (oldest tool results cleared first) + optional rolling summarization |
| Stop was only checked between loop/tool boundaries — a slow LLM stream or long tool kept running/spending after Stop | `Agent._cancellable()`: an in-flight call is cancelled within `stop_poll_interval` (default 0.5s); cancellation propagates into process tools (kills the process group) |
| Tool/directory iteration order wasn't sorted — schema order (and therefore the provider prompt prefix / cache hit rate) could differ across hosts/restarts | `loader.py` and `registry.get_tool_schemas()` both sort deterministically |
| No isolation for subprocess tools | `sandbox.py`: bubblewrap-based `LocalRunner` when available (verified working on this host), `RemoteRunner` as an interface for a microVM pool, `require_sandbox` to fail closed |

**Not changed:** the `Store` protocol stays synchronous (by design, see
above); Postgres/Redis were **not** made hard requirements — they're
optional (`RedisSignalStore` in `signals_redis.py`; Postgres is still
just an example adapter, `examples/postgres_store.py`, unchanged).

## 3. Multi-agent / delegate_task

Kept `delegate_task` as the core primitive (it's the same "agent as a
tool" pattern used by Claude Code, Cursor, and Anthropic's own
orchestrator-worker research system) and fixed what made it incomplete:

- **Per-agent scoping**: a `SubAgentSpec` can now declare `tools`
  (allow-list) / `disallowed_tools` (deny-list), `model`,
  `reasoning_effort`, `max_turns`, `timeout_seconds` — least privilege
  and cheap models for cheap sub-tasks, both verified with tests.
- **Bounded fan-out**: per-parent and global concurrency caps
  (`max_parallel_per_parent`, `max_parallel_global`) — beyond the cap,
  `delegate_task` returns a `busy` result instead of piling up unbounded
  concurrent LLM loops. Verified with a test that fires 2 parallel
  delegate calls against a cap of 1.
- **Stop propagates to children**: a `ToolRuntime.run_ended` hook
  cancels un-awaited background sub-agents when the parent run ends.
- **Usage roll-up**: child token/cost usage is added to the parent
  session's `delegated_input_tokens` / `delegated_output_tokens` /
  `delegated_cost`.
- **Background mode**: `spawn_agent` / `await_agents` / `cancel_agent` —
  start a sub-agent, keep working, collect the result later. This is the
  documented gap in Anthropic's own system ("the lead agent cannot steer
  subagents mid-process... can block on a single subagent").

`delegate_task` (blocking) is unchanged in its basic contract — several
calls in one model step still run in parallel via the existing
`asyncio.gather` in `_execute_tool_calls_parallel`.

## Everything else: `astra.client.Astra`

`Astra` (`create_astra()`) is the thing that ties all of the above
together for an application: one shared `ToolRuntime`, one
`ProviderPool`, a `SessionGuard`, a `ContextManager`, optional `Quota`,
optional MCP servers, graceful `aclose()` (drains in-flight runs, kills
child processes, closes HTTP clients). `examples/api/main.py` was updated
to use all of it (session ownership per-request, 409 on a busy session,
`/metrics`, Redis signal store via `ASTRA_REDIS_URL`, lifespan-managed
startup/shutdown).

## 4. Group chat (astra.group) — multiple named agents in one shared thread

Researched AutoGen `GroupChat`, Semantic Kernel `AgentGroupChat`, OpenAI
Agents SDK handoffs, and Grok Bot's group-chat UX before building this.
Key finding that shaped the design: chat-completion APIs require exactly
one continuous "assistant" identity per request — there's no third-party
role — so every framework that does this re-projects the shared history
per speaker right before it talks (that speaker's own past turns become
`assistant`, everyone else's become `user`). That re-projection is a
different function from `Conversation.get_messages()`'s single-perspective
replay, and bending the existing one to do both was judged not worth the
risk to a file (`conversation.py`) that clarification/recovery/regenerate/
summarization all depend on staying simple. So this is a **new, separate
module** (`astra/group/`) with its own small data model
(`GroupSession`/`GroupMessage`, not `Session`/`MessageRow`), not a patch to
`Conversation`. Nothing about the existing single-agent path changed.

**What's reused, unchanged:** `ToolExecutor`/`ToolRuntime` (same
concurrency caps, sandboxing, circuit breakers, telemetry every tool call
already gets), `ProviderPool`/`OpenAIProvider.generate`, `SessionGuard`
(one group turn at a time — the same exclusivity primitive that fixed the
single-agent lost-update bug), `ContextManager` (bounds each per-speaker
projection — a real AutoGen GitHub issue reports the equivalent prompt
"will continuously grow in token count as the conversation continues"
because nothing trimmed it), and `Quota`.

**Design decisions made deliberately more conservative than the research
baseline**, based on a documented AutoGen incident (agents replying to
each other unsupervised for 9+ days, 60,000+ tokens) and a survey of
production multi-agent failure modes (broadcast storms, escalation
spirals, ping-pong):
- **Default speaker selection is deterministic `@mention` routing**, not
  an LLM-selected "auto" mode — AutoGen's own docs recommend this over
  their own default "when simple rules are sufficient and more reliable."
  An LLM `ModeratorSelector` is available, opt-in.
- **Default mode is single-pass**: the selector runs once per user
  message; a participant's reply does not itself trigger another
  selection round. Multi-round autonomous discussion
  (`allow_agent_triggered_rounds=True`) is opt-in and still bounded.
- **`MaxRoundsTermination` is always applied**, composed with whatever
  termination condition you pass — cannot be disabled, only raised.
- **A same-speaker-cannot-immediately-retrigger-itself guard is always
  on** for agent-triggered continuation (never blocks a participant from
  answering two separate user messages).
- Found and fixed during testing: an early version of the round loop
  could spin forever if every candidate for a round was blocked by the
  no-repeat guard (nothing advanced, nothing detected it) — now any round
  where nobody actually spoke stops the turn instead of re-selecting
  indefinitely. Covered by `test_broadcast_storm_shape_is_capped_not_exponential`
  and `test_no_immediate_repeat_guard_blocks_self_retrigger`.
- Tool activity is replayed as a flattened text summary, not structured
  `tool_calls`/`tool`-role blocks, for every speaker's turn including
  their own — matches AutoGen's `GroupChat.append()`, which does the same
  for the same reason (a provider's tool-call/tool-result role pairing
  requirement doesn't survive another speaker's turn being interleaved in
  between across rounds).

**Files:** `astra/group/models.py` (`GroupSession`/`GroupMessage`/
`GroupToolCall`), `store.py` (`GroupMemoryStore`, `GroupSQLiteStore` — WAL
+ optimistic concurrency, same discipline as `SQLiteStore`),
`projection.py` (the per-speaker re-projection), `selection.py`
(`MentionSelector` default, `RoundRobinSelector`, `StaticSelector`,
`FunctionSelector`, `ModeratorSelector`), `termination.py`
(`MaxRoundsTermination`, `KeywordTermination`, `FunctionTermination`,
composable), `chat.py` (`GroupChat`, `GroupParticipant` — the
orchestrator). `Astra.make_group()`/`load_group()` on the existing client
are additive-only convenience methods that share the app's `ToolRuntime`/
`ProviderPool`/`quota` — `.chat()`/`.resume()`/`.recover()`/`.regenerate()`
are untouched.

29 new tests in `tests/test_group_chat.py` (183 total, all passing).


## Agent directory + group chat over REST

**New:** `astra/group/directory.py` (`AgentSpec`, `AgentStore`,
`AgentMemoryStore`, `AgentSQLiteStore`, `participant_from_spec`);
`Astra.agent_store` / `Astra.build_participants()`;
`AstraSettings.agent_store`; `/agents`, `/tools`, `/groups` endpoints in
`examples/api/main.py`; `tests/test_agent_directory.py`,
`tests/test_api_groups.py`.

- One store for named agents feeds both group chat and `delegate_task`
  (`AgentSpec` satisfies both specs). It follows the existing store
  pattern: Protocol + in-memory default + SQLite (WAL, optimistic
  `version`, `user` column for later multi-user).
- The REST layer shares `astra_app.guard` for group sends (a per-request
  `GroupChat` would otherwise get its own private lock and two requests
  could run the same group concurrently), raises the group round cap from
  the library's 20 to `ASTRA_GROUP_MAX_ROUNDS` (default 500) because a
  standing chat would otherwise end itself after 20 replies, and persists
  groups (the example previously kept them in memory only).
- `request_clarification` is denied to group participants by default: a
  group turn has no single session to pause.
- A spec can choose a different *model* but not a different *provider*:
  providers come from the app's `AgentConfig`, same as everywhere else.


## Live model discovery, group rename safety

- `astra/providers/catalog.py` (`ModelCatalog`): fetches a provider's real
  model list, caches it, and degrades to a stale or curated list instead of
  failing; `POST /providers/models`; `GET /providers` now returns every
  registry provider (curated models where we have them, `[]` otherwise).
  `tests/test_model_catalog.py` plus endpoint tests.
- `PATCH`/`DELETE /groups/{id}` now take the same lock a send holds and
  return 409 while a reply is running. Before, a rename or member change
  mid-reply made that reply's save fail on the version check and lose it.
  Titles are trimmed and capped at 80 characters.


## MCP servers managed at runtime

**New:** `astra/tools/mcp_store.py` (`McpServerRecord`, `McpMemoryStore`,
`McpSQLiteStore`), `astra/tools/mcp_manager.py` (`McpManager`),
`AstraSettings.mcp_store` / `mcp_allow_private_hosts`, `Astra.mcp_manager`,
`/mcp/*` endpoints; `tests/test_mcp_manager.py`, `tests/test_api_mcp.py`
(against a real HTTP MCP server, `tests/fixtures/mcp_http.py`).

- `McpSource` gained `add_server`, `remove_server`, `reconnect`, `set_deny`,
  `trust`, `server_state`, plus `probe_server` and `explain_connect_error`.
  Existing behaviour and the stdio tests are unchanged.
- Order guarantees: a server is saved only after it connected and deleted
  only after it disconnected; a failed edit restores the previous working
  connection.
- The MCP SDK collapses HTTP errors into a generic error that has lost the
  status code, so after a failed connect one diagnostic request tells "wrong
  token" from "wrong path" from "not MCP" (the happy path pays nothing).
- `Astra.start()` now also starts when only `mcp_store` is set (no static
  servers), and connects the stored servers.


## OAuth sign-in for remote MCP servers

**New:** `astra/tools/mcp_oauth.py` (`SignInCoordinator`, `SignInFlow`,
`RecordTokenStorage`); `McpServerConfig.auth`; `McpServerRecord.oauth` /
`oauth_data`; `McpManager.add(..., oauth=True)`, `authorize`,
`complete_sign_in`; `GET /mcp/oauth/callback`,
`POST /mcp/servers/{name}/authorize`; `tests/test_mcp_oauth.py` and OAuth
cases in `tests/test_api_mcp.py`, run against a real OAuth-protected MCP server
(`tests/fixtures/mcp_http.py`: dynamic registration, PKCE, refresh tokens).

- Why: servers like Frappe answer HTTP 401 to a pasted token because they
  expect the browser sign-in flow; static headers can never work for them.
- Interactive login happens only when a person asked for it. Reconnects at
  startup use a non-interactive provider that raises immediately if a login
  would be needed, so a stale login shows "sign in again" instead of hanging
  the app. A finished sign-in can never open a new login later.
- A server that wants OAuth but was added with "no auth" now says so ("choose
  Sign in") instead of a bare 401.
- Editing a signed-in server's address is refused (it would need a new
  login): remove and add it again.


## Sign-in diagnosis

- `inspect_oauth()` walks a server's OAuth setup the way the MCP SDK does
  (does the server ask for a login, can THIS machine fetch the login server's
  settings and reach its token/registration endpoints, is PKCE offered) and
  reports each step. "Test connection" shows it as a checklist, and a failed
  Add now says which step broke and on which host instead of "couldn't reach".
- Network errors name the host and cause (host and port only, never paths or
  query strings).
- Tests: `tests/test_mcp_diagnosis.py`, using a stand-in login host whose
  setup can be broken one step at a time (`FakeOAuthHost`).


## Projects, search and usage for the Hark interface

- **Projects** (`astra/projects.py`, `/projects`, `PATCH`/`POST /sessions`,
  `/search`): folders for chats with shared instructions injected into the
  system prompt; chats can be created in, moved between, and listed by
  project; rename/move/delete take the chat's lock (409 while replying).
  `tests/test_projects.py`, `tests/test_api_projects.py`.
- **Usage over time** (`astra/usage.py`, `Astra.usage_summary`, `GET /usage`):
  tokens and estimated cost per local day / model / chat, group chats included
  and reported separately. `tests/test_usage.py` covers windowing, zero-filled
  days, timezone day boundaries and clamping.
- `GET /health` now reports the backend `version`.

# Browser, coding, voice and settings

- **Live browser view:** frames are never dropped, mouse and keyboard go straight to the page, and a noVNC desktop can be shown while you are in control.
- **Coding tools:** `read_file`, `write_file`, `edit_file`, `list_files`, `search_code`, `todo_write`, background jobs, and bundled skills. Commands run in a workspace folder.
- **Voice calls:** a LiveKit agent (`voice_agent/`) using OpenRouter, started and monitored by the API. Hearing can use a transcription model, a multimodal model, or Whisper on the local machine.
- **Settings:** `GET/PUT /settings` describe every setting as sections and fields, and the frontend draws the page from them. Secrets are stored in `astra_settings.json` (git-ignored) and never returned.
- **Context:** token budget with summarisation, and one retry after a request is rejected as too long.
- **Fix:** `openai` 3.x rejected the timeout type Astra passed, so model clients could not be created.
- **Security:** only pages on localhost may call the API unless `ASTRA_CORS_ORIGINS` is set. With defaults the agent can run any command as your user. Use isolation or a VM for untrusted use.
