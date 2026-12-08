/// Visual floating controls for tables and matrices:
/// 1. A persistent `popover="manual"` toolbar (`.table-bar`) anchored to the
///    visible portion of the active table, staying open across repeated clicks
///    (move, insert, align, transpose, delete) and clamping to the editor
///    scrollport on tall or wide tables.
/// 2. Bottom (`+` row) and right (`+` column) edge strips (`popover="manual"`).
/// 3. A `(0, 0)` corner transpose button inside matrices (`Decoration.widget`).

import { Plugin, type Command, type EditorState } from "prosemirror-state";
import { Decoration, DecorationSet, type EditorView } from "prosemirror-view";
import { selectionCell } from "prosemirror-tables";
import { button, el, keepEditorFocus } from "./editorDom";
import { hidePopoverSafe, showPopoverSafe } from "../shared/floatingPopup";
import { onOverlayOpen } from "../shared/overlayLayers";
import { ICONS, svg } from "./tableIcons";
import {
  type Align,
  alignCenter,
  alignLeft,
  alignRight,
  appendColumnRight,
  appendRowBottom,
  cellContext,
  cellOffset,
  insertColumnLeft,
  insertColumnRight,
  insertRowAbove,
  insertRowBelow,
  isMatrix,
  moveColumnLeft,
  moveColumnRight,
  moveRowDown,
  moveRowUp,
  removeColumn,
  removeRow,
  removeTable,
  transposeMatrix,
} from "./tables";

interface BarItem {
  label: string;
  icon: string;
  group: number;
  danger?: boolean;
  /// Shown only for a matrix.
  matrixOnly?: boolean;
  active?: (state: EditorState) => boolean;
  command: Command;
}

/// Alignment of the active cell (matrix) or column (table); null for matrix headers.
function activeAlign(state: EditorState): Align | null {
  const ctx = cellContext(state);
  if (!ctx) return null;
  const { table, map, row, col } = ctx;
  if (isMatrix(table)) {
    if (row === 0 || col === 0) return null;
    return (table.nodeAt(cellOffset(map, row, col))?.attrs.align as Align | null) ?? "left";
  }
  return (table.nodeAt(cellOffset(map, 0, col))?.attrs.align as Align | null) ?? "left";
}

const alignActive = (target: Align) => (state: EditorState): boolean => activeAlign(state) === target;

const BAR_ITEMS: BarItem[] = [
  { label: "Move row up", icon: ICONS.moveUp, group: 0, command: moveRowUp },
  { label: "Move row down", icon: ICONS.moveDown, group: 0, command: moveRowDown },
  { label: "Move column left", icon: ICONS.moveLeft, group: 0, command: moveColumnLeft },
  { label: "Move column right", icon: ICONS.moveRight, group: 0, command: moveColumnRight },

  { label: "Insert row above", icon: ICONS.rowAbove, group: 1, command: insertRowAbove },
  { label: "Insert row below", icon: ICONS.rowBelow, group: 1, command: insertRowBelow },
  { label: "Insert column left", icon: ICONS.colLeft, group: 1, command: insertColumnLeft },
  { label: "Insert column right", icon: ICONS.colRight, group: 1, command: insertColumnRight },

  { label: "Align left", icon: ICONS.alignLeft, group: 2, active: alignActive("left"), command: alignLeft },
  { label: "Align center", icon: ICONS.alignCenter, group: 2, active: alignActive("center"), command: alignCenter },
  { label: "Align right", icon: ICONS.alignRight, group: 2, active: alignActive("right"), command: alignRight },

  { label: "Transpose matrix", icon: ICONS.transpose, group: 3, matrixOnly: true, command: transposeMatrix },

  { label: "Delete row", icon: ICONS.deleteRow, group: 4, danger: true, command: removeRow },
  { label: "Delete column", icon: ICONS.deleteColumn, group: 4, danger: true, command: removeColumn },
  { label: "Delete table", icon: ICONS.deleteTable, group: 4, danger: true, command: removeTable },
];

function findScrollContainer(element: HTMLElement): HTMLElement | null {
  let cur = element.parentElement;
  while (cur && cur !== document.body && cur !== document.documentElement) {
    const ov = getComputedStyle(cur).overflowY;
    if (ov === "auto" || ov === "scroll") return cur;
    cur = cur.parentElement;
  }
  return null;
}

interface Bounds {
  top: number;
  menubarBottom: number;
  bottom: number;
  left: number;
  right: number;
}

/// The viewport area the controls may use: the editor's scrollport, below the
/// editor's menu bar.
function visibleBounds(view: EditorView): Bounds {
  const margin = 8;
  let top = margin;
  let bottom = window.innerHeight - margin;
  let left = margin;
  let right = window.innerWidth - margin;

  const scroller = findScrollContainer(view.dom);
  if (scroller) {
    const sr = scroller.getBoundingClientRect();
    top = Math.max(top, sr.top + 4);
    bottom = Math.min(bottom, sr.bottom - 4);
    left = Math.max(left, sr.left + 4);
    right = Math.min(right, sr.right - 4);
  }

  let menubarBottom = top;
  const wrapper = view.dom.closest(".editor-wrapper");
  const menubar = wrapper?.querySelector(".ProseMirror-menubar");
  if (menubar) {
    const mr = menubar.getBoundingClientRect();
    if (mr.height > 0) menubarBottom = Math.max(top, mr.bottom + 2);
  }

  return { top, menubarBottom, bottom, left, right };
}

