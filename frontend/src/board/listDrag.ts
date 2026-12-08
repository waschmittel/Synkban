import { listDropPosition } from "../positions";

const LIST_TYPE = "application/list-id";

/// Insert index for pointer `x` among side-by-side `boxes`: before the first
/// whose middle is right of `x`, else after the last.
export function dropIndex(boxes: { left: number; width: number }[], x: number): number {
  const i = boxes.findIndex((b) => x < b.left + b.width / 2);
  return i < 0 ? boxes.length : i;
}

/// The lists of `container` other than the dragged one, and where `x` falls among them.
function dropTarget(container: HTMLElement, x: number) {
  const lists = Array.from(container.querySelectorAll<HTMLElement>(".list:not(.list-dragging)"));
  return { lists, index: dropIndex(lists.map((el) => el.getBoundingClientRect()), x) };
}

/// `dragover` on the lists container: a placeholder marks where the list lands.
export function onListDragOver(e: DragEvent) {
  if (!e.dataTransfer?.types.includes(LIST_TYPE)) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = "move";
  const container = e.currentTarget as HTMLElement;
  const { lists, index } = dropTarget(container, e.clientX);
  let placeholder = document.querySelector(".list-drop-placeholder");
  if (!placeholder) {
    placeholder = document.createElement("div");
    placeholder.className = "list-drop-placeholder";
  }
  // Past the last list: still before the "Add list" control.
  container.insertBefore(placeholder, lists[index] ?? container.querySelector(".add-list-wrapper"));
}

/// `drop` on the lists container: the dropped list and its new position.
export function listDrop(e: DragEvent): { listId: string; position: number } | undefined {
  const listId = e.dataTransfer?.getData(LIST_TYPE);
  if (!listId) return;
  e.preventDefault();
  document.querySelectorAll(".list-drop-placeholder").forEach((el) => el.remove());
  const { lists, index } = dropTarget(e.currentTarget as HTMLElement, e.clientX);
  const positions = lists.map((el) => parseFloat(el.dataset.listPosition || "0"));
  return { listId, position: listDropPosition(positions, index) };
}
