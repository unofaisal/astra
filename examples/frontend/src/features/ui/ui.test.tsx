import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { axe } from "vitest-axe";
import { ActionProvider, type ActionRunner } from "@/features/ui/actions";
import { FormHostProvider } from "@/features/ui/blocks";
import { CardView } from "@/features/ui/card";
import { FormView } from "@/features/ui/form";
import {
  initialValues,
  isVisible,
  splitSecrets,
  validateField,
  validateFields,
} from "@/features/ui/form-logic";
import { CARDS, UiGallery } from "@/features/ui/gallery";
import { PanelView } from "@/features/ui/panel";
import {
  safeUrl,
  sanitizeBlocks,
  sanitizeCard,
  sanitizeForm,
  sanitizePanel,
  type FormSpec,
} from "@/features/ui/spec";
import { niceMax, formatValue } from "@/features/ui/charts";
import { useUiState } from "@/features/ui/ui-state";

beforeEach(() => {
  localStorage.clear();
  useUiState.setState({ hidden: {}, resolved: {}, panelCollapsed: {} });
});

describe("sanitizing what a model sends", () => {
  it("drops unknown blocks, caps depth, and only allows https links and images", () => {
    expect(safeUrl("https://x.test/a.png")).toBe("https://x.test/a.png");
    for (const bad of [
      "http://x.test",
      "javascript:alert(1)",
      "data:image/png;base64,AA",
      "//x.test",
      "nope",
      5,
    ])
      expect(safeUrl(bad)).toBeUndefined();
    const blocks = sanitizeBlocks([
      { type: "script", src: "x" },
      { type: "text", text: "<img src=x onerror=alert(1)>" },
      {
        type: "list",
        items: [
          {
            title: "a",
            image: "http://insecure/x.png",
            actions: [{ label: "Go", href: "javascript:alert(1)", message: "hi" }],
          },
        ],
      },
      {
        type: "chart",
        kind: "bar",
        data: [
          { x: "a", y: "NaN" },
          { x: "b", y: 3 },
        ],
      },
    ]);
    expect(blocks.map((b) => b.type)).toEqual(["text", "list", "chart"]);
    const list = blocks[1] as Extract<(typeof blocks)[number], { type: "list" }>;
    expect(list.items[0].image).toBeUndefined();
    expect(list.items[0].actions?.[0].href).toBeUndefined();
    expect((blocks[2] as { data: unknown[] }).data).toHaveLength(1);
    let deep: unknown = { type: "divider" };
    for (let i = 0; i < 8; i++) deep = { type: "section", title: "s", blocks: [deep] };
    expect(
      JSON.stringify(sanitizeBlocks([deep])).match(/section/g)?.length ?? 0,
    ).toBeLessThanOrEqual(5);
  });

  it("never throws on junk and rejects empty specs", () => {
    for (const junk of [null, undefined, 5, "x", [], { blocks: "no" }]) {
      expect(sanitizeCard(junk)).toBeNull();
      expect(sanitizePanel(junk)).toBeNull();
      expect(sanitizeForm(junk)).toBeNull();
    }
    expect(sanitizeCard({ title: "ok" })?.tone).toBe("paper");
    expect(sanitizePanel({ title: "My panel" })?.id).toBe("my_panel");
  });
});

describe("form logic", () => {
  const spec: FormSpec = sanitizeForm({
    id: "f",
    fields: [
      { name: "kind", type: "select", label: "Kind", options: ["a", "b"], required: true },
      {
        name: "extra",
        type: "text",
        label: "Extra",
        required: true,
        showIf: { field: "kind", equals: "b" },
      },
      { name: "mail", type: "email", label: "Mail" },
      { name: "age", type: "number", label: "Age", validate: { min: 18, max: 99 } },
      {
        name: "code",
        type: "text",
        label: "Code",
        validate: { pattern: "^\\d{4}$", message: "Four digits." },
      },
      { name: "pw", type: "secret", label: "Password", secretName: "my_pw" },
    ],
  })!;
  const fields = spec.fields!;

  it("shows conditional fields only while their condition holds and validates only those", () => {
    const v = { ...initialValues(spec), kind: "a" };
    expect(isVisible(fields[1], v)).toBe(false);
    expect(validateFields(fields, v).extra).toBeUndefined();
    expect(validateFields(fields, { ...v, kind: "b" }).extra).toBe("This is required.");
    expect(validateFields(fields, { ...v, kind: "" }).kind).toBe("This is required.");
  });

  it("validates email, range and pattern with plain sentences", () => {
    const v = initialValues(spec);
    expect(validateField(fields[2], { ...v, mail: "nope" })).toMatch(/valid email/);
    expect(validateField(fields[2], { ...v, mail: "a@b.co" })).toBeNull();
    expect(validateField(fields[3], { ...v, age: "12" })).toBe("Must be at least 18.");
    expect(validateField(fields[3], { ...v, age: "abc" })).toBe("Enter a number.");
    expect(validateField(fields[4], { ...v, code: "12" })).toBe("Four digits.");
    expect(
      validateField({ ...fields[4], validate: { pattern: "([" } }, { ...v, code: "12" }),
    ).toBeNull(); // a bad pattern must not break the form
  });

  it("separates secrets from what the agent may see", () => {
    const { plain, secrets } = splitSecrets(spec, {
      ...initialValues(spec),
      kind: "a",
      mail: "a@b.co",
      pw: "hunter2",
    });
    expect(secrets).toEqual({ my_pw: "hunter2" });
    expect(JSON.stringify(plain)).not.toContain("hunter2");
    expect(plain.mail).toBe("a@b.co");
  });
});