function activeTableElement(view: EditorView, tablePos: number): HTMLTableElement | null {
  const dom = view.nodeDOM(tablePos);
  if (dom instanceof HTMLTableElement) return dom;
  if (dom instanceof HTMLElement) return dom.querySelector("table");
  return null;
}

function activeCellElement(view: EditorView): HTMLElement | null {
  try {
    const $cell = selectionCell(view.state);
    if (!$cell) return null;
    const dom = view.nodeDOM($cell.pos);
    return dom instanceof HTMLElement ? dom : null;
  } catch {
    return null;
  }
}

/// A focus-keeping icon button that runs `run` on click.
function iconButton(className: string, label: string, icon: string, size: number, run: (e: MouseEvent) => void) {
  const btn = button(className);
  btn.title = label;
  btn.setAttribute("aria-label", label);
  btn.innerHTML = svg(icon, size);
  keepEditorFocus(btn);
  btn.addEventListener("click", run);
  return btn;
}

function makeEdgeButton(className: string, label: string, onClick: () => void): HTMLButtonElement {
  const btn = iconButton(`table-edge-add ${className}`, label, ICONS.plus, 12, onClick);
  btn.setAttribute("popover", "manual");
  return btn;
}

/// Transpose button in a matrix's `(0, 0)` corner.
function cornerTransposeWidget(state: EditorState): DecorationSet {
  const ctx = cellContext(state);
  if (!ctx || !isMatrix(ctx.table) || !ctx.table.firstChild?.firstChild) return DecorationSet.empty;
  // Inside `(0, 0)` cell's paragraph so `tr`/`td` structure stays intact;
  // positioned `position: absolute` in CSS so row 0 height never changes.
  const widgetPos = ctx.tablePos + 3;
  return DecorationSet.create(state.doc, [
    Decoration.widget(
      widgetPos,
      (view) => {
        const btn = iconButton("matrix-transpose-btn", "Transpose matrix", ICONS.transpose, 14, (e) => {
          e.preventDefault();
          e.stopPropagation();
          transposeMatrix(view.state, view.dispatch);
          view.focus();
        });
        btn.tabIndex = -1;
        btn.contentEditable = "false";
        return btn;
      },
      { side: -1, ignoreSelection: true },
    ),
  ]);
}

interface BarButton {
  item: BarItem;
  btn: HTMLButtonElement;
}

/// The toolbar with a divider between groups; `run` runs an item's command.
function renderBar(run: (command: Command) => void): { bar: HTMLDivElement; buttons: BarButton[]; matrixOnly: HTMLElement[] } {
  const bar = el("div", "table-bar");
  bar.setAttribute("popover", "manual");
  bar.setAttribute("role", "toolbar");
  bar.setAttribute("aria-label", "Table actions");

  const buttons: BarButton[] = [];
  const matrixOnly: HTMLElement[] = [];
  BAR_ITEMS.forEach((item, i) => {
    if (i > 0 && item.group !== BAR_ITEMS[i - 1].group) {
      const sep = el("span", "table-bar-sep");
      sep.setAttribute("aria-hidden", "true");
      bar.appendChild(sep);
      if (item.matrixOnly) matrixOnly.push(sep);
    }
    const className = item.danger ? "table-bar-btn table-bar-btn--danger" : "table-bar-btn";
    const btn = iconButton(className, item.label, item.icon, 15, () => run(item.command));
    bar.appendChild(btn);
    buttons.push({ item, btn });
    if (item.matrixOnly) matrixOnly.push(btn);
  });
  return { bar, buttons, matrixOnly };
}

function updateButtons(view: EditorView, buttons: BarButton[]) {
  for (const { item, btn } of buttons) {
    btn.disabled = !item.command(view.state, undefined, view);
    if (item.active) {
      const on = item.active(view.state);
      btn.classList.toggle("table-bar-btn--active", on);
      btn.setAttribute("aria-pressed", String(on));
    }
  }
}

/// Places the bar above the table, clamped to `[menubarBottom, tableRect.bottom
/// - barHeight]` so it never overlaps the menubar, becomes sticky immediately
/// at `menubarBottom` when scrolling down, and never jumps to the bottom of the
/// table or active cell. Centred on the table, or on the active cell when the
/// table is wider than the scrollport.
function positionBar(bar: HTMLElement, tableRect: DOMRect, cellRect: DOMRect, bounds: Bounds) {
  const barRect = bar.getBoundingClientRect();
  const gap = 6;
  const desiredTop = tableRect.top - barRect.height - gap;
  const maxTop = tableRect.bottom - barRect.height;
  const top = Math.min(maxTop, Math.max(bounds.menubarBottom, desiredTop));

  const anchorCenter =
    tableRect.width <= bounds.right - bounds.left
      ? (tableRect.left + tableRect.right) / 2
      : (cellRect.left + cellRect.right) / 2;
  const left = Math.max(bounds.left, Math.min(anchorCenter - barRect.width / 2, bounds.right - barRect.width));

  bar.style.top = `${Math.round(top)}px`;
  bar.style.left = `${Math.round(left)}px`;
}

