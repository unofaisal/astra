import { describe, expect, it } from "vitest";
import { highlightPieces } from "./highlight";

const join = (ps: { text: string }[]) => ps.map((p) => p.text).join("");

describe("highlightPieces", () => {
  it("flags matches case-insensitively and keeps the original casing", () => {
    expect(highlightPieces("Quarterly PLANNING notes", "planning")).toEqual([
      { text: "Quarterly ", match: false },
      { text: "PLANNING", match: true },
      { text: " notes", match: false },
    ]);
  });

  it("matches several words in any order", () => {
    const p = highlightPieces("budget for the Q4 plan", "plan budget");
    expect(p.filter((x) => x.match).map((x) => x.text)).toEqual(["budget", "plan"]);
  });

  it("is lossless, whatever the query", () => {
    for (const q of ["", "  ", "a", "the plan", "(", "[x]", "a.b", "\\", "q4 q4"]) {
      expect(join(highlightPieces("the plan (Q4) a.b [x] \\ done", q))).toBe(
        "the plan (Q4) a.b [x] \\ done",
      );
    }
  });

  it("treats regex characters in the query literally", () => {
    const p = highlightPieces("cost (usd) is 1+1", "(usd)");
    expect(p.find((x) => x.match)?.text).toBe("(usd)");
    expect(highlightPieces("1+1", "+").some((x) => x.match)).toBe(true);
  });

  it("handles empty input and no match", () => {
    expect(highlightPieces("", "x")).toEqual([{ text: "", match: false }]);
    expect(highlightPieces("hello", "zzz")).toEqual([{ text: "hello", match: false }]);
    expect(highlightPieces("hello", "")).toEqual([{ text: "hello", match: false }]);
  });

  it("prefers the longest word so overlapping words highlight once", () => {
    const p = highlightPieces("planning", "plan planning");
    expect(p.filter((x) => x.match)).toEqual([{ text: "planning", match: true }]);
  });
});
