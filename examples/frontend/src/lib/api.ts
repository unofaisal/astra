export const BASE_URL = (import.meta.env.VITE_ASTRA_API_URL as string | undefined) || "http://localhost:8000";

async function jsonFetch(path: string, options: RequestInit = {}) {
  const res = await fetch(`${BASE_URL}${path}`, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
  });
  if (!res.ok) {
    let detail = res.statusText;
    try {
      const body = await res.json();
      const d = (body as { detail?: unknown }).detail;
      // FastAPI validation errors (422) carry a list/object, not a string.
      detail = typeof d === "string" ? d : JSON.stringify(d ?? body);
    } catch {
      /* ignore */
    }
    throw new Error(`${res.status} ${detail}`);
  }
  if (res.status === 204) return null;
  return res.json();
}

export type BrowserInputBody =
  | { kind: "click"; x: number; y: number }
  | { kind: "type"; text: string }
  | { kind: "key"; key: string }
  | { kind: "scroll"; dy: number }
  | { kind: "refresh" };

/** The last frame the backend saved for one browser tool call (404 if none). */
export const browserFrameUrl = (sessionId: string, callId: string) =>
  `${BASE_URL}/sessions/${encodeURIComponent(sessionId)}/browser/${encodeURIComponent(callId)}/frame`;

export type UploadedFile = { id: string; file_name: string; mime_type: string; size: number };

/** Upload a file to attach to a message (images, PDF, text). The raw bytes go as the body; the reply is a small reference. */
export async function uploadFile(file: File): Promise<UploadedFile> {
  const res = await fetch(`${BASE_URL}/files?name=${encodeURIComponent(file.name)}`, {
    method: "POST",
    headers: { "Content-Type": file.type || "application/octet-stream" },
    body: file,
  });
  if (!res.ok) {
    let detail = `${res.status}`;
    try {
      detail = ((await res.json()) as { detail?: string }).detail ?? detail;
    } catch {
      /* not JSON */
    }
    throw new Error(detail);
  }
  return (await res.json()) as UploadedFile;
}

export const fileUrl = (id: string) => `${BASE_URL}/files/${encodeURIComponent(id)}`;

