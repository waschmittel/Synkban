import { describe, expect, it } from "vitest";
import { hiddenEdges } from "./scrollEdges";

describe("hiddenEdges", () => {
  it("nothing hidden when the content fits", () => {
    expect(hiddenEdges(0, 300, 300)).toEqual({ start: false, end: false });
    expect(hiddenEdges(0, 200, 300)).toEqual({ start: false, end: false });
  });

  it("only the end at the start", () => {
    expect(hiddenEdges(0, 600, 300)).toEqual({ start: false, end: true });
  });

  it("both in the middle", () => {
    expect(hiddenEdges(150, 600, 300)).toEqual({ start: true, end: true });
  });

  it("only the start at the end", () => {
    expect(hiddenEdges(300, 600, 300)).toEqual({ start: true, end: false });
  });

  it("tolerates sub-pixel positions at both ends", () => {
    expect(hiddenEdges(0.6, 600, 300)).toEqual({ start: false, end: true });
    expect(hiddenEdges(299.4, 600, 300)).toEqual({ start: true, end: false });
  });
});
