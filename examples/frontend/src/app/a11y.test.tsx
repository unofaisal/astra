import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { axe } from "vitest-axe";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mockApi, sessionDetail } from "@/test/mock-api";
import { openApp, resetAppBeforeEach } from "@/test/render-app";

resetAppBeforeEach();
afterEach(() => vi.unstubAllGlobals());

// jsdom has no layout engine, so colour contrast can't be computed here; everything else is checked.
const check = async (node: Element) => {
  const results = await axe(node, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
  // On failure, show what is wrong and where, not just "expected [Array(1)]".
  for (const v of results.violations) {
    console.error(`axe: ${v.id} — ${v.help}\n` + v.nodes.map((n) => `   ${n.html.slice(0, 160)}`).join("\n"));
  }
  return results;
};

describe("accessibility (axe)", () => {
  it("home screen has no violations", async () => {
    mockApi();
    const { container } = openApp("/");
    await screen.findByRole("region", { name: "Recent chats" });
    expect((await check(container)).violations).toEqual([]);
  });

  it("an open chat has no violations", async () => {
    mockApi({ "GET /sessions/s1": sessionDetail() });
    const { container } = openApp("/?c=s1");
    await screen.findByText("Lisbon is lovely in March.");
    expect((await check(container)).violations).toEqual([]);
  });

  it("projects list and project page have no violations", async () => {
    mockApi();
    const { container } = openApp("/projects");
    await screen.findByText("Acme launch");
    expect((await check(container)).violations).toEqual([]);
    await userEvent.setup().click(screen.getByText("Acme launch"));
    await screen.findByText("Launch checklist");
    expect((await check(container)).violations).toEqual([]);
  });

  it("the search overlay has no violations", async () => {
    const user = userEvent.setup();
    mockApi();
    openApp("/");
    await user.keyboard("{Control>}k{/Control}");
    await user.type(await screen.findByRole("combobox", { name: "Search" }), "budget");
    await screen.findByRole("listbox", { name: "Results" });
    await waitFor(() => expect(screen.getAllByRole("option").length).toBeGreaterThan(0));
    expect((await check(document.body)).violations).toEqual([]);
  });

  it("the account sheet and its screens have no violations", async () => {
    const user = userEvent.setup();
    mockApi();
    openApp("/");
    await user.click(screen.getByRole("button", { name: /Account/ }));
    await screen.findByRole("dialog");
    expect((await check(document.body)).violations).toEqual([]);
    await user.click(await screen.findByRole("button", { name: /Model & API/ }));
    await screen.findByLabelText("Provider");
    expect((await check(document.body)).violations).toEqual([]);
  });

  it("the new-project dialog has no violations", async () => {
    const user = userEvent.setup();
    mockApi();
    openApp("/projects");
    await user.click(await screen.findByRole("button", { name: /New project/ }));
    await screen.findByRole("dialog", { name: "New project" });
    expect((await check(document.body)).violations).toEqual([]);
  });
});
