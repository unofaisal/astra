import { act, renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockApi, sse } from "@/test/mock-api";
import { openApp, resetAppBeforeEach } from "@/test/render-app";
import { useBrowserFrames } from "@/features/browser/browser-store";
import { useLiveStream } from "@/features/browser/use-live-stream";
import { ReadReceipt } from "@/features/chat/components/read-receipt";

class FakeWS {
  static OPEN = 1;
  static instances: FakeWS[] = [];
  readyState = 1;
  binaryType = "";
  sent: string[] = [];
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(public url: string) {
    FakeWS.instances.push(this);
  }
  send(d: string) {
    this.sent.push(d);
  }
  close() {
    this.readyState = 3;
    this.onclose?.();
  }
  emit(data: unknown) {
    act(() => this.onmessage?.({ data }));
  }
}

resetAppBeforeEach();
beforeEach(() => {
  FakeWS.instances = [];
  useBrowserFrames.getState().clear();
  vi.stubGlobal("WebSocket", FakeWS);
  let n = 0;
  URL.createObjectURL = vi.fn(() => `blob:frame-${++n}`);
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => vi.unstubAllGlobals());

describe("useLiveStream", () => {
  it("shows each frame as it arrives, carries the page's state, and sends input over the same connection", () => {
    const { result, unmount } = renderHook(() => useLiveStream("sess_1", true));
    expect(FakeWS.instances[0].url).toMatch(/^ws:\/\/.*\/sessions\/sess_1\/browser\/stream$/);
    expect(result.current.status).toBe("connecting");
    FakeWS.instances[0].emit(new Blob(["jpeg"]));
    expect(result.current.status).toBe("live");
    expect(result.current.src).toBe("blob:frame-1");
    FakeWS.instances[0].emit(new Blob(["jpeg2"]));
    expect(result.current.src).toBe("blob:frame-2"); // newest wins
    FakeWS.instances[0].emit(
      JSON.stringify({
        type: "meta",
        url: "https://x.test/",
        title: "X",
        needs_human: "Solve the captcha",
        w: 1280,
        h: 720,
      }),
    );
    expect(result.current.meta).toEqual({
      url: "https://x.test/",
      title: "X",
      needsHuman: "Solve the captcha",
      w: 1280,
      h: 720,
    });
    expect(result.current.send({ kind: "click", x: 0.5, y: 0.25 })).toBe(true);
    expect(JSON.parse(FakeWS.instances[0].sent[0])).toEqual({ kind: "click", x: 0.5, y: 0.25 });
    FakeWS.instances[0].emit(
      JSON.stringify({ type: "busy", message: "The agent is using the browser right now." }),
    );
    expect(result.current.notice).toMatch(/using the browser/);
    unmount();
    expect(FakeWS.instances[0].readyState).toBe(3);
    expect(URL.revokeObjectURL).toHaveBeenCalled();
  });

  it("reconnects after a drop, but gives up when the server says there is no browser", () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useLiveStream("sess_2", true));
    act(() => FakeWS.instances[0].close());
    act(() => void vi.advanceTimersByTime(500));
    expect(FakeWS.instances).toHaveLength(2); // tried again
    FakeWS.instances[1].emit(JSON.stringify({ type: "none" }));
    expect(result.current.status).toBe("none");
    act(() => FakeWS.instances[1].close());
    act(() => void vi.advanceTimersByTime(10_000));
    expect(FakeWS.instances).toHaveLength(2); // no further attempts
    vi.useRealTimers();
  });

  it("does nothing while disabled", () => {
    const { result } = renderHook(() => useLiveStream("sess_3", false));
    expect(FakeWS.instances).toHaveLength(0);
    expect(result.current.status).toBe("off");
    expect(result.current.send({ kind: "refresh" })).toBe(false);
  });
});

const browsing = () =>
  sse([
    ["session", { session_id: "sess_live" }],
    [
      "tool_start",
      { call_id: "b1", tool_name: "browser_navigate", args: { url: "https://youtube.com" } },
    ],
    [
      "tool_result",
      {
        call_id: "b1",
        tool_name: "browser_navigate",
        is_error: false,
        elapsed_ms: 100,
        result: "Page",
        error: null,
      },
    ],
    ["token", { delta: "Playing it." }],
    [
      "result",
      {
        status: "done",
        final_text: "Playing it.",
        session_id: "sess_live",
        clarification_id: null,
        error: null,
        turns_used: 2,
      },
    ],
  ]);

describe("the live view in the chat", () => {
  it("plays the stream in the newest browser card, with a Live badge, and asks for you when the page does", async () => {
    const user = userEvent.setup();
    mockApi({ "POST /chat/stream": () => browsing() });
    openApp("/");
    await user.type(
      await screen.findByRole("textbox", { name: "" }),
      "play gratitude by asakr{Enter}",
    );
    await screen.findByText("Playing it.");
    await waitFor(() => expect(FakeWS.instances.length).toBeGreaterThan(0));
    const ws = FakeWS.instances.at(-1)!;
    expect(ws.url).toContain("/sessions/sess_live/browser/stream");
    ws.emit(new Blob(["frame"]));
    const img = await screen.findByRole("img", { name: /Browser view/ });
    expect(img).toHaveAttribute("src", expect.stringMatching(/^blob:frame-/));
    expect(screen.getByText("Live")).toBeInTheDocument();
    ws.emit(
      JSON.stringify({
        type: "meta",
        url: "https://www.instagram.com/",
        title: "Login",
        needs_human: "Google refused the sign-in",
        w: 1280,
        h: 720,
      }),
    );
    expect(await screen.findByText(/Needs you: Google refused the sign-in/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Take over" })).toBeInTheDocument();
  });
});

describe("the Read receipt", () => {
  it("says what is happening to the message you just sent", () => {
    const { rerender } = renderHookless(<ReadReceipt state="sending" />);
    expect(screen.getByRole("status", { name: "Sending your message" })).toHaveTextContent(
      "Sending",
    );
    rerender(<ReadReceipt state="read" />);
    expect(screen.getByRole("status", { name: /Read\. The agent is working/ })).toHaveTextContent(
      "Read",
    );
  });

  it("shows under your message while the agent works and goes when it is done", async () => {
    const user = userEvent.setup();
    let finish: () => void = () => {};
    const enc = new TextEncoder();
    mockApi({
      "POST /chat/stream": () =>
        new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(enc.encode('event: session\ndata: {"session_id":"sess_r"}\n\n'));
              finish = () => {
                c.enqueue(enc.encode('event: token\ndata: {"delta":"Done."}\n\n'));
                c.enqueue(
                  enc.encode(
                    'event: result\ndata: {"status":"done","final_text":"Done.","session_id":"sess_r","clarification_id":null,"error":null,"turns_used":1}\n\n',
                  ),
                );
                c.close();
              };
            },
          }),
          { headers: { "Content-Type": "text/event-stream" } },
        ),
    });
    openApp("/");
    await user.type(await screen.findByRole("textbox", { name: "" }), "ok{Enter}");
    expect(
      await screen.findByRole("status", { name: /Sending your message|Read\./ }),
    ).toBeInTheDocument();
    act(() => finish());
    await screen.findByText("Done.");
    await waitFor(() =>
      expect(
        screen.queryByRole("status", { name: /Sending your message|Read\./ }),
      ).not.toBeInTheDocument(),
    );
  });
});

import { render } from "@testing-library/react";
function renderHookless(ui: React.ReactElement) {
  return render(ui);
}
