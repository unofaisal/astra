import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { mockApi, reply, sse } from "@/test/mock-api";
import { openApp, resetAppBeforeEach } from "@/test/render-app";
import { useDisplay } from "@/features/settings/display-store";
import { useUiState } from "@/features/ui/ui-state";

resetAppBeforeEach();
beforeEach(() => {
  useUiState.setState({ hidden: {}, resolved: {}, panelCollapsed: {} });
  useDisplay.setState({ showReasoning: true, showToolTraces: true });
});

const showCard = (card: unknown) =>
  sse([
    ["session", { session_id: "sess_ui" }],
    ["tool_start", { call_id: "u1", tool_name: "ui_show", args: { card } }],
    [
      "tool_result",
      {
        call_id: "u1",
        tool_name: "ui_show",
        is_error: false,
        elapsed_ms: 5,
        result: "Shown to the person.",
        error: null,
      },
    ],
    ["token", { delta: "Here you go." }],
    [
      "result",
      {
        status: "done",
        final_text: "Here you go.",
        session_id: "sess_ui",
        clarification_id: null,
        error: null,
        turns_used: 2,
      },
    ],
  ]);

const FLIGHT = {
  id: "flight",
  kind: "approval",
  title: "Book United SFO → MEX",
  blocks: [{ type: "kv", rows: [{ label: "Round trip", value: "$356.00" }] }],
  actions: [
    { id: "book", label: "Book Flight", message: "Approved: book the flight.", sensitive: true },
  ],
};

describe("cards the agent shows in the chat", () => {
  it("draws the card, asks before the sensitive action, then tells the agent", async () => {
    const user = userEvent.setup();
    let n = 0;
    const { calls } = mockApi({
      "POST /chat/stream": () => (n++ === 0 ? showCard(FLIGHT) : reply("Booked.", "sess_ui")),
    });
    openApp("/");
    await user.type(await screen.findByRole("textbox", { name: "" }), "book me a flight{Enter}");
    expect(
      await screen.findByRole("article", { name: "Book United SFO → MEX" }),
    ).toBeInTheDocument();
    await screen.findByText("Here you go.");

    await user.click(screen.getByRole("button", { name: "Book Flight" }));
    await user.click(
      await screen
        .findByRole("button", { name: "Book Flight", hidden: false })
        .then(async () => (await screen.findAllByRole("button", { name: "Book Flight" })).at(-1)!),
    );
    await waitFor(() => expect(calls.filter((c) => c.path === "/chat/stream")).toHaveLength(2));
    expect(calls.filter((c) => c.path === "/chat/stream")[1].body).toMatchObject({
      message: "Approved: book the flight.",
      session_id: "sess_ui",
    });
    expect(await screen.findByText("Booked.")).toBeInTheDocument();
  });

  it("keeps the card when reasoning and tool traces are hidden", async () => {
    const user = userEvent.setup();
    mockApi({
      "POST /chat/stream": () =>
        showCard({ title: "Spending", blocks: [{ type: "text", text: "**$2,312 spent**" }] }),
    });
    openApp("/");
    await user.type(
      await screen.findByRole("textbox", { name: "" }),
      "how much did I spend{Enter}",
    );
    await screen.findByRole("article", { name: "Spending" });
    expect(screen.getByText(/1 tool/)).toBeInTheDocument();
    act(() => useDisplay.setState({ showReasoning: false, showToolTraces: false }));
    await waitFor(() => expect(screen.queryByText(/1 tool/)).not.toBeInTheDocument());
    expect(screen.getByRole("article", { name: "Spending" })).toBeInTheDocument();
  });

  it("stores a password server-side and never puts it in the message to the agent", async () => {
    const user = userEvent.setup();
    let n = 0;
    const login = {
      id: "ig",
      kind: "form",
      title: "Sign in to Instagram",
      blocks: [
        {
          type: "form",
          form: {
            id: "ig-login",
            title: "Instagram login",
            submitLabel: "Sign in",
            fields: [
              { name: "username", type: "text", label: "Username", required: true },
              {
                name: "password",
                type: "secret",
                secretName: "instagram_password",
                label: "Password",
                required: true,
              },
            ],
          },
        },
      ],
    };
    const { calls } = mockApi({
      "POST /chat/stream": () => (n++ === 0 ? showCard(login) : reply("Signing in.", "sess_ui")),
      "PUT /secrets/instagram_password": { stored: "instagram_password" },
    });
    openApp("/");
    await user.type(await screen.findByRole("textbox", { name: "" }), "log in to instagram{Enter}");
    await screen.findByRole("article", { name: "Sign in to Instagram" });
    await user.type(screen.getByLabelText(/Username/), "julian");
    await user.type(screen.getByLabelText(/Password/), "hunter2-secret");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    await waitFor(() => expect(calls.filter((c) => c.path === "/chat/stream")).toHaveLength(2));
    const put = calls.find((c) => c.path === "/secrets/instagram_password");
    expect(put?.body).toEqual({ value: "hunter2-secret" });
    const said = JSON.stringify(calls.filter((c) => c.path === "/chat/stream")[1].body);
    expect(said).not.toContain("hunter2-secret");
    expect(said).toContain("julian");
    expect(said).toContain("instagram_password");
  });

  it("ignores a card with nothing safe to draw", async () => {
    const user = userEvent.setup();
    mockApi({ "POST /chat/stream": () => showCard({ blocks: [{ type: "script" }] }) });
    openApp("/");
    await user.type(await screen.findByRole("textbox", { name: "" }), "hi{Enter}");
    await screen.findByText("Here you go.");
    expect(screen.queryByTestId("chat-cards")).not.toBeInTheDocument();
  });
});

