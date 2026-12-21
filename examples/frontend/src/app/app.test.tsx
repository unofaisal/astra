import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { usePanels } from "@/features/panels/panel-store";
import { mockApi, project } from "@/test/mock-api";
import { openApp, setWide, resetAppBeforeEach } from "@/test/render-app";

resetAppBeforeEach();
afterEach(() => vi.unstubAllGlobals());
const open = openApp;

describe("home", () => {
  it("shows the navigation and panels filled with real data", async () => {
    mockApi();
    open();
    expect(screen.getByRole("tab", { name: "Chat" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: "Projects" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Search" })).toBeInTheDocument();
    const recent = await screen.findByRole("region", { name: "Recent chats" });
    expect(await within(recent).findByText("Trip planning")).toBeInTheDocument();
    expect(within(recent).getByText("Budget review")).toBeInTheDocument();
  });

  it("raises a question the person has to answer, and lets them dismiss it", async () => {
    const user = userEvent.setup();
    mockApi();
    open();
    const list = await screen.findByRole("list", { name: "Needs your attention" });
    expect(within(list).getByText("Budget review")).toBeInTheDocument();
    await user.click(within(list).getByRole("button", { name: /Dismiss/ }));
    await waitFor(() => expect(screen.queryByRole("list", { name: "Needs your attention" })).not.toBeInTheDocument());
  });

  it("hides the panels and shows the clock instead", async () => {
    const user = userEvent.setup();
    mockApi();
    open();
    await screen.findByRole("region", { name: "Recent chats" });
    await user.click(screen.getByRole("button", { name: "Hide panels" }));
    expect(screen.queryByRole("region", { name: "Recent chats" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("Date and time")).toBeInTheDocument();
    expect(usePanels.getState().open).toBe(false);
  });

  it("adds and removes panels", async () => {
    const user = userEvent.setup();
    mockApi();
    open();
    await screen.findByRole("region", { name: "Recent chats" });
    await user.click(screen.getByRole("button", { name: "Create a new panel" }));
    await user.click(await screen.findByRole("menuitem", { name: /Usage/ }));
    expect(await screen.findByRole("region", { name: /Usage, last 7 days/ })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Usage, last 7 days options/ }));
    await user.click(await screen.findByRole("menuitem", { name: /Remove panel/ }));
    await waitFor(() => expect(screen.queryByRole("region", { name: /Usage, last 7 days/ })).not.toBeInTheDocument());
  });

  it("shows the weather only after the person opts in", async () => {
    const user = userEvent.setup();
    mockApi({
      "GET /v1/forecast": {
        utc_offset_seconds: 3600,
        current: { temperature_2m: 10.4, apparent_temperature: 8.6, weather_code: 45, is_day: 1 },
        daily: { sunset: ["2026-11-15T16:58"] },
      },
      "GET /data/reverse-geocode-client": { city: "Zürich" },
    });
    const getCurrentPosition = vi.fn((ok: PositionCallback) =>
      ok({ coords: { latitude: 47.3769, longitude: 8.5417 } } as GeolocationPosition),
    );
    vi.stubGlobal("navigator", { ...navigator, geolocation: { getCurrentPosition } });
    open();

    const weather = await screen.findByRole("region", { name: "Weather" });
    expect(getCurrentPosition).not.toHaveBeenCalled(); // nothing is requested on its own
    await user.click(within(weather).getByRole("button", { name: "Share your location" }));
    expect(getCurrentPosition).toHaveBeenCalledOnce();
    expect(await screen.findByText("Fog")).toBeInTheDocument();
    expect(screen.getByText("10°C")).toBeInTheDocument();
    expect(await screen.findByRole("region", { name: "Zürich" })).toBeInTheDocument();
  });
});

describe("projects", () => {
  it("lists projects and chats, and opens a project with its chats and instructions", async () => {
    const user = userEvent.setup();
    mockApi();
    open("/projects");
    expect(await screen.findByText("Acme launch")).toBeInTheDocument();
    expect(await screen.findByText("Trip planning")).toBeInTheDocument(); // the chats section

    await user.click(screen.getByText("Acme launch"));
    expect(await screen.findByRole("heading", { name: "Acme launch" })).toBeInTheDocument();
    expect(await screen.findByText("Launch checklist")).toBeInTheDocument();
    expect(screen.getByText("Answer briefly.")).toBeInTheDocument();
    expect(window.location.pathname).toBe("/projects/p1");
  });

  it("creates a project: validates, sends the fields, and opens it", async () => {
    const user = userEvent.setup();
    const created = project({ project_id: "p9", name: "Hiring", description: "Q1 roles", instructions: "" });
    const { calls } = mockApi({
      "POST /projects": created,
      "GET /projects/p9": { ...created, sessions: [] },
    });
    open("/projects");
    await user.click(await screen.findByRole("button", { name: /New project/ }));
    const dialog = await screen.findByRole("dialog", { name: "New project" });
    const create = within(dialog).getByRole("button", { name: "Create project" });
    expect(create).toBeDisabled(); // a name is required

    await user.type(within(dialog).getByLabelText("Name"), "Hiring");
    await user.type(within(dialog).getByLabelText("Description"), "Q1 roles");
    await user.click(create);

    await waitFor(() => expect(window.location.pathname).toBe("/projects/p9"));
    const post = calls.find((c) => c.method === "POST" && c.path === "/projects");
    expect(post?.body).toMatchObject({ name: "Hiring", description: "Q1 roles" });
  });

  it("explains a failed load and offers a retry", async () => {
    const user = userEvent.setup();
    let fail = true;
    mockApi({
      "GET /projects": () => (fail ? new Response("{}", { status: 500 }) : [project()]),
    });
    open("/projects");
    expect(await screen.findByText(/Couldn't load projects/)).toBeInTheDocument();
    fail = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Acme launch")).toBeInTheDocument();
  });

  it("says so when a project doesn't exist", async () => {
    mockApi();
    open("/projects/nope");
    expect(await screen.findByText(/couldn't be opened/)).toBeInTheDocument();
  });
});

describe("search", () => {
  it("opens with Ctrl+K, highlights matches, and closes on Escape", async () => {
    const user = userEvent.setup();
    mockApi();
    open();
    await user.keyboard("{Control>}k{/Control}");
    const input = await screen.findByRole("combobox", { name: "Search" });
    await user.type(input, "budget");
    const results = await screen.findByRole("listbox", { name: "Results" });
    await waitFor(() => expect(within(results).getByText("Acme launch")).toBeInTheDocument());
    const marks = results.querySelectorAll("mark");
    expect(marks.length).toBeGreaterThan(0);
    expect([...marks].some((m) => m.textContent?.toLowerCase() === "budget")).toBe(true);

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("combobox", { name: "Search" })).not.toBeInTheDocument());
  });

  it("asks for a couple more letters instead of searching on one", async () => {
    const user = userEvent.setup();
    const { calls } = mockApi();
    open();
    await user.keyboard("{Control>}k{/Control}");
    await user.type(await screen.findByRole("combobox", { name: "Search" }), "b");
    expect(await screen.findByText(/at least 2 letters/)).toBeInTheDocument();
    expect(calls.some((c) => c.path.startsWith("/search"))).toBe(false);
  });

  it("opens a project from the results", async () => {
    const user = userEvent.setup();
    mockApi();
    open();
    await user.click(screen.getByRole("button", { name: "Search" }));
    await user.type(await screen.findByRole("combobox", { name: "Search" }), "launch");
    await user.click(await screen.findByRole("option", { name: /Acme launch/ }));
    await waitFor(() => expect(window.location.pathname).toBe("/projects/p1"));
  });
});

describe("account", () => {
  it("opens from the avatar, shows the current model, and walks into Usage and back", async () => {
    const user = userEvent.setup();
    mockApi();
    open();
    await user.click(screen.getByRole("button", { name: /Account/ }));
    const sheet = await screen.findByRole("dialog");
    expect(await within(sheet).findByText("openai · gpt-4o-mini")).toBeInTheDocument();

    await user.click(within(sheet).getByRole("button", { name: /Usage/ }));
    expect(await within(sheet).findByText("12k")).toBeInTheDocument(); // tokens in the window
    expect(within(sheet).getAllByText("$0.42").length).toBeGreaterThan(0); // the total, and the model row
    expect(within(sheet).getByText("gpt-4o-mini")).toBeInTheDocument();

    await user.keyboard("{Escape}"); // steps back to the list rather than closing
    expect(await within(sheet).findByRole("button", { name: /Appearance/ })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("reports whether the backend is reachable on the About screen", async () => {
    const user = userEvent.setup();
    mockApi();
    open();
    await user.click(screen.getByRole("button", { name: /Account/ }));
    await user.click(await screen.findByRole("button", { name: /About/ }));
    expect(await screen.findByText("Connected")).toBeInTheDocument();
    expect(screen.getByText("9.9.9")).toBeInTheDocument();
  });
});

describe("small screens", () => {
  it("puts the panels in a drawer behind the Home button", async () => {
    const user = userEvent.setup();
    setWide(false);
    mockApi();
    open();
    expect(screen.queryByRole("region", { name: "Recent chats" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show panels" }));
    expect(await screen.findByRole("region", { name: "Recent chats" })).toBeInTheDocument();
  });
});
