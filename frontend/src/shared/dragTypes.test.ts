import { describe, expect, it } from "vitest";
import { isCardDrag, isFileDrag } from "./dragTypes";

const drag = (types?: string[]) => ({ dataTransfer: types ? { types } : null }) as unknown as DragEvent;

describe("drag types", () => {
  it("tells card and file drags apart", () => {
    expect(isCardDrag(drag(["application/card-id", "text/plain"]))).toBe(true);
    expect(isFileDrag(drag(["application/card-id"]))).toBe(false);
    expect(isFileDrag(drag(["Files"]))).toBe(true);
    expect(isCardDrag(drag(["Files"]))).toBe(false);
  });

  it("is false without a DataTransfer", () => {
    expect(isCardDrag(drag())).toBe(false);
    expect(isFileDrag(drag())).toBe(false);
  });
});
