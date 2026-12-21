import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { mockApi, reply } from "@/test/mock-api";
import { openApp, resetAppBeforeEach } from "@/test/render-app";
import { groupTurnsForDisplay } from "@/features/chat/transform";
import { describeCall, isBrowserTool } from "@/features/browser/browser-util";
import type { Turn } from "@/lib/types";

resetAppBeforeEach();

const REF = {
  id: "0123456789abcdef0123.png",
  file_name: "shot.png",
  mime_type: "image/png",
  size: 68,
};

describe("attaching files", () => {
  it("uploads, shows a chip, sends the reference with the message, and draws the picture in your bubble", async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      "POST /files": REF,
      "POST /chat/stream": () => reply("I can see it.", "sess_att"),
    });
    openApp("/");
    const input = await screen.findByLabelText("Choose files to attach");
    await user.upload(
      input,
      new File([new Uint8Array([137, 80, 78, 71])], "shot.png", { type: "image/png" }),
    );
    expect(await screen.findByText("shot.png")).toBeInTheDocument();
    expect(calls.find((c) => c.path.startsWith("/files"))?.path).toContain("name=shot.png");

    await user.type(screen.getByRole("textbox", { name: "" }), "what is this?{Enter}");
    await screen.findByText("I can see it.");
    const body = calls.filter((c) => c.path === "/chat/stream")[0].body as Record<string, unknown>;
    expect(body.attachments).toEqual([{ id: REF.id, file_name: "shot.png" }]);
    const thumb = screen.getByRole("img", { name: "shot.png" });
    expect(thumb).toHaveAttribute("src", expect.stringContaining(`/files/${REF.id}`));
    expect(screen.queryByLabelText("Attached files")).not.toBeInTheDocument(); // the chips clear after sending
  });

  it("lets you remove an attached file before sending", async () => {
    const user = userEvent.setup();
    mockApi({ "POST /files": REF, "POST /chat/stream": () => reply("ok", "sess_att2") });
    openApp("/");
    const input = await screen.findByLabelText("Choose files to attach");
    await user.upload(input, new File(["x"], "a.png", { type: "image/png" }));
    await user.click(await screen.findByRole("button", { name: "Remove shot.png" }));
    await waitFor(() => expect(screen.queryByText("shot.png")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled(); // nothing to send
  });
});

describe("the computer tool in the chat", () => {
  it("is drawn as the live view and described in words", () => {
    expect(isBrowserTool("computer")).toBe(true);
    const call = (actions: unknown) => ({
      callId: "c",
      toolName: "computer",
      args: { actions },
      status: "success" as const,
    });
    expect(
      describeCall(
        call([
          { action: "click", ref: 4 },
          { action: "type", text: "x" },
          { action: "key", key: "Enter" },
        ]),
      ),
    ).toBe("Clicking, then Typing and Pressing Enter");
    expect(describeCall(call([{ action: "goto", url: "https://www.instagram.com/" }]))).toBe(
      "Opening instagram.com",
    );
    expect(describeCall(call([]))).toBe("Looking at the screen");
    expect(describeCall(call("junk"))).toBe("Looking at the screen");
  });

  it("does not draw the harness's screenshot messages or split the reply around them", () => {
    const text = (id: string, content: string, segId: string): Turn => ({
      id,
      role: "assistant",
      content,
      toolCalls: [],
      segments: [{ type: "text", id: segId, content }],
    });
    const turns: Turn[] = [
      { id: "u1", role: "user", content: "do it", toolCalls: [] },
      text("a1", "Opening ", "s1"),
      {
        id: "u2",
        role: "user",
        content: "[tool-output] This is the screen after your actions (1280x720)",
        toolCalls: [],
      },
      text("a2", "the page.", "s2"),
    ];
    const shown = groupTurnsForDisplay(turns);
    expect(shown.map((t) => t.role)).toEqual(["user", "assistant"]);
    expect(shown[1].segments).toHaveLength(1); // one continuous reply, not two bubbles
    expect(JSON.stringify(shown)).not.toContain("tool-output");
  });
});
