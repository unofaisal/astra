import { vi } from "vitest";
import type { Project, ProjectDetail, SessionRow, Usage } from "@/lib/types";

/** A canned backend: routes are "METHOD /path" → a value (or a function of the request). */
type Handler = unknown | ((req: { url: URL; body: unknown }) => unknown);

export const session = (o: Partial<SessionRow> = {}): SessionRow => ({
  session_id: "s1",
  title: "Trip planning",
  project_id: null,
  agent_name: null,
  created_at: 1_700_000_000,
  last_active: Math.floor(Date.now() / 1000) - 120,
  message_count: 4,
  turn_count: 2,
  ended_reason: null,
  awaiting_clarification: false,
  model: "m",
  input_tokens: 0,
  output_tokens: 0,
  estimated_cost: 0,
  preview: "Where should we go in March?",
  ...o,
});

export const project = (o: Partial<Project> = {}): Project => ({
  project_id: "p1",
  name: "Acme launch",
  description: "Everything for the launch",
  instructions: "Answer briefly.",
  created_at: 1_700_000_000,
  updated_at: 1_700_000_000,
  version: 1,
  session_count: 1,
  last_active: Math.floor(Date.now() / 1000) - 3600,
  ...o,
});

export const usage = (o: Partial<Usage> = {}): Usage => ({
  days: 30,
  from: "2026-10-17",
  to: "2026-11-15",
  totals: { input_tokens: 9000, output_tokens: 3400, estimated_cost: 0.42, messages: 12, chats: 3 },
  groups: { input_tokens: 0, output_tokens: 0, estimated_cost: 0, messages: 0 },
  daily: Array.from({ length: 30 }, (_, i) => ({
    date: `2026-10-${String(17 + (i % 14)).padStart(2, "0")}`,
    input_tokens: i === 29 ? 9000 : 0,
    output_tokens: i === 29 ? 3400 : 0,
    estimated_cost: 0,
    messages: 0,
  })),
  by_model: [{ model: "gpt-4o-mini", input_tokens: 9000, output_tokens: 3400, estimated_cost: 0.42, messages: 12 }],
  top_chats: [{ session_id: "s1", title: "Trip planning", input_tokens: 9000, output_tokens: 3400, estimated_cost: 0.42, messages: 12 }],
  ...o,
});

export function defaultRoutes(): Record<string, Handler> {
  const p = project();
  const detail: ProjectDetail = { ...p, sessions: [session({ project_id: p.project_id, title: "Launch checklist" })] };
  return {
    "GET /sessions": [session(), session({ session_id: "s2", title: "Budget review", awaiting_clarification: true })],
    "GET /projects": [p],
    "GET /projects/p1": detail,
    "GET /groups": [],
    "GET /agents": [],
    "GET /tools": [],
    "GET /mcp/servers": { available: true, allow_private_hosts: true, servers: [] },
    "GET /config": { provider: "openai", model: "gpt-4o-mini", api_key_set: true, api_key_suffix: "abcd", reasoning_effort: null, base_url_override: null },
    "GET /providers": { openai: ["gpt-4o-mini", "gpt-4o"], groq: [] },
    "POST /providers/models": { provider: "openai", models: ["gpt-4o-mini", "gpt-4o"], source: "live", error: null, fetched_at: 1 },
    "GET /usage": usage(),
    "GET /health": { status: "ok", version: "9.9.9" },
    "GET /search": ({ url }: { url: URL }) => ({
      query: url.searchParams.get("q"),
      sessions: [{ ...session({ title: "Budget review" }), snippet: { role: "user", text: "the budget for March is tight" } }],
      groups: [],
      projects: [p],
    }),
  };
}

/** Replace `fetch` with a router over `routes`. Returns the calls made, for assertions. */
export function mockApi(overrides: Record<string, Handler> = {}) {
  const routes = { ...defaultRoutes(), ...overrides };
  const calls: { method: string; path: string; body: unknown }[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, "http://api.test");
    const method = (init?.method ?? "GET").toUpperCase();
    let body: unknown = undefined;
    if (init?.body) {
      // JSON for almost everything; an uploaded file is not JSON, so record that it was a file.
      try {
        body = JSON.parse(String(init.body));
      } catch {
        body = init.body instanceof Blob ? { file: (init.body as File).name ?? "blob", type: init.body.type } : String(init.body);
      }
    }
    calls.push({ method, path: url.pathname + url.search, body });
    const handler = routes[`${method} ${url.pathname}`];
    if (handler === undefined) {
      return new Response(JSON.stringify({ detail: "Not Found" }), { status: 404, headers: { "content-type": "application/json" } });
    }
    const value = typeof handler === "function" ? (handler as (r: unknown) => unknown)({ url, body }) : handler;
    if (value instanceof Response) return value; // a handler can answer with a real Response (errors, odd statuses)
    return new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });
  });
  vi.stubGlobal("fetch", fn);
  return { calls, fn };
}


/** A chat transcript as GET /sessions/:id returns it. */
export const sessionDetail = (o: Record<string, unknown> = {}) => ({
  session_id: "s1",
  title: "Trip planning",
  project_id: null,
  version: 3,
  last_active: Math.floor(Date.now() / 1000),
  messages: [
    { message_id: "m1", role: "user", content: "Where should we go in March?", timestamp: 1_700_000_000, attachments: [] },
    { message_id: "m2", role: "assistant", content: "Lisbon is lovely in March.", timestamp: 1_700_000_001, model: "m", input_tokens: 10, output_tokens: 6 },
  ],
  tool_calls: [],
  ...o,
});

/** A streaming chat answer in the backend's real wire format (event:/data: frames). */
export function sse(frames: [event: string, data: unknown][]): Response {
  const body = frames.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join("");
  return new Response(
    new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode(body));
        c.close();
      },
    }),
    { status: 200, headers: { "content-type": "text/event-stream" } },
  );
}

/** The frames a normal reply produces: a session id, the text, then the result. */
export const reply = (text: string, sessionId = "sess_new") =>
  sse([
    ["session", { session_id: sessionId }],
    ["token", { delta: text }],
    ["result", { status: "done", final_text: text, session_id: sessionId, clarification_id: null, error: null, turns_used: 1 }],
  ]);
