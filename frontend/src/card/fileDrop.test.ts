import { describe, expect, it, vi } from "vitest";
import { createRoot } from "solid-js";
import { createFileDrop } from "./fileDrop";
import { isFileDrag } from "../shared/dragTypes";

const drag = (types: string[], files: File[] = []) => {
  const e = { dataTransfer: { types, files }, preventDefault: vi.fn(), stopPropagation: vi.fn() };
  return e as unknown as DragEvent & { preventDefault: ReturnType<typeof vi.fn> };
};

const mount = (ignore = (_e: DragEvent) => false) =>
  createRoot(() => {
    const onFiles = vi.fn();
    return { drop: createFileDrop({ ignore, onFiles }), onFiles };
  });

describe("createFileDrop", () => {
  it("shows while files hover, across child enter/leave pairs", () => {
    const { drop } = mount();
    drop.onDragEnter(drag(["Files"]));
    drop.onDragEnter(drag(["Files"]));
    drop.onDragLeave(drag(["Files"]));
    expect(drop.dragging()).toBe(true);
    drop.onDragLeave(drag(["Files"]));
    expect(drop.dragging()).toBe(false);
  });

  it("hands dropped files over and resets", () => {
    const { drop, onFiles } = mount();
    const file = new File(["x"], "a.txt");
    drop.onDragEnter(drag(["Files"]));
    drop.onDrop(drag(["Files"], [file]));
    expect(drop.dragging()).toBe(false);
    expect(onFiles).toHaveBeenCalledWith([file]);
    // The counter restarts: one leave after a fresh enter clears it.
    drop.onDragEnter(drag(["Files"]));
    drop.onDragLeave(drag(["Files"]));
    expect(drop.dragging()).toBe(false);
  });

  it("claims non-file drags without showing the overlay or uploading", () => {
    const { drop, onFiles } = mount();
    const e = drag(["text/plain"]);
    drop.onDragEnter(e);
    drop.onDrop(drag(["text/plain"]));
    expect(e.preventDefault).toHaveBeenCalled();
    expect(drop.dragging()).toBe(false);
    expect(onFiles).not.toHaveBeenCalled();
  });

  it("leaves ignored drags alone", () => {
    const { drop } = mount((e) => !isFileDrag(e));
    const e = drag(["application/card-id"]);
    drop.onDragOver(e);
    drop.onDragEnter(e);
    expect(e.preventDefault).not.toHaveBeenCalled();
    expect(drop.dragging()).toBe(false);
  });
});