describe("charts", () => {
  it("rounds the axis to a friendly ceiling and formats units", () => {
    expect([niceMax(4.3), niceMax(183), niceMax(0), niceMax(1200)]).toEqual([5, 200, 1, 2000]);
    expect(formatValue(1234, "$")).toBe("$1,234");
    expect(formatValue(4.25, "mi")).toBe("4.3 mi");
  });
});

const wrap = (ui: React.ReactNode, run: ActionRunner = async () => ({ ok: true })) =>
  render(<ActionProvider run={run}>{ui}</ActionProvider>);

describe("FormView", () => {
  const login: FormSpec = sanitizeForm({
    id: "l",
    title: "Sign in",
    submitLabel: "Login",
    fields: [
      { name: "email", type: "email", label: "Email", required: true },
      { name: "pw", type: "secret", label: "Password", required: true },
    ],
  })!;

  it("marks required fields, validates on blur and on submit, then shows success", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn(async () => ({ ok: true, message: "Signed in." }));
    wrap(<FormView spec={login} onSubmit={onSubmit} />);
    await user.click(screen.getByRole("button", { name: "Login" }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(await screen.findAllByRole("alert")).toHaveLength(2);
    expect(screen.getByLabelText(/Email/)).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText(/Email/)).toHaveFocus();

    await user.type(screen.getByLabelText(/Email/), "me@x.co");
    await user.type(screen.getByLabelText(/Password/), "hunter2");
    expect(screen.getByLabelText(/Password/)).toHaveAttribute("type", "password");
    await user.click(screen.getByRole("button", { name: "Show" }));
    expect(screen.getByLabelText(/Password/)).toHaveAttribute("type", "text");
    await user.click(screen.getByRole("button", { name: "Login" }));
    expect(await screen.findByText("Signed in.")).toBeInTheDocument();
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ email: "me@x.co", pw: "hunter2" }),
      {},
    );
  });

  it("keeps the answers and offers a retry when sending fails", async () => {
    const user = userEvent.setup();
    const onSubmit = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, message: "Server said no." })
      .mockResolvedValueOnce({ ok: true });
    wrap(<FormView spec={login} onSubmit={onSubmit} />);
    await user.type(screen.getByLabelText(/Email/), "me@x.co");
    await user.type(screen.getByLabelText(/Password/), "pw");
    await user.click(screen.getByRole("button", { name: "Login" }));
    expect(await screen.findByText("Server said no.")).toBeInTheDocument();
    expect(screen.getByLabelText(/Email/)).toHaveValue("me@x.co");
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(2));
  });

  it("walks through steps, reviews (secrets masked) and confirms before the final send", async () => {
    const user = userEvent.setup();
    const spec = sanitizeForm({
      id: "t",
      submitLabel: "Send",
      confirm: { title: "Send now?", confirmLabel: "Yes, send" },
      steps: [
        { title: "Who", fields: [{ name: "name", type: "text", label: "Name", required: true }] },
        {
          title: "Access",
          fields: [
            { name: "pw", type: "secret", label: "Password" },
            { name: "kind", type: "segmented", label: "Kind", options: ["one", "two"] },
            {
              name: "co",
              type: "text",
              label: "Company",
              showIf: { field: "kind", equals: "two" },
            },
          ],
        },
      ],
    })!;
    const onSubmit = vi.fn(async () => ({ ok: true, message: "All sent." }));
    wrap(<FormView spec={spec} onSubmit={onSubmit} />);
    await user.click(screen.getByRole("button", { name: "Next" }));
    expect(await screen.findByText("This is required.")).toBeInTheDocument();
    await user.type(screen.getByLabelText(/Name/), "Ada");
    await user.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.queryByLabelText(/Company/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: "two" }));
    expect(screen.getByLabelText(/Company/)).toBeInTheDocument(); // conditional field appears
    await user.type(screen.getByLabelText(/Password/), "topsecret");
    await user.click(screen.getByRole("button", { name: "Review" }));
    expect(screen.getByText("Ada")).toBeInTheDocument();
    expect(screen.getByText("••••••••")).toBeInTheDocument();
    expect(screen.queryByText("topsecret")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(onSubmit).not.toHaveBeenCalled(); // asks first
    await user.click(await screen.findByRole("button", { name: "Yes, send" }));
    expect(await screen.findByText("All sent.")).toBeInTheDocument();
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });
});

