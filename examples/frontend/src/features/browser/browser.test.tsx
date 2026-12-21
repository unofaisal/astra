import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockApi, sse } from "@/test/mock-api";
import { openApp, resetAppBeforeEach } from "@/test/render-app";
import { parseBrowserFrame, useBrowserFrames } from "@/features/browser/browser-store";
import { browserActivity, describeCall } from "@/features/browser/browser-util";
import { visibleItems } from "@/features/chat/display";
import { useDisplay } from "@/features/settings/display-store";
import type { ActivityItem, Segment, ToolCall } from "@/lib/types";

resetAppBeforeEach();
beforeEach(() => {
  useBrowserFrames.getState().clear();
  useDisplay.setState({ showReasoning: true, showToolTraces: true });
});
afterEach(() => vi.unstubAllGlobals());

const call = (o: Partial<ToolCall> = {}): ToolCall => ({
  callId: "c1",
  toolName: "browser_navigate",
  args: { url: "https://www.example.com/a" },
  status: "success",
  ...o,
});

describe("browser helpers", () => {
  it("parses a frame and rejects junk", () => {
    const f = parseBrowserFrame(
      "c1",
      JSON.stringify({
        image: "AAAA",
        w: 1280,
        h: 720,
        url: "https://x.test",
        title: "X",
        label: "Opening x.test",
        step: 2,
        final: true,
      }),
    );
    expect(f).toMatchObject({
      callId: "c1",
      src: "data:image/jpeg;base64,AAAA",
      label: "Opening x.test",
      final: true,
      step: 2,
    });
    expect(parseBrowserFrame("c1", "not json")).toBeNull();
    expect(parseBrowserFrame("c1", JSON.stringify({ image: "" }))).toBeNull();
  });

  it("keeps only the newest frames", () => {
    const frame = (id: string) => parseBrowserFrame(id, JSON.stringify({ image: "AA" }))!;
    for (let i = 0; i < 45; i++) useBrowserFrames.getState().setFrame(`c${i}`, frame(`c${i}`));
    const ids = Object.keys(useBrowserFrames.getState().frames);
    expect(ids).toHaveLength(40);
    expect(ids[0]).toBe("c5");
    expect(ids.at(-1)).toBe("c44");
  });

  it("finds the browser calls and where the card goes", () => {
    const segs: Segment[] = [
      { type: "text", id: "t0", content: "Sure" },
      {
        type: "activity",
        id: "a1",
        items: [
          { type: "tool", id: "i1", call: call({ toolName: "get_weather", callId: "w" }) },
          { type: "tool", id: "i2", call: call() },
        ],
      },
      { type: "text", id: "t1", content: "Looking…" },
      {
        type: "activity",
        id: "a2",
        items: [
          { type: "tool", id: "i3", call: call({ callId: "c2", toolName: "browser_click" }) },
        ],
      },
    ];
    const { calls, cardIndex } = browserActivity(segs);
    expect(calls.map((c) => c.callId)).toEqual(["c1", "c2"]);
    expect(cardIndex).toBe(1);
    expect(browserActivity([{ type: "text", id: "x", content: "hi" }]).cardIndex).toBe(-1);
    expect(describeCall(call())).toBe("Opening example.com");
  });

  it("filters thoughts and tools independently", () => {
    const items: ActivityItem[] = [
      { type: "thought", id: "1", content: "hmm" },
      { type: "tool", id: "2", call: call() },
    ];
    expect(visibleItems(items, { showReasoning: true, showToolTraces: true })).toHaveLength(2);
    expect(
      visibleItems(items, { showReasoning: false, showToolTraces: true }).map((i) => i.type),
    ).toEqual(["tool"]);
    expect(
      visibleItems(items, { showReasoning: true, showToolTraces: false }).map((i) => i.type),
    ).toEqual(["thought"]);
    expect(visibleItems(items, { showReasoning: false, showToolTraces: false })).toEqual([]);
  });
});

