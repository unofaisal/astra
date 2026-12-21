import { beforeEach, describe, expect, it } from "vitest";
import type { McpServer, SessionRow } from "@/lib/types";
import { compactNumber, formatCost } from "@/features/usage/use-usage";
import { deriveAttention } from "./attention";
import { DEFAULT_ORDER, sanitizeOrder, usePanels } from "./panel-store";

const session = (o: Partial<SessionRow>): SessionRow => ({
  session_id: "s1",
  title: "Trip",
  project_id: null,
  agent_name: null,
  created_at: 1,
  last_active: 100,
  message_count: 2,
  turn_count: 1,
  ended_reason: null,
  awaiting_clarification: false,
  model: null,
  input_tokens: 0,
  output_tokens: 0,
  estimated_cost: 0,
  preview: "",
  ...o,
});
const server = (o: Partial<McpServer>): McpServer => ({
  name: "frappe",
  url: "https://x",
  source: "ui",
  enabled: true,
  status: "connected",
  error: null,
  auth: "oauth",
  needs_sign_in: false,
  authorization_url: null,
  headers: [],
  tools: [],
  quarantined: [],
  ...o,
});

describe("panel layout store", () => {
  beforeEach(() => {
    localStorage.clear();
    usePanels.getState().reset();
    usePanels.getState().setOpen(true);
  });

  it("adds each panel once and removes it", () => {
    const { add, remove } = usePanels.getState();
    add("usage");
    add("usage");
    expect(usePanels.getState().order.filter((p) => p === "usage")).toHaveLength(1);
    remove("usage");
    expect(usePanels.getState().order).not.toContain("usage");
  });

  it("moves a panel to the top", () => {
    usePanels.getState().moveToTop("connections");
    expect(usePanels.getState().order[0]).toBe("connections");
    expect(usePanels.getState().order).toHaveLength(DEFAULT_ORDER.length);
  });

  it("toggles visibility and resets the layout", () => {
    usePanels.getState().toggleOpen();
    expect(usePanels.getState().open).toBe(false);
    usePanels.getState().add("groups");
    usePanels.getState().dismiss("k", "v");
    usePanels.getState().reset();
    expect(usePanels.getState().order).toEqual(DEFAULT_ORDER);
    expect(usePanels.getState().dismissed).toEqual({});
  });

  it("sanitises stored layouts: unknown ids dropped, duplicates collapsed", () => {
    expect(sanitizeOrder(["recent", "nope", "recent", 7, "usage"])).toEqual(["recent", "usage"]);
    expect(sanitizeOrder("garbage")).toEqual(DEFAULT_ORDER);
    expect(sanitizeOrder([])).toEqual([]); // an intentionally empty layout stays empty
  });
});

describe("attention rows", () => {
  it("asks about runs that are paused on a question", () => {
    const [a] = deriveAttention({
      sessions: [session({ awaiting_clarification: true })],
      servers: [],
      dismissed: {},
    });
    expect(a).toMatchObject({
      action: "Answer",
      subject: "Trip",
      target: { type: "chat", sessionId: "s1" },
    });
    expect(deriveAttention({ sessions: [session({})], servers: [], dismissed: {} })).toEqual([]);
    expect(
      deriveAttention({
        sessions: [session({ awaiting_clarification: true, title: null })],
        servers: [],
        dismissed: {},
      })[0].subject,
    ).toBe("Untitled chat");
  });

  it("flags servers that need a login, are down, or have changed tools", () => {
    const items = deriveAttention({
      sessions: [],
      servers: [
        server({ name: "a", status: "error", needs_sign_in: true }),
        server({ name: "b", status: "error", error: "Timed out" }),
        server({ name: "c", quarantined: [{ name: "c__x", reason: "changed" }] }),
        server({ name: "d" }), // healthy: nothing to say
        server({ name: "e", enabled: false, status: "disabled" }), // off on purpose
      ],
      dismissed: {},
    });
    expect(items.map((i) => [i.action, i.subject])).toEqual([
      ["Sign in", "a"],
      ["Check", "b"],
      ["Review", "c"],
    ]);
    expect(items.every((i) => i.target.type === "account")).toBe(true);
  });

  it("a dismissed row stays hidden until its situation changes", () => {
    const base = {
      sessions: [],
      servers: [server({ name: "b", status: "error", error: "Timed out" })],
    };
    const [row] = deriveAttention({ ...base, dismissed: {} });
    expect(deriveAttention({ ...base, dismissed: { [row.key]: row.signature } })).toEqual([]);
    const changed = {
      sessions: [],
      servers: [server({ name: "b", status: "error", error: "HTTP 500" })],
    };
    expect(deriveAttention({ ...changed, dismissed: { [row.key]: row.signature } })).toHaveLength(
      1,
    );
  });

  it("shows at most four rows, questions first", () => {
    const sessions = Array.from({ length: 6 }, (_, i) =>
      session({ session_id: `s${i}`, awaiting_clarification: true }),
    );
    const items = deriveAttention({
      sessions,
      servers: [server({ status: "error", needs_sign_in: true })],
      dismissed: {},
    });
    expect(items).toHaveLength(4);
    expect(items.every((i) => i.action === "Answer")).toBe(true);
  });
});

describe("usage formatting", () => {
  it("abbreviates token counts", () => {
    expect([0, 999, 1000, 1234, 12_345, 2_500_000, 12_000_000].map(compactNumber)).toEqual([
      "0",
      "999",
      "1k",
      "1.2k",
      "12k",
      "2.5M",
      "12M",
    ]);
  });
  it("formats cost without lying about tiny amounts", () => {
    expect([0, 0.004, 0.01, 1.234].map(formatCost)).toEqual(["$0.00", "<$0.01", "$0.01", "$1.23"]);
  });
});
