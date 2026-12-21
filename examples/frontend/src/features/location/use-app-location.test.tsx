import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { buildChatSearch, useAppLocation } from "./use-app-location";

const at = (url: string) =>
  renderHook(() => useAppLocation(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <MemoryRouter initialEntries={[url]}>{children}</MemoryRouter>
    ),
  }).result.current;

describe("buildChatSearch", () => {
  it("encodes a session, a group, or nothing — never both", () => {
    expect(buildChatSearch({ session: "s1" })).toBe("?c=s1");
    expect(buildChatSearch({ group: "g1" })).toBe("?g=g1");
    expect(buildChatSearch({ session: "s1", group: "g1" })).toBe("?g=g1");
    expect(buildChatSearch({})).toBe("");
    expect(buildChatSearch({ session: null })).toBe("");
  });
});

describe("useAppLocation", () => {
  it("reads a chat from ?c=", () => {
    expect(at("/?c=abc")).toMatchObject({
      view: "chat",
      sessionId: "abc",
      groupId: null,
      projectId: null,
    });
  });
  it("reads a group from ?g=", () => {
    expect(at("/?g=grp")).toMatchObject({ view: "chat", sessionId: null, groupId: "grp" });
  });
  it("reads the projects list and one project", () => {
    expect(at("/projects")).toMatchObject({ view: "projects", projectId: null, sessionId: null });
    expect(at("/projects/p_1")).toMatchObject({ view: "projects", projectId: "p_1" });
  });
  it("ignores chat params while on the projects view", () => {
    expect(at("/projects?c=abc").sessionId).toBeNull();
  });
});
