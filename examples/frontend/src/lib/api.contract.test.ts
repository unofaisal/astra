// @vitest-environment node
/**
 * Contract test: the frontend's real API client against a LIVE backend.
 * The other tests use a mocked backend; this one catches the two drifting
 * apart. Skipped unless HARK_API_URL is set:
 *
 *   HARK_API_URL=http://127.0.0.1:8000 npm run test:contract
 *
 * Point it at a throwaway backend (it creates and deletes data).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Health, Project, ProjectDetail, SearchResults, SessionRow, Usage } from "@/lib/types";

const URL_ = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.HARK_API_URL;
const suite = URL_ ? describe : describe.skip;

suite("frontend ⇄ backend contract", () => {
  let api: typeof import("@/lib/api").api;
  let streamChat: typeof import("@/lib/api").streamChat;
  let apiErrorText: typeof import("@/lib/api").apiErrorText;
  const cleanup: (() => Promise<unknown>)[] = [];

  beforeAll(async () => {
    vi.stubEnv("VITE_ASTRA_API_URL", URL_!);
    vi.resetModules();
    ({ api, streamChat, apiErrorText } = await import("@/lib/api"));
  });
  afterAll(async () => {
    for (const fn of cleanup.reverse()) await fn().catch(() => {});
  });

  /** Run a chat to completion and collect what it streamed. */
  const chat = (message: string, extra: Record<string, unknown> = {}) =>
    new Promise<{ events: string[]; sessionId: string | null; text: string }>((resolve) => {
      const events: string[] = [];
      let sessionId: string | null = null;
      let text = "";
      streamChat({ message, session_id: null, ...extra } as never, (e) => {
        events.push(e.type);
        if (typeof e.data?.session_id === "string") sessionId = e.data.session_id;
        if (e.type === "token") text += String(e.data?.delta ?? "");
        if (e.type === "result") resolve({ events, sessionId, text });
      });
    });

  it("health reports a version", async () => {
    const h = (await api.health()) as Health;
    expect(h.status).toBe("ok");
    expect(typeof h.version).toBe("string");
  });

  it("creates, lists, reads and edits a project", async () => {
    const p = (await api.createProject({ name: "Contract project", description: "d", instructions: "Always say PINEAPPLE." })) as Project;
    cleanup.push(() => api.deleteProject(p.project_id, "delete"));
    expect(p).toMatchObject({ name: "Contract project", description: "d", session_count: 0 });
    expect(p.project_id).toBeTruthy();

    const list = (await api.listProjects()) as Project[];
    expect(list.some((x) => x.project_id === p.project_id)).toBe(true);

    const detail = (await api.getProject(p.project_id)) as ProjectDetail;
    expect(detail.instructions).toContain("PINEAPPLE");
    expect(detail.sessions).toEqual([]);

    const updated = (await api.updateProject(p.project_id, { name: "Renamed", version: p.version } as never)) as Project;
    expect(updated.name).toBe("Renamed");
  });

  it("rejects an empty project name with a message the UI can show", async () => {
    const err = await api.createProject({ name: "   " }).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(apiErrorText(err).toLowerCase()).toContain("name");
  });

  it("starts a chat inside a project; the chat shows up in lists and in search", async () => {
    const p = (await api.createProject({ name: "Chat project", instructions: "Be brief." })) as Project;
    cleanup.push(() => api.deleteProject(p.project_id, "delete"));

    const run = await chat("contract zebra message", { project_id: p.project_id });
    expect(run.events).toContain("result");
    expect(run.sessionId).toBeTruthy();
    const id = run.sessionId!;
    cleanup.push(() => api.deleteSession(id));

    const rows = (await api.listSessionRows({ limit: 50 })) as SessionRow[];
    const row = rows.find((r) => r.session_id === id)!;
    expect(row).toBeTruthy();
    expect(row.project_id).toBe(p.project_id);
    expect(row.message_count).toBeGreaterThanOrEqual(2);
    expect(row.awaiting_clarification).toBe(false);

    const detail = (await api.getProject(p.project_id)) as ProjectDetail;
    expect(detail.sessions.map((s) => s.session_id)).toContain(id);
    expect(detail.session_count).toBe(1);

    const found = (await api.search("zebra")) as SearchResults;
    expect(found.sessions.map((s) => s.session_id)).toContain(id);
    expect(found.sessions.find((s) => s.session_id === id)!.snippet?.text.toLowerCase()).toContain("zebra");
    const byProject = (await api.search("Chat project")) as SearchResults;
    expect(byProject.projects.map((x) => x.project_id)).toContain(p.project_id);
  });

  it("renames a chat and moves it between projects", async () => {
    const a = (await api.createProject({ name: "Move A" })) as Project;
    const b = (await api.createProject({ name: "Move B" })) as Project;
    cleanup.push(() => api.deleteProject(a.project_id, "delete"), () => api.deleteProject(b.project_id, "delete"));
    const run = await chat("move me");
    const id = run.sessionId!;
    cleanup.push(() => api.deleteSession(id));

    await api.patchSession(id, { title: "Renamed chat", project_id: a.project_id });
    let row = ((await api.listSessionRows({ limit: 50 })) as SessionRow[]).find((r) => r.session_id === id)!;
    expect(row).toMatchObject({ title: "Renamed chat", project_id: a.project_id });

    await api.patchSession(id, { project_id: b.project_id });
    expect(((await api.getProject(b.project_id)) as ProjectDetail).sessions.map((s) => s.session_id)).toEqual([id]);
    expect(((await api.getProject(a.project_id)) as ProjectDetail).sessions).toEqual([]);

    await api.patchSession(id, { project_id: null });
    row = ((await api.listSessionRows({ limit: 50 })) as SessionRow[]).find((r) => r.session_id === id)!;
    expect(row.project_id).toBeNull();
  });

  it("deleting a project keeps its chats unless asked", async () => {
    const p = (await api.createProject({ name: "Doomed" })) as Project;
    const run = await chat("keep me", { project_id: p.project_id });
    const id = run.sessionId!;
    cleanup.push(() => api.deleteSession(id));
    await api.deleteProject(p.project_id, "keep");
    const row = ((await api.listSessionRows({ limit: 50 })) as SessionRow[]).find((r) => r.session_id === id)!;
    expect(row).toBeTruthy();
    expect(row.project_id).toBeNull();
  });

  it("usage has one zero-filled entry per day, in the shape the charts expect", async () => {
    const u = (await api.getUsage(7, 0)) as Usage;
    expect(u.days).toBe(7);
    expect(u.daily).toHaveLength(7);
    expect(u.daily[0].date <= u.daily[6].date).toBe(true);
    for (const d of u.daily) expect(Object.keys(d)).toEqual(expect.arrayContaining(["date", "input_tokens", "output_tokens", "estimated_cost", "messages"]));
    expect(u.totals).toHaveProperty("chats");
    expect(Array.isArray(u.by_model)).toBe(true);
    expect(Array.isArray(u.top_chats)).toBe(true);
  });

  it("lists the pieces the home panels read", async () => {
    expect(Array.isArray(await api.listAgents())).toBe(true);
    expect(Array.isArray(await api.listTools())).toBe(true);
    const mcp = (await api.listMcp()) as { available: boolean; servers: unknown[] };
    expect(typeof mcp.available).toBe("boolean");
    expect(Array.isArray(mcp.servers)).toBe(true);
    const cfg = (await api.getConfig()) as { provider: string; model: string };
    expect(cfg.provider).toBeTruthy();
  });
});
