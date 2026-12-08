import { describe, expect, it } from "vitest";
import { gridStep } from "./gridNav";

describe("gridStep", () => {
  // 3 columns, 7 items:  0 1 2 / 3 4 5 / 6
  it("steps sideways and by rows", () => {
    expect(gridStep(4, "ArrowRight", 3, 7)).toBe(5);
    expect(gridStep(4, "ArrowLeft", 3, 7)).toBe(3);
    expect(gridStep(1, "ArrowDown", 3, 7)).toBe(4);
    expect(gridStep(4, "ArrowUp", 3, 7)).toBe(1);
  });

  it("clamps at the ends, including a short last row", () => {
    expect(gridStep(6, "ArrowRight", 3, 7)).toBe(6);
    expect(gridStep(0, "ArrowLeft", 3, 7)).toBe(0);
    expect(gridStep(5, "ArrowDown", 3, 7)).toBe(6);
    expect(gridStep(1, "ArrowUp", 3, 7)).toBe(0);
  });

  it("works for a single column and ignores other keys", () => {
    expect(gridStep(1, "ArrowDown", 1, 3)).toBe(2);
    expect(gridStep(1, "Enter", 3, 7)).toBeNull();
  });
});
