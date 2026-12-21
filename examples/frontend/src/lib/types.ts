export type ToolStatus =
  | "running"
  | "success"
  | "error"
  | "pending"
  | "awaiting_clarification"
  | "cancelled";

export type Attachment = {
  file_name?: string;
  file_url?: string;
  /** Set for files uploaded through /files (and screenshots tools made): shown from there. */
  id?: string;
  mime_type?: string;
};

export type ToolCall = {
  callId: string;
  toolName: string;
  args: unknown;
  status: ToolStatus;
  result?: unknown;
  error?: string;
  elapsedMs?: number;
  clarificationId?: string;
};

export type ActivityItem =
  | { type: "thought"; id: string; content: string }
  | { type: "tool"; id: string; call: ToolCall };

// The chronological, interleaved timeline within one assistant response:
// an "activity" segment accumulates thought/tool items back-to-back (a
// thought, then the tool call it led to, then maybe another thought,
// another tool, ...) for as long as the model keeps working without
// producing user-facing text. The moment real response text appears,
// the activity segment closes and a "text" segment starts, standing on
// its own outside any dropdown. If the model goes back to
// thinking/tool-calling after that, a NEW activity segment opens below
// the text — never continuing the old (closed) one. See
// lib/chat/segments.ts for the shared logic that builds/maintains this
// both for live streaming and for turns reloaded from history.
export type Segment =
  | { type: "activity"; id: string; items: ActivityItem[] }
  | { type: "text"; id: string; content: string };

export type Turn = {
  id: string;
  role: "user" | "assistant";
  content: string;
  attachments?: Attachment[];
  reasoning?: string;
  toolCalls: ToolCall[];
  segments?: Segment[]; // assistant turns only — see Segment's docstring
  streaming?: boolean;
  isError?: boolean;
  model?: string;
  cost?: number;
  inputTokens?: number;
  outputTokens?: number;
  timestamp?: number;
};

export type Clarification = {
  clarificationId: string;
  question: string;
  options: string[];
  allowFreeText: boolean;
};

export type SessionSummary = {
  session_id: string;
  title: string;
  last_active: number;
  turn_count?: number;
  message_count?: number;
  total_input_tokens?: number;
  total_output_tokens?: number;
  estimated_cost?: number;
  ended_reason?: string | null;
  messages?: unknown[];
  tool_calls?: unknown[];
};

export type AgentConfig = {
  provider: string;
  model: string;
  reasoning_effort?: string | null;
  base_url_override?: string | null;
  api_key_set?: boolean;
  api_key_suffix?: string | null;
};

export type ChatState = {
  activeSessionId: string | null;
  /** The project the chat on screen is filed under. */
  activeProjectId: string | null;
  activeTitle: string | null;
  /** For a chat that doesn't exist yet: the project its first message will file it under. */
  draftProjectId: string | null;
  turns: Turn[];
  isStreaming: boolean;
  pendingClarification: Clarification | null;
  error: string | null;
  loadingSession: boolean;
};

// ── Agent directory + group chat (backend: /agents, /groups) ─────────

export type AgentSpec = {
  name: string;
  content: string; // system prompt
  description: string;
  model: string | null;
  reasoning_effort: string | null;
  tools: string[] | null; // allow-list; null = every tool
  disallowed_tools: string[];
  max_tool_turns: number;
  timeout_seconds: number | null;
  is_agent: boolean;
  is_enabled: boolean;
  created_at: number;
  updated_at: number;
  version: number;
};

/** What the agent editor sends — the name is the identity (immutable). */
export type AgentFields = Pick<
  AgentSpec,
  | "content"
  | "description"
  | "model"
  | "reasoning_effort"
  | "tools"
  | "disallowed_tools"
  | "max_tool_turns"
  | "timeout_seconds"
  | "is_enabled"
>;

export type GroupToolCall = {
  tool_name: string;
  arguments: string;
  summary: string;
  ok: boolean;
};