const frame = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    image: "AAAA",
    w: 1280,
    h: 720,
    url: "https://accounts.google.com/x",
    title: "Google",
    label: "Opening google",
    step: 1,
    final: true,
    ...extra,
  });

const FORM_CARD = {
  id: "yt",
  kind: "form",
  icon: "site:youtube.com",
  title: "Sign in to YouTube",
  blocks: [
    {
      type: "form",
      form: {
        id: "yt-login",
        submitLabel: "Sign in",
        fields: [
          { name: "username", type: "text", label: "Email", required: true },
          {
            name: "password",
            type: "secret",
            secretName: "youtube_password",
            label: "Password",
            required: true,
          },
        ],
      },
    },
  ],
};

const turn = (events: [string, unknown][]) =>
  sse([
    ["session", { session_id: "sess_ui" }],
    ...events,
    ["token", { delta: "ok" }],
    [
      "result",
      {
        status: "done",
        final_text: "ok",
        session_id: "sess_ui",
        clarification_id: null,
        error: null,
        turns_used: 2,
      },
    ],
  ]);
const nav = (id: string, out?: string) =>
  [
    [
      "tool_start",
      { call_id: id, tool_name: "browser_navigate", args: { url: "https://accounts.google.com" } },
    ],
    [
      "tool_output",
      {
        call_id: id,
        tool_name: "browser_navigate",
        stream: "browser_frame",
        data: frame(out ? { needs_human: out } : {}),
      },
    ],
    [
      "tool_result",
      {
        call_id: id,
        tool_name: "browser_navigate",
        is_error: false,
        elapsed_ms: 100,
        result: "Page",
        error: null,
      },
    ],
  ] as [string, unknown][];

