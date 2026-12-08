import { describe, expect, it } from "vitest";
import { moveBefore, moveTo } from "./reorder";

describe("moveTo", () => {
  it("moves an item without touching the input", () => {
    const list = ["a", "b", "c"];
    expect(moveTo(list, 0, 2)).toEqual(["b", "c", "a"]);
    expect(moveTo(list, 2, 0)).toEqual(["c", "a", "b"]);
    expect(moveTo(list, 1, 1)).toEqual(list);
    expect(list).toEqual(["a", "b", "c"]);
  });
});

describe("moveBefore", () => {
  const list = ["a", "b", "c"].map((id) => ({ id }));
  const ids = (l: { id: string }[] | null) => l?.map((b) => b.id) ?? null;

  it("inserts before the target, or at the end", () => {
    expect(ids(moveBefore(list, "c", "a"))).toEqual(["c", "a", "b"]);
    expect(ids(moveBefore(list, "a", null))).toEqual(["b", "c", "a"]);
    expect(ids(moveBefore(list, "a", "gone"))).toEqual(["b", "c", "a"]);
  });

  it("is null when nothing changes or the item is unknown", () => {
    expect(moveBefore(list, "a", "b")).toBeNull();
    expect(moveBefore(list, "c", null)).toBeNull();
    expect(moveBefore(list, "x", "a")).toBeNull();
  });
});