export type GroupMessage = {
  message_id: string;
  author: string; // an agent name, or "__user__"
  content: string | null;
  tool_calls: GroupToolCall[];
  round: number;
  timestamp: number;
  input_tokens: number;
  output_tokens: number;
  estimated_cost: number;
  mentions: string[];
};

export type GroupSummary = {
  group_id: string;
  title: string | null;
  participants: string[]; // ordered; the first is the default responder
  round: number;
  ended_reason: string | null;
  created_at: number;
  last_active: number;
  message_count: number;
};

export type GroupDetail = GroupSummary & { messages: GroupMessage[] };

export type ModelListSource = "live" | "cached" | "stale" | "fallback";

export type ModelList = {
  provider: string;
  models: string[];
  /** live/cached: from the provider; stale: provider down, older result;
   * fallback: nothing live available, built-in short list. */
  source: ModelListSource;
  error: string | null;
  fetched_at: number | null;
};

// ── MCP servers (backend: /mcp/servers) ──────────────────────────────

export type McpTool = {
  name: string; // as agents see it: "<server>__<tool>"
  remote_name: string;
  description: string;
  enabled: boolean; // false = hidden from the model
};

export type McpServer = {
  name: string;
  url: string;
  source: "ui" | "config"; // "config" servers are read-only here
  enabled: boolean;
  /** signing_in = waiting for the person to finish logging in on the server's own page. */
  status: "connected" | "error" | "disabled" | "signing_in";
  error: string | null;
  auth: "none" | "headers" | "oauth";
  /** A saved login stopped working; "Sign in again" is the fix. */
  needs_sign_in: boolean;
  authorization_url: string | null; // set while status is signing_in
  headers: string[]; // header NAMES only; the backend never returns values
  tools: McpTool[];
  /** Tools blocked because their description/schema changed after first connect. */
  quarantined: { name: string; reason: string }[];
};

export type McpOverview = {
  available: boolean; // the backend has the optional `mcp` package
  allow_private_hosts: boolean;
  servers: McpServer[];
};

export type McpTestResult = {
  ok: boolean;
  error: string | null;
  /** "sign_in": the server wants a login (not a failure when signing in is the chosen method). */
  kind?: string;
  tools: { name: string; description: string }[];
  /** Sign-in setup check, step by step (present when the server asks for a login). */
  steps?: { name: string; ok: boolean; detail: string }[];
};

// ── Session list rows, projects, search ──────────────────────────────

/** One row of a chat list: everything a list needs, none of the transcript. */
export type SessionRow = {
  session_id: string;
  title: string | null;
  project_id: string | null;
  agent_name: string | null;
  created_at: number;
  last_active: number;
  message_count: number;
  turn_count: number;
  ended_reason: string | null;
  /** The run is paused on a question for the person. */
  awaiting_clarification: boolean;
  model: string | null;
  input_tokens: number;
  output_tokens: number;
  estimated_cost: number;
  preview: string;
};

export type Project = {
  project_id: string;
  name: string;
  description: string;
  instructions: string;
  created_at: number;
  updated_at: number;
  version: number;
  session_count: number;
  last_active: number;
};

export type ProjectDetail = Project & { sessions: SessionRow[] };

export type Snippet = { role: string; text: string; message_id?: string } | null;

export type SearchResults = {
  query: string;
  sessions: (SessionRow & { snippet: Snippet })[];
  groups: (GroupSummary & { snippet: Snippet })[];
  projects: Project[];
};

// ── Usage over time (backend: GET /usage) ─────────────────────────────

export type UsageBucket = {
  input_tokens: number;
  output_tokens: number;
  estimated_cost: number;
  messages: number;
};

export type Usage = {
  days: number;
  from: string; // YYYY-MM-DD, the person's local days
  to: string;
  totals: UsageBucket & { chats: number };
  groups: UsageBucket;
  daily: (UsageBucket & { date: string })[]; // zero-filled, oldest first
  by_model: (UsageBucket & { model: string })[];
  top_chats: (UsageBucket & { session_id: string; title: string | null })[];
};

export type Health = { status: string; version?: string };