describe("order, hidden answers, icons and hand-off", () => {
  it("puts the live view, the form and the next live view in the order they happened", async () => {
    const user = userEvent.setup();
    mockApi({
      "POST /chat/stream": () =>
        turn([
          ...nav("b1"),
          ["tool_start", { call_id: "u1", tool_name: "ui_show", args: { card: FORM_CARD } }],
          [
            "tool_result",
            {
              call_id: "u1",
              tool_name: "ui_show",
              is_error: false,
              elapsed_ms: 1,
              result: "Shown",
              error: null,
            },
          ],
          ...nav("b2"),
        ]),
    });
    openApp("/");
    await user.type(await screen.findByRole("textbox", { name: "" }), "sign me in{Enter}");
    const form = await screen.findByRole("article", { name: "Sign in to YouTube" });
    const views = await screen.findAllByRole("figure", { name: "Live view of the browser" });
    expect(views).toHaveLength(2); // what happens after the form gets its own live view
    expect(views[0].compareDocumentPosition(form) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(form.compareDocumentPosition(views[1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(form.querySelector('img[src*="domain=youtube.com"]')).not.toBeNull(); // the site's own icon
  });

  it("keeps the answered form as a card and never draws the answer as a user message", async () => {
    const user = userEvent.setup();
    let n = 0;
    const { calls } = mockApi({
      "POST /chat/stream": () =>
        n++ === 0
          ? turn([
              ["tool_start", { call_id: "u1", tool_name: "ui_show", args: { card: FORM_CARD } }],
              [
                "tool_result",
                {
                  call_id: "u1",
                  tool_name: "ui_show",
                  is_error: false,
                  elapsed_ms: 1,
                  result: "Shown",
                  error: null,
                },
              ],
            ])
          : reply("Signing in now.", "sess_ui"),
      "PUT /secrets/youtube_password": { stored: "youtube_password" },
    });
    openApp("/");
    await user.type(await screen.findByRole("textbox", { name: "" }), "sign in to youtube{Enter}");
    await screen.findByRole("article", { name: "Sign in to YouTube" });
    await user.type(screen.getByLabelText(/Email/), "me@x.co");
    await user.type(screen.getByLabelText(/Password/), "pw-secret-1");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    const status = await screen.findByText("Submitted");
    expect(status).toBeInTheDocument();
    const card = screen.getByRole("article", { name: "Sign in to YouTube" });
    expect(within(card).getByText("me@x.co")).toBeInTheDocument();
    expect(within(card).getByText("••••••••")).toBeInTheDocument();
    await screen.findByText("Signing in now.");
    // the agent got it, marked as a card answer ...
    const sent = JSON.stringify(calls.filter((c) => c.path === "/chat/stream")[1].body);
    expect(sent).toContain("[ui] Submitted");
    expect(sent).not.toContain("pw-secret-1");
    // ... but no "Submitted ..." user bubble is drawn, and the card is still a card
    expect(screen.queryByText(/Stored securely/)).not.toBeInTheDocument();
    expect(screen.getByRole("article", { name: "Sign in to YouTube" })).toBeInTheDocument();
  });

  it("asks the person to take over when the page needs a human, and tells the agent when they are done", async () => {
    const user = userEvent.setup();
    let n = 0;
    const { calls } = mockApi({
      "POST /chat/stream": () =>
        n++ === 0
          ? turn([...nav("b1", "Google refused the sign-in from this browser")])
          : reply("Carrying on.", "sess_ui"),
    });
    openApp("/");
    await user.type(await screen.findByRole("textbox", { name: "" }), "sign in{Enter}");
    expect(await screen.findByText(/Needs you: Google refused the sign-in/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Take over" }));
    const control = await screen.findByRole("button", { name: /You are in control/ });
    expect(control).toHaveAttribute("aria-pressed", "true"); // straight into control
    await user.click(screen.getByRole("button", { name: "Done, continue" }));
    await waitFor(() => expect(calls.filter((c) => c.path === "/chat/stream")).toHaveLength(2));
    expect(JSON.stringify(calls.filter((c) => c.path === "/chat/stream")[1].body)).toContain(
      "[ui] I finished the step in the browser",
    );
    expect(screen.queryByText(/I finished the step/)).not.toBeInTheDocument(); // not drawn as a message
    await screen.findByText("Carrying on.");
    expect(screen.queryByText(/Needs you:/)).not.toBeInTheDocument();
  });
});
