import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mockApi, reply, session, sessionDetail, sse } from "@/test/mock-api";
import { openApp, resetAppBeforeEach } from "@/test/render-app";

resetAppBeforeEach();
afterEach(() => vi.unstubAllGlobals());

describe("chatting", () => {
  it("sends a message, streams the reply, and puts the new chat in the URL", async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      "POST /chat/stream": () => reply("Hello from the agent", "sess_abc"),
    });
    openApp("/");
    await user.type(await screen.findByRole("textbox", { name: "" }), "Hi there{Enter}");

    expect(await screen.findByText("Hello from the agent")).toBeInTheDocument();
    expect(screen.getByText("Hi there")).toBeInTheDocument();
    const post = calls.find((c) => c.path === "/chat/stream");
    expect(post?.body).toMatchObject({ message: "Hi there", session_id: null });
    await waitFor(() => expect(window.location.search).toBe("?c=sess_abc"));
  });

  it("starts from a suggestion on an empty chat", async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({ "POST /chat/stream": () => reply("Happy to help.") });
    openApp("/");
    await user.click(await screen.findByRole("button", { name: /What can you help me with/ }));
    expect(await screen.findByText("Happy to help.")).toBeInTheDocument();
    expect(calls.find((c) => c.path === "/chat/stream")?.body).toMatchObject({
      message: "What can you help me with?",
    });
  });

  it("shows a failed run as an error instead of an empty reply", async () => {
    const user = userEvent.setup();
    mockApi({
      "POST /chat/stream": () =>
        sse([
          ["session", { session_id: "sess_err" }],
          [
            "result",
            {
              status: "error",
              final_text: "",
              session_id: "sess_err",
              error: "The provider is down",
            },
          ],
        ]),
    });
    openApp("/");
    await user.type(await screen.findByRole("textbox", { name: "" }), "Hello{Enter}");
    expect(await screen.findByText(/The provider is down/)).toBeInTheDocument();
  });

  it("explains when the backend can't be reached at all", async () => {
    const user = userEvent.setup();
    mockApi({
      "POST /chat/stream": () =>
        new Response(JSON.stringify({ detail: "chat is busy" }), { status: 409 }),
    });
    openApp("/");
    await user.type(await screen.findByRole("textbox", { name: "" }), "Hello{Enter}");
    expect(await screen.findByText(/chat is busy|409/)).toBeInTheDocument();
  });

  it("opens an existing chat from the URL and shows its history and title", async () => {
    mockApi({ "GET /sessions/s1": sessionDetail() });
    openApp("/?c=s1");
    const conversation = within(screen.getByRole("main"));
    expect(await conversation.findByText("Lisbon is lovely in March.")).toBeInTheDocument();
    expect(conversation.getByText("Where should we go in March?")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Trip planning" })).toBeInTheDocument();
  });

  it("falls back to a new chat when the chat in the URL no longer exists", async () => {
    mockApi(); // GET /sessions/gone → 404
    openApp("/?c=gone");
    expect(await screen.findByText(/Couldn't open that chat/)).toBeInTheDocument();
    await waitFor(() => expect(window.location.search).toBe(""));
  });

  it("renames the open chat from its title", async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      "GET /sessions/s1": sessionDetail(),
      "PATCH /sessions/s1": session({ title: "Lisbon trip" }),
    });
    openApp("/?c=s1");
    await user.dblClick(await screen.findByRole("heading", { name: "Trip planning" }));
    const field = await screen.findByRole("textbox", { name: "Chat name" });
    await user.clear(field);
    await user.type(field, "Lisbon trip{Enter}");
    await waitFor(() =>
      expect(
        calls.find((c) => c.method === "PATCH" && c.path === "/sessions/s1")?.body,
      ).toMatchObject({ title: "Lisbon trip" }),
    );
    expect(await screen.findByRole("heading", { name: "Lisbon trip" })).toBeInTheDocument();
  });

  it("starts a chat inside a project from the projects page", async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({ "POST /chat/stream": () => reply("Let's plan it.", "sess_proj") });
    openApp("/projects/p1");
    await screen.findByRole("heading", { name: "Acme launch" });
    await user.type(screen.getByRole("textbox", { name: "" }), "Plan the launch{Enter}");
    expect(await screen.findByText("Let's plan it.")).toBeInTheDocument();
    expect(calls.find((c) => c.path === "/chat/stream")?.body).toMatchObject({
      message: "Plan the launch",
      project_id: "p1",
    });
    await waitFor(() => expect(window.location.pathname).toBe("/"));
  });

  it("says which project a new chat belongs to before the first message", async () => {
    const user = userEvent.setup();
    mockApi();
    openApp("/projects/p1");
    await user.click(await screen.findByRole("button", { name: "New chat in this project" }));
    expect(await screen.findByText("Acme launch", { selector: "b" })).toBeInTheDocument();
    expect(screen.getByText(/follow its instructions/)).toBeInTheDocument();
  });
});

describe("chat actions", () => {
  it("moves a chat to a project from the list", async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({ "PATCH /sessions/s1": session({ project_id: "p1" }) });
    openApp("/projects");
    await screen.findByText("Trip planning");
    await user.click(screen.getByRole("button", { name: "Options for Trip planning" }));
    await user.click(await screen.findByRole("menuitem", { name: /Move to project/ }));
    const dialog = await screen.findByRole("dialog", { name: "Move to project" });
    await user.click(await within(dialog).findByRole("radio", { name: /Acme launch/ }));
    await user.click(within(dialog).getByRole("button", { name: "Move" }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === "PATCH" && c.path === "/sessions/s1")?.body).toEqual({
        project_id: "p1",
      }),
    );
    expect(await screen.findByText("Moved to Acme launch")).toBeInTheDocument();
  });

  it("renames a chat in place", async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({ "PATCH /sessions/s1": session({ title: "Spring trip" }) });
    openApp("/projects");
    await screen.findByText("Trip planning");
    await user.click(screen.getByRole("button", { name: "Options for Trip planning" }));
    await user.click(await screen.findByRole("menuitem", { name: "Rename" }));
    const field = await screen.findByRole("textbox", { name: "Chat name" });
    await user.clear(field);
    await user.type(field, "Spring trip{Enter}");
    await waitFor(() =>
      expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({ title: "Spring trip" }),
    );
  });

  it("shows the server's reason when a rename is refused", async () => {
    const user = userEvent.setup();
    mockApi({
      "PATCH /sessions/s1": () =>
        new Response(JSON.stringify({ detail: "This chat is replying right now" }), {
          status: 409,
        }),
    });
    openApp("/projects");
    await screen.findByText("Trip planning");
    await user.click(screen.getByRole("button", { name: "Options for Trip planning" }));
    await user.click(await screen.findByRole("menuitem", { name: "Rename" }));
    await user.type(await screen.findByRole("textbox", { name: "Chat name" }), " 2{Enter}");
    expect(await screen.findByText(/replying right now/)).toBeInTheDocument();
  });

  it("asks before deleting, then deletes", async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({ "DELETE /sessions/s1": { status: "deleted" } });
    openApp("/projects");
    await screen.findByText("Trip planning");
    await user.click(screen.getByRole("button", { name: "Options for Trip planning" }));
    await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
    expect(calls.some((c) => c.method === "DELETE")).toBe(false); // not yet
    const alert = await screen.findByRole("alert");
    await user.click(within(alert).getByRole("button", { name: "Delete" }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === "DELETE" && c.path === "/sessions/s1")).toBe(true),
    );
  });
});