const frameJson = JSON.stringify({
  image: "AAAA",
  w: 1280,
  h: 720,
  url: "https://www.example.com/a",
  title: "Example",
  label: "Opening example.com",
  step: 1,
  final: true,
});
const browsingReply = () =>
  sse([
    ["session", { session_id: "sess_b" }],
    ["reasoning", { delta: "I should open the site." }],
    [
      "tool_start",
      { call_id: "c1", tool_name: "browser_navigate", args: { url: "https://www.example.com/a" } },
    ],
    [
      "tool_output",
      { call_id: "c1", tool_name: "browser_navigate", stream: "browser_frame", data: frameJson },
    ],
    [
      "tool_result",
      {
        call_id: "c1",
        tool_name: "browser_navigate",
        is_error: false,
        elapsed_ms: 900,
        result: "Page: Example",
        error: null,
      },
    ],
    ["token", { delta: "It is the example site." }],
    [
      "result",
      {
        status: "done",
        final_text: "It is the example site.",
        session_id: "sess_b",
        clarification_id: null,
        error: null,
        turns_used: 2,
      },
    ],
  ]);

describe("live browser card in the chat", () => {
  it("shows the streamed frame, and keeps it when reasoning and tool traces are hidden", async () => {
    const user = userEvent.setup();
    mockApi({ "POST /chat/stream": () => browsingReply() });
    openApp("/");
    await user.type(await screen.findByRole("textbox", { name: "" }), "open example{Enter}");

    const img = await screen.findByRole("img", { name: "Browser showing Example" });
    expect(img).toHaveAttribute("src", "data:image/jpeg;base64,AAAA");
    expect(await screen.findByText("It is the example site.")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Opening example.com");
    expect(screen.getByText(/Thought · 1 tool/)).toBeInTheDocument(); // the trace dropdown

    act(() => useDisplay.setState({ showReasoning: false, showToolTraces: false }));
    await waitFor(() => expect(screen.queryByText(/Thought · 1 tool/)).not.toBeInTheDocument());
    expect(screen.getByRole("img", { name: "Browser showing Example" })).toBeInTheDocument();
    expect(screen.getByText("It is the example site.")).toBeInTheDocument();

    act(() => useDisplay.setState({ showReasoning: true, showToolTraces: false }));
    await waitFor(() => expect(screen.getByText(/Thought$/)).toBeInTheDocument());
  });

  it("opens fullscreen with the page address and a take-control switch", async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      "POST /chat/stream": () => browsingReply(),
      "POST /sessions/sess_b/browser/input": () => ({
        image: "BBBB",
        w: 1280,
        h: 720,
        url: "https://www.example.com/b",
        title: "Next",
      }),
    });
    openApp("/");
    await user.type(await screen.findByRole("textbox", { name: "" }), "open example{Enter}");
    await screen.findByText("It is the example site.");

    await user.click(screen.getByRole("button", { name: "Expand" }));
    expect(await screen.findByText("https://www.example.com/a")).toBeInTheDocument();
    const control = screen.getByRole("button", { name: /Take control/ });
    await user.click(control);
    expect(control).toHaveAttribute("aria-pressed", "true");

    const big = screen.getAllByRole("img", { name: "Browser showing Example" }).at(-1)!;
    big.getBoundingClientRect = () => ({
      left: 0,
      top: 0,
      width: 200,
      height: 100,
      right: 200,
      bottom: 100,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    await user.pointer({ target: big, keys: "[MouseLeft]", coords: { clientX: 50, clientY: 25 } });
    await waitFor(() =>
      expect(calls.find((c) => c.path === "/sessions/sess_b/browser/input")?.body).toEqual({
        kind: "click",
        x: 0.25,
        y: 0.25,
      }),
    );
    await waitFor(() =>
      expect(useBrowserFrames.getState().frames["c1"].src).toBe("data:image/jpeg;base64,BBBB"),
    );
  });

  it("toggles persist from the Appearance settings", async () => {
    const user = userEvent.setup();
    mockApi({
      "GET /browser/status": {
        enabled: true,
        installed: false,
        available: false,
        active_sessions: 0,
        allow_private: false,
      },
    });
    openApp("/");
    await user.click(await screen.findByRole("button", { name: "Account" }));
    await user.click(await screen.findByRole("button", { name: /Appearance/ }));
    await user.click(await screen.findByRole("switch", { name: "Show reasoning" }));
    await user.click(screen.getByRole("switch", { name: "Show tool traces" }));
    expect(useDisplay.getState()).toMatchObject({ showReasoning: false, showToolTraces: false });
    expect(JSON.parse(localStorage.getItem("hark:display")!).state).toEqual({
      showReasoning: false,
      showToolTraces: false,
    });
    expect(await screen.findByText(/browser tool is off/)).toBeInTheDocument();
  });
});
