// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from "vitest";
import { dropIndex, listDrop, onListDragOver } from "./listDrag";

const box = (left: number, width = 100) => ({ left, width });

describe("dropIndex", () => {
  it("is before the first list whose middle is right of the pointer", () => {
    const boxes = [box(0), box(100), box(200)];
    expect(dropIndex(boxes, 10)).toBe(0);
    expect(dropIndex(boxes, 49)).toBe(0);
    expect(dropIndex(boxes, 50)).toBe(1);
    expect(dropIndex(boxes, 149)).toBe(1);
    expect(dropIndex(boxes, 260)).toBe(3);
  });
  it("is 0 for no lists", () => {
    expect(dropIndex([], 10)).toBe(0);
  });
});

/// Lists at x = 0, 100, 200 (100 wide), the middle one being dragged.
function container() {
  document.body.innerHTML = `
    <div class="lists-container">
      <div class="list" data-list-id="a" data-list-position="1"></div>
      <div class="list list-dragging" data-list-id="b" data-list-position="2"></div>
      <div class="list" data-list-id="c" data-list-position="3"></div>
      <div class="add-list-wrapper"></div>
    </div>`;
  const el = document.querySelector<HTMLElement>(".lists-container")!;
  el.querySelectorAll<HTMLElement>(".list").forEach((l, i) => {
    l.getBoundingClientRect = () => ({ left: i * 100, width: 100 }) as DOMRect;
  });
  return el;
}

function dragEvent(type: string, el: HTMLElement, x: number, listId?: string) {
  const e = new Event(type, { cancelable: true }) as DragEvent;
  const data = { types: listId ? ["application/list-id"] : ["text/plain"], dropEffect: "none", getData: () => listId ?? "" };
  Object.defineProperties(e, {
    clientX: { value: x },
    currentTarget: { value: el },
    dataTransfer: { value: data },
  });
  return e;
}

const order = (el: HTMLElement) =>
  Array.from(el.children).map((c) => (c as HTMLElement).dataset.listId ?? c.className);

describe("list drag", () => {
  let el: HTMLElement;
  beforeEach(() => {
    el = container();
  });

  it("ignores drags that aren't lists", () => {
    const e = dragEvent("dragover", el, 10);
    onListDragOver(e);
    expect(e.defaultPrevented).toBe(false);
    expect(document.querySelector(".list-drop-placeholder")).toBeNull();
    expect(listDrop(dragEvent("drop", el, 10))).toBeUndefined();
  });

  it("moves one placeholder to where the list would land", () => {
    const e = dragEvent("dragover", el, 10, "b");
    onListDragOver(e);
    expect(e.defaultPrevented).toBe(true);
    expect(order(el)).toEqual(["list-drop-placeholder", "a", "b", "c", "add-list-wrapper"]);
    // Past the last list: before "Add list", and still a single placeholder.
    onListDragOver(dragEvent("dragover", el, 500, "b"));
    expect(order(el)).toEqual(["a", "b", "c", "list-drop-placeholder", "add-list-wrapper"]);
  });

  it("appends the placeholder when there is no add control", () => {
    el.querySelector(".add-list-wrapper")!.remove();
    onListDragOver(dragEvent("dragover", el, 500, "b"));
    expect(order(el).at(-1)).toBe("list-drop-placeholder");
  });

  it("drops between the other lists and clears the placeholder", () => {
    onListDragOver(dragEvent("dragover", el, 10, "b"));
    const e = dragEvent("drop", el, 10, "b");
    expect(listDrop(e)).toEqual({ listId: "b", position: 0.5 });
    expect(e.defaultPrevented).toBe(true);
    expect(document.querySelector(".list-drop-placeholder")).toBeNull();
    // Measured among the lists other than the dragged one (a at 0, c at 100).
    expect(listDrop(dragEvent("drop", el, 60, "b"))).toEqual({ listId: "b", position: 2 });
    expect(listDrop(dragEvent("drop", el, 500, "b"))).toEqual({ listId: "b", position: 4 });
  });
});
