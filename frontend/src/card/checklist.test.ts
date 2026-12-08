import { describe, expect, it } from "vitest";
import { addItem, moveItem, removeItem, renameItem, setAllDone, setItemDone } from "./checklist";
import type { ChecklistItem } from "../shared/types";

const items = (...ids: string[]): ChecklistItem[] => ids.map((id) => ({ id, text: id, done: false }));
const ids = (list: ChecklistItem[]) => list.map((i) => i.id);

describe("checklist edits", () => {
  it("adds an open item at the end, with a fresh id by default", () => {
    expect(addItem(items("a"), "b", "b")).toEqual([...items("a"), { id: "b", text: "b", done: false }]);
    const [x, y] = [addItem([], "t"), addItem([], "t")];
    expect(x[0].id).not.toBe(y[0].id);
  });

  it("toggles, renames and removes only the given item", () => {
    const list = items("a", "b");
    expect(setItemDone(list, "b", true).map((i) => i.done)).toEqual([false, true]);
    expect(renameItem(list, "a", "A")[0]).toEqual({ id: "a", text: "A", done: false });
    expect(ids(removeItem(list, "a"))).toEqual(["b"]);
    expect(setItemDone(list, "zz", true)).toEqual(list);
  });

  it("sets every item's done state", () => {
    expect(setAllDone(items("a", "b"), true).every((i) => i.done)).toBe(true);
    expect(setAllDone([], true)).toEqual([]);
  });

  it("does not mutate its input", () => {
    const list = items("a", "b");
    setItemDone(list, "a", true);
    moveItem(list, "a", 1);
    expect(list).toEqual(items("a", "b"));
  });
});

describe("moveItem", () => {
  it("moves down and up", () => {
    expect(ids(moveItem(items("a", "b", "c"), "a", 2))).toEqual(["b", "c", "a"]);
    expect(ids(moveItem(items("a", "b", "c"), "c", 0))).toEqual(["c", "a", "b"]);
  });

  it("clamps out-of-range targets", () => {
    expect(ids(moveItem(items("a", "b"), "a", 99))).toEqual(["b", "a"]);
    expect(ids(moveItem(items("a", "b"), "b", -5))).toEqual(["b", "a"]);
  });

  it("returns the same list for an unknown id", () => {
    const list = items("a");
    expect(moveItem(list, "x", 0)).toBe(list);
  });
});