/// The `+` tabs straddle the table's bottom/right border (so they never cover
/// the paragraph below) at the middle of its visible part; hidden when that
/// border is scrolled out of view or the table is too small for them.
function positionEdgeTabs(edgeRow: HTMLElement, edgeCol: HTMLElement, tableRect: DOMRect, bounds: Bounds) {
  const rowCenterX = (Math.max(bounds.left, tableRect.left) + Math.min(bounds.right, tableRect.right)) / 2;
  const rowTabTop = tableRect.bottom - 7;
  if (rowTabTop >= bounds.top && rowTabTop + 14 <= bounds.bottom && tableRect.right - tableRect.left >= 40) {
    showPopoverSafe(edgeRow);
    edgeRow.style.top = `${Math.round(rowTabTop)}px`;
    edgeRow.style.left = `${Math.round(rowCenterX - 18)}px`;
    edgeRow.style.width = "36px";
  } else {
    hidePopoverSafe(edgeRow);
  }

  const colCenterY = (Math.max(bounds.top, tableRect.top) + Math.min(bounds.bottom, tableRect.bottom)) / 2;
  const colTabLeft = tableRect.right - 7;
  if (colTabLeft >= bounds.left && colTabLeft + 14 <= bounds.right && tableRect.bottom - tableRect.top >= 32) {
    showPopoverSafe(edgeCol);
    edgeCol.style.top = `${Math.round(colCenterY - 16)}px`;
    edgeCol.style.left = `${Math.round(colTabLeft)}px`;
    edgeCol.style.height = "32px";
  } else {
    hidePopoverSafe(edgeCol);
  }
}

/// ProseMirror plugin providing the floating table toolbar, edge `+` strips,
/// and matrix `(0, 0)` corner transpose widget.
export function tableBarPlugin(): Plugin {
  return new Plugin({
    props: {
      decorations: cornerTransposeWidget,
    },

    view(editorView) {
      const container = editorView.dom.parentElement ?? document.body;

      // Every action keeps the bar open and in step with the new state.
      const run = (command: Command) => {
        command(editorView.state, editorView.dispatch, editorView);
        editorView.focus();
        sync();
      };
      const { bar, buttons, matrixOnly } = renderBar(run);
      const edgeRow = makeEdgeButton("table-edge-add--row", "Add row at bottom", () => run(appendRowBottom));
      const edgeCol = makeEdgeButton("table-edge-add--col", "Add column at right", () => run(appendColumnRight));
      const popovers: HTMLElement[] = [bar, edgeRow, edgeCol];

      const hideAll = () => popovers.forEach(hidePopoverSafe);

      const sync = () => {
        const ctx = editorView.dom.isConnected && editorView.hasFocus() ? cellContext(editorView.state) : null;
        const tableEl = ctx && activeTableElement(editorView, ctx.tablePos);
        const cellEl = ctx && activeCellElement(editorView);
        if (!ctx || !tableEl || !cellEl) return hideAll();

        const bounds = visibleBounds(editorView);
        const tableRect = tableEl.getBoundingClientRect();
        if (tableRect.width === 0 || tableRect.bottom <= bounds.top || tableRect.top >= bounds.bottom) {
          return hideAll();
        }

        const matrix = isMatrix(ctx.table);
        for (const node of matrixOnly) node.hidden = !matrix;
        updateButtons(editorView, buttons);

        for (const popover of popovers) {
          if (popover.parentElement !== container) container.appendChild(popover);
        }
        showPopoverSafe(bar);
        positionBar(bar, tableRect, cellEl.getBoundingClientRect(), bounds);
        positionEdgeTabs(edgeRow, edgeCol, tableRect, bounds);
      };

      const onBlur = () => {
        requestAnimationFrame(() => {
          if (!editorView.hasFocus()) hideAll();
        });
      };

      const releaseOverlay = onOverlayOpen((overlayEl) => {
        if (!popovers.includes(overlayEl)) hideAll();
      });

      let rafId = 0;
      const onScroll = () => {
        if (rafId) return;
        rafId = requestAnimationFrame(() => {
          rafId = 0;
          sync();
        });
      };

      editorView.dom.addEventListener("focus", sync);
      editorView.dom.addEventListener("blur", onBlur);
      window.addEventListener("resize", onScroll);
      window.addEventListener("scroll", onScroll, true);

      return {
        update() {
          sync();
        },
        destroy() {
          if (rafId) cancelAnimationFrame(rafId);
          releaseOverlay();
          editorView.dom.removeEventListener("focus", sync);
          editorView.dom.removeEventListener("blur", onBlur);
          window.removeEventListener("resize", onScroll);
          window.removeEventListener("scroll", onScroll, true);
          hideAll();
          popovers.forEach((popover) => popover.remove());
        },
      };
    },
  });
}
