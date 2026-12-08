import { createSignal } from "solid-js";
import { isFileDrag } from "../shared/dragTypes";

/// Drag & drop of files onto a whole surface (the card detail). `dragging`
/// drives the "Drop files to attach" overlay; enter/leave are counted because
/// they also fire for every child the pointer crosses.
export function createFileDrop(o: {
  /// Drags the surface leaves alone (they keep their default and bubble on).
  ignore: (e: DragEvent) => boolean;
  onFiles: (files: File[]) => void;
}) {
  const [dragging, setDragging] = createSignal(false);
  let depth = 0;
  /// Claims the event unless ignored; false when it isn't ours.
  const claim = (e: DragEvent) => {
    if (o.ignore(e)) return false;
    e.preventDefault();
    e.stopPropagation();
    return true;
  };
  const reset = () => {
    depth = 0;
    setDragging(false);
  };
  return {
    dragging,
    onDragEnter: (e: DragEvent) => {
      if (!claim(e)) return;
      depth++;
      if (isFileDrag(e)) setDragging(true);
    },
    onDragOver: (e: DragEvent) => void claim(e),
    onDragLeave: (e: DragEvent) => {
      if (!claim(e)) return;
      depth--;
      if (depth <= 0) reset();
    },
    onDrop: (e: DragEvent) => {
      if (!claim(e)) return;
      reset();
      const files = e.dataTransfer?.files;
      if (files?.length) o.onFiles(Array.from(files));
    },
  };
}