describe("CardView", () => {
  const approval = CARDS.find((c) => c.id === "g-flight")!;

  it("asks before a sensitive action, runs it, and remembers that it was answered", async () => {
    const user = userEvent.setup();
    const run = vi.fn(async () => ({ ok: true }));
    wrap(<CardView spec={approval} />, run);
    await user.click(screen.getByRole("button", { name: /Book Flight/ }));
    expect(run).not.toHaveBeenCalled();
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Book this flight?")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Book Flight" }));
    await waitFor(() =>
      expect(run).toHaveBeenCalledWith(
        expect.objectContaining({ id: "book", message: "Approved: book the flight." }),
      ),
    );
    expect(await screen.findByText("Book Flight $412.00 ✓")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Book Flight/ })).not.toBeInTheDocument();
  });

  it("shows a failed action and lets the person try again", async () => {
    const user = userEvent.setup();
    const run = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, message: "Agent busy" })
      .mockResolvedValueOnce({ ok: true });
    wrap(
      <CardView spec={{ title: "Do it", actions: [{ id: "a", label: "Go", message: "go" }] }} />,
      run,
    );
    await user.click(screen.getByRole("button", { name: "Go" }));
    const retry = await screen.findByRole("button", { name: "Try again" });
    await user.click(retry);
    await waitFor(() => expect(run).toHaveBeenCalledTimes(2));
  });

  it("can be dismissed, and stays dismissed", async () => {
    const user = userEvent.setup();
    const { unmount } = wrap(
      <CardView spec={{ id: "n1", kind: "notification", title: "Hello", dismissible: true }} />,
    );
    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(screen.queryByText("Hello")).not.toBeInTheDocument());
    expect(useUiState.getState().hidden.n1).toBe("dismissed");
    unmount();
    wrap(<CardView spec={{ id: "n1", kind: "notification", title: "Hello", dismissible: true }} />);
    expect(screen.queryByText("Hello")).not.toBeInTheDocument();
  });

  it("folds long content and expands it with a button", async () => {
    const user = userEvent.setup();
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
      configurable: true,
      get: () => 400,
    });
    wrap(
      <CardView
        spec={{
          id: "d",
          title: "Digest",
          collapsedHeight: 90,
          blocks: [{ type: "text", text: "long" }],
        }}
      />,
    );
    const toggle = await screen.findByRole("button", { name: "Expand Digest" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await user.click(toggle);
    expect(screen.getByRole("button", { name: "Collapse Digest" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    // @ts-expect-error restoring jsdom's default
    delete HTMLElement.prototype.scrollHeight;
  });

  it("renders every block type from the gallery without errors", () => {
    const { container } = wrap(
      <>
        {CARDS.map((c) => (
          <CardView key={c.id} spec={c} />
        ))}
      </>,
    );
    expect(container.querySelectorAll("article")).toHaveLength(CARDS.length);
    expect(screen.getByRole("table", { name: "" })).toBeInTheDocument();
    expect(screen.getAllByRole("progressbar").length).toBeGreaterThan(0);
  });
});

describe("PanelView", () => {
  it("refreshes through the host, shows loading, and reports a failure with a retry", async () => {
    const user = userEvent.setup();
    const onRefresh = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, message: "Offline" })
      .mockResolvedValueOnce({ ok: true });
    render(
      <ActionProvider run={async () => ({ ok: true })}>
        <PanelView
          spec={{
            id: "p",
            title: "Digest",
            refresh: "refresh",
            blocks: [{ type: "text", text: "hi" }],
          }}
          onRefresh={onRefresh}
        />
      </ActionProvider>,
    );
    await user.click(screen.getByRole("button", { name: "Refresh Digest" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Offline");
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(onRefresh).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });

  it("collapses (and remembers), maximises, and shows empty and loading states", async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <ActionProvider run={async () => ({ ok: true })}>
        <PanelView spec={{ id: "p2", title: "Saved", empty: "Nothing saved." }} />
      </ActionProvider>,
    );
    expect(screen.getByText("Nothing saved.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Collapse Saved" }));
    expect(useUiState.getState().panelCollapsed.p2).toBe(true);
    expect(screen.getByRole("button", { name: "Expand Saved" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    await user.click(screen.getByRole("button", { name: "Expand Saved" }));
    await user.click(screen.getByRole("button", { name: "Maximise Saved" }));
    expect(await screen.findByRole("dialog", { name: "Saved" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    rerender(
      <ActionProvider run={async () => ({ ok: true })}>
        <PanelView spec={{ id: "p2", title: "Saved", loading: true }} />
      </ActionProvider>,
    );
    expect(document.querySelector(".animate-pulse")).toBeTruthy();
  });

  it("sends its settings form to the agent", async () => {
    const user = userEvent.setup();
    const run = vi.fn(async () => ({ ok: true }));
    render(
      <ActionProvider run={run}>
        <PanelView
          spec={{
            id: "s",
            title: "Budget",
            blocks: [{ type: "text", text: "x" }],
            settings: sanitizeForm({
              id: "s",
              fields: [{ name: "limit", type: "number", label: "Limit", default: 100 }],
              submitLabel: "Save",
            })!,
          }}
        />
      </ActionProvider>,
    );
    await user.click(screen.getByRole("button", { name: "Budget options" }));
    await user.click(await screen.findByRole("menuitem", { name: /Settings/ }));
    await user.click(await screen.findByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(run).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining('"limit":"100"') }),
      ),
    );
  });
});

describe("accessibility", () => {
  it("the gallery has no axe violations", async () => {
    const { container } = render(<UiGallery />);
    await act(async () => {});
    const results = await axe(container, {
      rules: { "color-contrast": { enabled: false }, region: { enabled: false } },
    });
    expect(results.violations.map((v) => `${v.id}: ${v.nodes[0]?.html?.slice(0, 120)}`)).toEqual(
      [],
    );
  });

  it("inline forms in the host get their answers through FormHostProvider", async () => {
    const user = userEvent.setup();
    const submit = vi.fn(async () => ({ ok: true, message: "Thanks." }));
    render(
      <ActionProvider run={async () => ({ ok: true })}>
        <FormHostProvider value={() => submit}>
          <CardView
            spec={{
              id: "fc",
              title: "Ask",
              blocks: [
                {
                  type: "form",
                  form: sanitizeForm({
                    id: "q",
                    fields: [{ name: "a", type: "text", label: "A" }],
                  })!,
                },
              ],
            }}
          />
        </FormHostProvider>
      </ActionProvider>,
    );
    await user.type(screen.getByLabelText("A"), "yes");
    await user.click(screen.getByRole("button", { name: "Submit" }));
    expect(await screen.findByText("Thanks.")).toBeInTheDocument();
    expect(submit).toHaveBeenCalledWith({ a: "yes" }, {});
  });
});

describe("site icons", () => {
  it("shows a site's own icon, falls back to its letter, and stacks icons from several sites", async () => {
    const { SpecIcon, IconStack } = await import("@/features/ui/icons");
    const { sanitizeIcon } = await import("@/features/ui/spec");
    expect(sanitizeIcon("site:youtube.com")).toBe("site:youtube.com");
    expect(sanitizeIcon("site:YouTube.COM")).toBe("site:youtube.com");
    for (const bad of [
      "site:",
      "site:nodot",
      "site:a b.com",
      "http://x.test/i.png",
      "x".repeat(40),
    ])
      expect(sanitizeIcon(bad)).toBeUndefined();
    const { container } = render(
      <>
        <SpecIcon name="site:youtube.com" />
        <IconStack icons={["site:youtube.com", "site:instagram.com", "🎵"]} />
      </>,
    );
    const imgs = container.querySelectorAll("img");
    expect(imgs[0].getAttribute("src")).toContain("domain=youtube.com");
    expect(screen.getByRole("img", { name: "3 sources" })).toBeInTheDocument();
    act(() => {
      imgs[0].dispatchEvent(new Event("error"));
    });
    await waitFor(() => expect(screen.getAllByText("y").length).toBeGreaterThan(0)); // letter fallback
  });

  it("turns a tool's JSON error into a sentence", async () => {
    const { friendlyError } = await import("@/features/browser/browser-util");
    expect(
      friendlyError(
        '{"error": "Page.goto: Timeout 30000ms exceeded.", "error_type": "timeout", "hint": "x"}',
      ),
    ).toBe("The page took too long to load (over 30s)");
    expect(friendlyError('{"error": "No element with ref e9."}')).toBe("No element with ref e9.");
    expect(friendlyError("plain text")).toBe("plain text");
    expect(friendlyError(undefined)).toBe("That step failed");
  });
});