export const api = {
  chat: (payload: unknown) => jsonFetch("/chat", { method: "POST", body: JSON.stringify(payload) }),
  resume: (payload: unknown) =>
    jsonFetch("/chat/resume", { method: "POST", body: JSON.stringify(payload) }),
  regenerate: (sessionId: string, payload: unknown = {}) =>
    jsonFetch(`/sessions/${sessionId}/regenerate`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  stop: (sessionId: string) => jsonFetch(`/sessions/${sessionId}/stop`, { method: "POST" }),
  getSession: (sessionId: string) => jsonFetch(`/sessions/${sessionId}`),
  deleteSession: (sessionId: string) => jsonFetch(`/sessions/${sessionId}`, { method: "DELETE" }),
  listSessions: (params: Record<string, string | number> = {}) => {
    const qs = new URLSearchParams(
      Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])),
    ).toString();
    return jsonFetch(`/sessions${qs ? `?${qs}` : ""}`);
  },
  // Light list rows (no transcripts): title, preview, counts, token/cost totals.
  listSessionRows: (params: { limit?: number; offset?: number; project_id?: string } = {}) => {
    const qs = new URLSearchParams({ view: "summary" });
    if (params.limit) qs.set("limit", String(params.limit));
    if (params.offset) qs.set("offset", String(params.offset));
    if (params.project_id) qs.set("project_id", params.project_id);
    return jsonFetch(`/sessions?${qs}`);
  },
  /** Rename a chat and/or move it into (or, with null, out of) a project. */
  patchSession: (sessionId: string, patch: { title?: string | null; project_id?: string | null }) =>
    jsonFetch(`/sessions/${sessionId}`, { method: "PATCH", body: JSON.stringify(patch) }),

  // Projects
  listProjects: () => jsonFetch("/projects"),
  getProject: (projectId: string) => jsonFetch(`/projects/${projectId}`),
  createProject: (payload: { name: string; description?: string; instructions?: string }) =>
    jsonFetch("/projects", { method: "POST", body: JSON.stringify(payload) }),
  updateProject: (
    projectId: string,
    patch: { name?: string; description?: string; instructions?: string },
  ) => jsonFetch(`/projects/${projectId}`, { method: "PATCH", body: JSON.stringify(patch) }),
  deleteProject: (projectId: string, sessions: "keep" | "delete" = "keep") =>
    jsonFetch(`/projects/${projectId}?sessions=${sessions}`, { method: "DELETE" }),

  search: (q: string, limit = 20) =>
    jsonFetch(`/search?q=${encodeURIComponent(q)}&limit=${limit}`),

  getProviders: () => jsonFetch("/providers"),
  getConfig: () => jsonFetch("/config"),
  updateConfig: (payload: unknown) =>
    jsonFetch("/config", { method: "POST", body: JSON.stringify(payload) }),
  health: () => jsonFetch("/health"),
  /** `tzOffset` = the caller's UTC offset in minutes, so days are local days. */
  getUsage: (days = 30, tzOffset = -new Date().getTimezoneOffset()) =>
    jsonFetch(`/usage?days=${days}&tz_offset=${tzOffset}`),

  /** The models a provider serves right now (POST so a key never sits in a URL). */
  listModels: (payload: {
    provider: string;
    api_key?: string;
    base_url_override?: string;
    refresh?: boolean;
  }) => jsonFetch("/providers/models", { method: "POST", body: JSON.stringify(payload) }),

  // MCP servers
  listMcp: () => jsonFetch("/mcp/servers"),
  testMcp: (payload: { url: string; headers: Record<string, string | null>; name?: string }) =>
    jsonFetch("/mcp/test", { method: "POST", body: JSON.stringify(payload) }),
  addMcp: (payload: {
    name: string;
    url: string;
    headers: Record<string, string | null>;
    auth: "none" | "headers" | "oauth";
  }) =>
    jsonFetch("/mcp/servers", { method: "POST", body: JSON.stringify(payload) }),
  updateMcp: (name: string, payload: { url: string; headers: Record<string, string | null> }) =>
    jsonFetch(`/mcp/servers/${encodeURIComponent(name)}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  patchMcp: (name: string, payload: { enabled?: boolean; denied_tools?: string[] }) =>
    jsonFetch(`/mcp/servers/${encodeURIComponent(name)}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  deleteMcp: (name: string) =>
    jsonFetch(`/mcp/servers/${encodeURIComponent(name)}`, { method: "DELETE" }),
  refreshMcp: (name: string) =>
    jsonFetch(`/mcp/servers/${encodeURIComponent(name)}/refresh`, { method: "POST" }),
  /** Sign in again to a saved server; answers with the login page to open. */
  authorizeMcp: (name: string) =>
    jsonFetch(`/mcp/servers/${encodeURIComponent(name)}/authorize`, { method: "POST" }),
  trustMcp: (name: string) =>
    jsonFetch(`/mcp/servers/${encodeURIComponent(name)}/trust`, { method: "POST" }),

  // Agent directory
  listAgents: () => jsonFetch("/agents"),
  createAgent: (payload: unknown) =>
    jsonFetch("/agents", { method: "POST", body: JSON.stringify(payload) }),
  updateAgent: (name: string, payload: unknown) =>
    jsonFetch(`/agents/${encodeURIComponent(name)}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  deleteAgent: (name: string, force = false) =>
    jsonFetch(`/agents/${encodeURIComponent(name)}${force ? "?force=true" : ""}`, {
      method: "DELETE",
    }),
  listTools: () => jsonFetch("/tools"),

  // Secrets typed into forms: stored on the server, never read back, referred to by name.
  putSecret: (name: string, value: string) =>
    jsonFetch(`/secrets/${encodeURIComponent(name)}`, { method: "PUT", body: JSON.stringify({ value }) }),
  listSecrets: () => jsonFetch("/secrets"),
  deleteSecret: (name: string) => jsonFetch(`/secrets/${encodeURIComponent(name)}`, { method: "DELETE" }),

  // Panels the agent keeps on the home column
  listPanels: () => jsonFetch("/panels"),
  deletePanel: (id: string) => jsonFetch(`/panels/${encodeURIComponent(id)}`, { method: "DELETE" }),

  // Browser tool (live view)
  browserStatus: () => jsonFetch("/browser/status"),
  /** The user acting on the agent's page. Answers with the page's new frame. */
  browserInput: (sessionId: string, body: BrowserInputBody) =>
    jsonFetch(`/sessions/${sessionId}/browser/input`, { method: "POST", body: JSON.stringify(body) }),
  closeBrowser: (sessionId: string) => jsonFetch(`/sessions/${sessionId}/browser`, { method: "DELETE" }),

  // Group chat
  listGroups: (params: Record<string, string | number> = {}) => {
    const qs = new URLSearchParams(
      Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])),
    ).toString();
    return jsonFetch(`/groups${qs ? `?${qs}` : ""}`);
  },
  createGroup: (payload: unknown) =>
    jsonFetch("/groups", { method: "POST", body: JSON.stringify(payload) }),
  getGroup: (groupId: string) => jsonFetch(`/groups/${groupId}`),
  updateGroup: (groupId: string, payload: unknown) =>
    jsonFetch(`/groups/${groupId}`, { method: "PATCH", body: JSON.stringify(payload) }),
  deleteGroup: (groupId: string) => jsonFetch(`/groups/${groupId}`, { method: "DELETE" }),
};

/** jsonFetch throws "<status> <detail>"; this is the part worth showing. */
export function apiErrorText(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw.replace(/^\d{3}\s+/, "");
}

export type StreamEvent = { type: string; data: Record<string, unknown> };

export function streamChat(payload: unknown, onEvent: (e: StreamEvent) => void) {
  return streamPost("/chat/stream", payload, onEvent);
}

/** Group turns arrive whole (no per-token streaming): events are
 * turn_start {speaker}, turn_end {speaker, message}, result {status, …}. */
export function streamGroup(
  groupId: string,
  message: string,
  onEvent: (e: StreamEvent) => void,
) {
  return streamPost(`/groups/${groupId}/stream`, { message }, onEvent);
}

export function streamRegenerate(
  sessionId: string,
  payload: unknown,
  onEvent: (e: StreamEvent) => void,
) {
  return streamPost(`/sessions/${sessionId}/regenerate/stream`, payload, onEvent);
}

export function streamResume(
  sessionId: string,
  clarificationId: string,
  answer: string,
  onEvent: (e: StreamEvent) => void,
) {
  return streamPost(
    "/chat/resume/stream",
    { session_id: sessionId, clarification_id: clarificationId, answer },
    onEvent,
  );
}

function streamPost(path: string, payload: unknown, onEvent: (e: StreamEvent) => void) {
  const controller = new AbortController();

  (async () => {
    let res: Response;
    try {
      res = await fetch(`${BASE_URL}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
    } catch (err) {
      if ((err as Error).name !== "AbortError") {
        onEvent({
          type: "result",
          data: { status: "error", error: `Network error: ${(err as Error).message}` },
        });
      }
      return;
    }

    if (!res.ok || !res.body) {
      let detail = `HTTP ${res.status}`;
      try {
        const body = (await res.json()) as { detail?: unknown };
        if (body?.detail) {
          detail = typeof body.detail === "string" ? body.detail : JSON.stringify(body.detail);
        }
      } catch {
        /* keep the status-only message */
      }
      onEvent({ type: "result", data: { status: "error", error: detail, http_status: res.status } });
      return;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let sepIndex: number;
        while ((sepIndex = buffer.indexOf("\n\n")) !== -1) {
          const frame = buffer.slice(0, sepIndex);
          buffer = buffer.slice(sepIndex + 2);
          const event = parseFrame(frame);
          if (event) onEvent(event);
        }
      }
    } catch (err) {
      if ((err as Error).name !== "AbortError") {
        onEvent({
          type: "result",
          data: { status: "error", error: `Stream error: ${(err as Error).message}` },
        });
      }
    }
  })();

  return controller;
}

function parseFrame(frame: string): StreamEvent | null {
  let eventType = "message";
  let dataLine: string | null = null;
  for (const line of frame.split("\n")) {
    if (line.startsWith("event: ")) eventType = line.slice(7);
    else if (line.startsWith("data: ")) dataLine = line.slice(6);
  }
  if (dataLine === null) return null;
  try {
    return { type: eventType, data: JSON.parse(dataLine) };
  } catch {
    return null;
  }
}
