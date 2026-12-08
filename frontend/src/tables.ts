/// Simple-table and matrix support for the card description editor: schema
/// nodes, commands, the keyboard map and the header/corner invariants.
///
/// Deliberately simple tables: cells hold paragraphs only (no lists, so Tab
/// keeps one meaning inside a table), the first row is always the header row,
/// and there is no merging or column resizing. A matrix (`attrs.matrix`) also
/// keeps the top-left corner cell empty/uneditable, makes the first column a
/// header column, aligns body cells individually, and can be transposed. The
/// menus that expose these commands live in `editorMenu.ts` and `tableBar.ts`.

import type { Node as PmNode, NodeSpec, Schema } from "prosemirror-model";
import {
  type Command,
  EditorState,
  Plugin,
  Selection,
  TextSelection,
  type Transaction,
} from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { GapCursor } from "prosemirror-gapcursor";
import { keymap } from "prosemirror-keymap";
import { isValidGapCursor } from "./blockEscape";
import {
  CellSelection,
  TableMap,
  type TableRect,
  addColumnAfter,
  addColumnBefore,
  addRowAfter,
  addRowBefore,
  deleteColumn,
  deleteRow,
  deleteTable,
  goToNextCell,
  isInTable,
  moveTableColumn,
  moveTableRow,
  selectedRect,
  selectionCell,
  tableEditing,
  tableNodeTypes,
  tableNodes,
} from "prosemirror-tables";

export type Align = "left" | "center" | "right";

/// Column alignment lives on every cell (so it renders and survives moves) but
/// the header cell of the column is the source of truth: `headerRowPlugin`
/// copies it to the body cells after every edit, which is how rows added later
/// pick it up. Header cells always *render* centred (CSS), whatever they store.
const baseTableNodes = tableNodes({
  tableGroup: "block",
  cellContent: "paragraph+",
  cellAttributes: {
    align: {
      default: null,
      getFromDOM(dom) {
        const a = (dom as HTMLElement).style.textAlign;
        return a === "left" || a === "center" || a === "right" ? a : null;
      },
      setDOMAttr(value, attrs) {
        if (value) attrs.style = `${attrs.style ? attrs.style + ";" : ""}text-align: ${value}`;
      },
    },
  },
});

/// Node specs to append to the editor schema. `paragraph+` cells keep pasted
/// multi-paragraph content valid; Enter never creates a second paragraph in a
/// cell (see `enterInTable`), Shift+Enter inserts a line break instead.
export const tableNodeSpecs = {
  ...baseTableNodes,
  table: {
    ...baseTableNodes.table,
    attrs: { matrix: { default: false } },
    parseDOM: [
      {
        tag: "table",
        getAttrs: (dom) => ({
          matrix: typeof dom !== "string" && (dom as HTMLElement).hasAttribute("data-matrix"),
        }),
      },
    ],
    toDOM(node) {
      return ["table", node.attrs.matrix ? { "data-matrix": "" } : {}, ["tbody", 0]];
    },
  } as NodeSpec,
};

export const isMatrix = (table: PmNode): boolean => !!table.attrs.matrix;

/// Offset of the cell at (`row`, `col`) from the start of the table's content.
export const cellOffset = (map: TableMap, row: number, col: number): number => map.map[row * map.width + col];

/// Document position of the cell at (`row`, `col`) of the table at `tablePos`.
const cellPos = (tablePos: number, map: TableMap, row: number, col: number): number =>
  tablePos + 1 + cellOffset(map, row, col);

/// The first column holding data: 1 in a matrix (column 0 holds its row
/// headers, and row 0 starts with the empty corner), else 0.
const firstDataCol = (table: PmNode, map: TableMap): number => (isMatrix(table) && map.width > 1 ? 1 : 0);

export const DEFAULT_ROWS = 3;
export const DEFAULT_COLS = 3;

export function createTable(schema: Schema, rows = DEFAULT_ROWS, cols = DEFAULT_COLS): PmNode {
  const t = tableNodeTypes(schema);
  const row = (header: boolean) =>
    t.row.create(
      null,
      Array.from({ length: cols }, () => (header ? t.header_cell : t.cell).createAndFill()!),
    );
  return t.table.create(null, [row(true), ...Array.from({ length: rows - 1 }, () => row(false))]);
}

export function createMatrix(schema: Schema, rows = DEFAULT_ROWS, cols = DEFAULT_COLS): PmNode {
  const t = tableNodeTypes(schema);
  const row0 = t.row.create(null, [
    t.cell.createAndFill()!,
    ...Array.from({ length: cols - 1 }, () => t.header_cell.createAndFill()!),
  ]);
  const bodyRow = () =>
    t.row.create(null, [
      t.header_cell.createAndFill()!,
      ...Array.from({ length: cols - 1 }, () => t.cell.createAndFill()!),
    ]);
  return t.table.create({ matrix: true }, [row0, ...Array.from({ length: rows - 1 }, bodyRow)]);
}

/// Position context of the cell the selection is in, or null outside a table.
interface CellContext {
  tablePos: number;
  table: PmNode;
  map: TableMap;
  row: number;
  col: number;
}

export function cellContext(state: Pick<EditorState, "selection">): CellContext | null {
  if (!isInTable(state as EditorState)) return null;
  const $cell = selectionCell(state as EditorState);
  if (!$cell) return null;
  const table = $cell.node(-1);
  const map = TableMap.get(table);
  const rect = map.findCell($cell.pos - $cell.start(-1));
  return { tablePos: $cell.before(-1), table, map, row: rect.top, col: rect.left };
}

/// Selects the whole content of the cell starting at `cellPos` (spreadsheet-
/// style: typing replaces it).
function selectCell(tr: Transaction, cellPos: number): Transaction {
  const cell = tr.doc.nodeAt(cellPos)!;
  return tr.setSelection(
    TextSelection.between(tr.doc.resolve(cellPos + 1), tr.doc.resolve(cellPos + cell.nodeSize - 1)),
  );
}

/// Inserts a table/matrix at the cursor: replaces an empty top-level paragraph,
/// otherwise goes after the current block. Always leaves a paragraph after it
/// so the cursor can get out, and selects the first editable header cell.
function insertTableNode(create: (schema: Schema) => PmNode): Command {
  return (state, dispatch) => {
    if (isInTable(state)) return false;
    const { $from } = state.selection;
    const replaceEmpty = $from.depth === 1 && $from.parent.isTextblock && $from.parent.content.size === 0;
    const tablePos = replaceEmpty ? $from.before() : $from.parent.isTextblock ? $from.after() : $from.pos;
    const $pos = state.doc.resolve(tablePos);
    const index = $pos.index();
    if (!$pos.parent.canReplaceWith(index, replaceEmpty ? index + 1 : index, state.schema.nodes.table)) {
      return false;
    }
    if (dispatch) {
      const table = create(state.schema);
      const tr = state.tr;
      if (replaceEmpty) tr.replaceWith(tablePos, $from.after(), table);
      else tr.insert(tablePos, table);
      const end = tablePos + table.nodeSize;
      const $end = tr.doc.resolve(end);
      if (!$end.nodeAfter) tr.insert(end, state.schema.nodes.paragraph.create());
      const map = TableMap.get(table);
      selectCell(tr, cellPos(tablePos, map, 0, firstDataCol(table, map)));
      dispatch(tr.scrollIntoView());
    }
    return true;
  };
}

export const insertTable: Command = insertTableNode(createTable);
export const insertMatrix: Command = insertTableNode(createMatrix);

/// No inserting above the header row (or left of a matrix's header column).
export const insertRowAbove: Command = (state, dispatch) =>
  isInTable(state) && selectedRect(state).top > 0 && addRowBefore(state, dispatch);
export const insertRowBelow: Command = addRowAfter;
export const insertColumnLeft: Command = (state, dispatch) => {
  if (!isInTable(state)) return false;
  const rect = selectedRect(state);
  return (!isMatrix(rect.table) || rect.left > 0) && addColumnBefore(state, dispatch);
};
export const insertColumnRight: Command = addColumnAfter;
export const removeRow: Command = (state, dispatch) => {
  if (!isInTable(state)) return false;
  const rect = selectedRect(state);
  if (isMatrix(rect.table) && rect.bottom - rect.top >= rect.map.height - 1) return false;
  return deleteRow(state, dispatch);
};
export const removeColumn: Command = (state, dispatch) => {
  if (!isInTable(state)) return false;
  const rect = selectedRect(state);
  if (isMatrix(rect.table) && rect.right - rect.left >= rect.map.width - 1) return false;
  return deleteColumn(state, dispatch);
};
export const removeTable: Command = deleteTable;

/// Runs `add` (a row/column command) as if the cell at (`row`, `col`) were
/// selected, then selects the cell at `to` in the grown table.
function growFrom(
  state: EditorState,
  dispatch: (tr: Transaction) => void,
  { tablePos, map }: CellContext,
  [row, col]: [number, number],
  add: Command,
  to: [number, number],
): boolean {
  const s = state.apply(selectCell(state.tr, cellPos(tablePos, map, row, col)));
  return add(s, (tr) => {
    const newMap = TableMap.get(tr.doc.nodeAt(tablePos)!);
    dispatch(selectCell(tr, cellPos(tablePos, newMap, ...to)).scrollIntoView());
  });
}

/// Appends a row at the bottom of the active table and selects its first
/// editable cell (column 1 in a matrix, column 0 in a table).
export const appendRowBottom: Command = (state, dispatch) => {
  const ctx = cellContext(state);
  if (!ctx) return false;
  if (!dispatch) return true;
  const lastRow = ctx.map.height - 1;
  const col = firstDataCol(ctx.table, ctx.map);
  return growFrom(state, dispatch, ctx, [lastRow, col], addRowAfter, [lastRow + 1, col]);
};

/// Appends a column at the right edge of the active table and selects the
/// new cell on the current row.
export const appendColumnRight: Command = (state, dispatch) => {
  const ctx = cellContext(state);
  if (!ctx) return false;
  if (!dispatch) return true;
  const lastCol = ctx.map.width - 1;
  return growFrom(state, dispatch, ctx, [ctx.row, lastCol], addColumnAfter, [ctx.row, lastCol + 1]);
};

/// Positions of the cells an alignment change sets: the header cells of the
/// selected columns in a table, the selected body cells in a matrix.
function alignTargets(rect: TableRect): number[] {
  const at = (row: number, col: number) => rect.tableStart + cellOffset(rect.map, row, col);
  const targets: number[] = [];
  if (isMatrix(rect.table)) {
    for (let r = Math.max(1, rect.top); r < rect.bottom; r++) {
      for (let c = Math.max(1, rect.left); c < rect.right; c++) targets.push(at(r, c));
    }
  } else {
    for (let c = rect.left; c < rect.right; c++) targets.push(at(0, c));
  }
  return targets;
}

/// In a normal table, aligns every selected column (header cell is the source
/// of truth). In a matrix, headers stay centered and each body cell carries
/// its own alignment.
function alignCells(align: Align): Command {
  return (state, dispatch) => {
    if (!isInTable(state)) return false;
    const rect = selectedRect(state);
    if (isMatrix(rect.table) && (rect.bottom <= 1 || rect.right <= 1)) return false;
    if (dispatch) {
      const tr = state.tr;
      for (const pos of alignTargets(rect)) {
        tr.setNodeMarkup(pos, undefined, { ...state.doc.nodeAt(pos)!.attrs, align });
      }
      dispatch(tr);
    }
    return true;
  };
}
export const alignLeft = alignCells("left");
export const alignCenter = alignCells("center");
export const alignRight = alignCells("right");

/// The matrix with rows and columns swapped: headers trade places, the corner
/// stays a plain cell, body cells keep their own alignment.
function transposed(table: PmNode, map: TableMap, schema: Schema): PmNode {
  const t = tableNodeTypes(schema);
  const rows: PmNode[] = [];
  for (let r = 0; r < map.width; r++) {
    const cells: PmNode[] = [];
    for (let c = 0; c < map.height; c++) {
      const old = table.nodeAt(cellOffset(map, c, r))!;
      const type = (r === 0) !== (c === 0) ? t.header_cell : t.cell;
      const align = r > 0 && c > 0 ? (old.attrs.align ?? null) : null;
      cells.push(type.create({ ...old.attrs, align }, old.content, old.marks));
    }
    rows.push(t.row.create(null, cells));
  }
  return t.table.create(table.attrs, rows, table.marks);
}

/// Swaps rows and columns of a matrix: top-left corner stays empty, row/column
/// headers trade places, body cells keep their per-cell alignment, and the
/// selection stays on the transposed cell(s).
export const transposeMatrix: Command = (state, dispatch) => {
  const ctx = cellContext(state);
  if (!ctx || !isMatrix(ctx.table)) return false;
  if (dispatch) {
    const { table, tablePos, map } = ctx;
    const newTable = transposed(table, map, state.schema);
    const tr = state.tr.replaceWith(tablePos, tablePos + table.nodeSize, newTable);
    const newMap = TableMap.get(newTable);
    // Cell (r, c) of the old matrix is now at (c, r).
    const swappedPos = (r: number, c: number) => cellPos(tablePos, newMap, c, r);
    if (state.selection instanceof CellSelection) {
      const rect = selectedRect(state);
      tr.setSelection(
        CellSelection.create(tr.doc, swappedPos(rect.top, rect.left), swappedPos(rect.bottom - 1, rect.right - 1)),
      );
    } else {
      const oldCellPos = cellPos(tablePos, map, ctx.row, ctx.col);
      const oldCell = table.nodeAt(cellOffset(map, ctx.row, ctx.col))!;
      const targetPos = swappedPos(ctx.row, ctx.col);
      // Same offset into the moved cell, clamped to its content.
      const off = (p: number) => Math.max(1, Math.min(oldCell.nodeSize - 1, p - oldCellPos));
      tr.setSelection(
        TextSelection.create(tr.doc, targetPos + off(state.selection.anchor), targetPos + off(state.selection.head)),
      );
    }
    dispatch(tr.scrollIntoView());
  }
  return true;
};

/// Dispatch wrapper that keeps the moved selection intact: a cell selection
/// stays over the moved rectangle, a caret lands at the end of its moved cell.
/// The library's own selection options either select the whole row/column
/// (`select`) or leave the mapped selection wherever the replaced table
/// collapsed it (`!select`); following the selection lets the move be repeated
/// and typing continue.
function followMove(
  rect: TableRect,
  dRow: number,
  dCol: number,
  isCellSel: boolean,
  dispatch: (tr: Transaction) => void,
): (tr: Transaction) => void {
  return (tr) => {
    const map = TableMap.get(tr.doc.nodeAt(rect.tableStart - 1)!);
    const movedPos = (r: number, c: number) => rect.tableStart + cellOffset(map, r + dRow, c + dCol);
    if (isCellSel) {
      tr.setSelection(
        CellSelection.create(tr.doc, movedPos(rect.top, rect.left), movedPos(rect.bottom - 1, rect.right - 1)),
      );
    } else {
      const pos = movedPos(rect.top, rect.left);
      const cell = tr.doc.nodeAt(pos)!;
      tr.setSelection(TextSelection.near(tr.doc.resolve(pos + cell.nodeSize - 1), -1));
    }
    dispatch(tr.scrollIntoView());
  };
}

function moveRow(state: EditorState, dispatch: ((tr: Transaction) => void) | undefined, dir: -1 | 1) {
  if (!isInTable(state)) return false;
  const rect = selectedRect(state);
  // The header row stays first: it can't move, and no row may swap into it.
  if (rect.top < 1 || (dir === -1 ? rect.top < 2 : rect.bottom >= rect.map.height)) return false;
  const [from, to] = dir === -1 ? [rect.top - 1, rect.bottom - 1] : [rect.bottom, rect.top];
  return moveTableRow({ from, to, select: false })(
    state,
    dispatch && followMove(rect, dir, 0, state.selection instanceof CellSelection, dispatch),
  );
}

function moveColumn(state: EditorState, dispatch: ((tr: Transaction) => void) | undefined, dir: -1 | 1) {
  if (!isInTable(state)) return false;
  const rect = selectedRect(state);
  // A matrix's header column stays first, like the header row.
  const min = isMatrix(rect.table) ? 1 : 0;
  if (rect.left < min || (dir === -1 ? rect.left < min + 1 : rect.right >= rect.map.width)) return false;
  const [from, to] = dir === -1 ? [rect.left - 1, rect.right - 1] : [rect.right, rect.left];
  return moveTableColumn({ from, to, select: false })(
    state,
    dispatch && followMove(rect, 0, dir, state.selection instanceof CellSelection, dispatch),
  );
}

export const moveRowUp: Command = (state, dispatch) => moveRow(state, dispatch, -1);
export const moveRowDown: Command = (state, dispatch) => moveRow(state, dispatch, 1);
export const moveColumnLeft: Command = (state, dispatch) => moveColumn(state, dispatch, -1);
export const moveColumnRight: Command = (state, dispatch) => moveColumn(state, dispatch, 1);

/// Tab → next cell; on the last cell, append a row and go to its first cell.
export const tabForward: Command = (state, dispatch, view) => {
  if (!isInTable(state)) return false;
  if (goToNextCell(1)(state, dispatch)) return true;
  if (!dispatch || !view) return addRowAfter(state);
  if (!addRowAfter(state, dispatch)) return false;
  return goToNextCell(1)(view.state, dispatch);
};

/// Shift+Tab → previous cell; in a matrix, never steps into the open corner.
export const tabBackward: Command = (state, dispatch) => {
  const ctx = cellContext(state);
  if (!ctx || (isMatrix(ctx.table) && ctx.row === 0 && ctx.col <= 1)) return false;
  return goToNextCell(-1)(state, dispatch);
};

/// Enter → same column in the next row; on the last row, leave the table
/// (creating a paragraph after it if there is none). Shift+Enter is a different
/// key combination and still inserts a line break inside the cell.
export const enterInTable: Command = (state, dispatch) => {
  const ctx = cellContext(state);
  if (!ctx) return false;
  if (!dispatch) return true;
  const tr = state.tr;
  if (ctx.row < ctx.map.height - 1) {
    selectCell(tr, cellPos(ctx.tablePos, ctx.map, ctx.row + 1, ctx.col));
  } else {
    const end = ctx.tablePos + ctx.table.nodeSize;
    if (!tr.doc.resolve(end).nodeAfter) tr.insert(end, state.schema.nodes.paragraph.create());
    tr.setSelection(Selection.near(tr.doc.resolve(end), 1));
  }
  dispatch(tr.scrollIntoView());
  return true;
};

type Axis = "vert" | "horiz";

/// Whether the (empty) caret is at the table's outer edge towards `dir`: in
/// the edge row (and, horizontally, the first or last cell of the table) and
/// on that cell's first/last line.
function atTableEdge(state: EditorState, view: EditorView | undefined, ctx: CellContext, axis: Axis, dir: -1 | 1) {
  const { $from, $to } = state.selection;
  const $cell = selectionCell(state);
  const cellNode = $cell.nodeAfter;
  if (!cellNode) return false;
  const inFirstBlock = () => $from.before() === $cell.pos + 1;
  const inLastBlock = () => $to.after() === $cell.pos + cellNode.nodeSize - 1;
  const lastRow = ctx.row === ctx.map.height - 1;
  if (axis === "vert") {
    return dir < 0
      ? ctx.row === 0 && inFirstBlock() && (!view || view.endOfTextblock("up", state))
      : lastRow && inLastBlock() && (!view || view.endOfTextblock("down", state));
  }
  return dir < 0
    ? ctx.row === 0 &&
        ctx.col === firstDataCol(ctx.table, ctx.map) &&
        inFirstBlock() &&
        (view ? view.endOfTextblock("left", state) : $from.parentOffset === 0)
    : lastRow &&
        ctx.col === ctx.map.width - 1 &&
        inLastBlock() &&
        (view ? view.endOfTextblock("right", state) : $to.parentOffset === $to.parent.content.size);
}

/// Arrow out of the top/bottom/first/last edge of a table or matrix onto a
/// gap cursor when there is no adjacent inline textblock (and prevent matrices
/// from bouncing off the forbidden `(0, 0)` corner on ArrowLeft).
export function arrowOutOfTable(axis: Axis, dir: -1 | 1): Command {
  return (state, dispatch, view) => {
    const sel = state.selection;
    if (!(sel instanceof TextSelection) || !sel.empty) return false;
    const ctx = cellContext(state);
    if (!ctx || !atTableEdge(state, view, ctx, axis, dir)) return false;
    const edge = dir < 0 ? ctx.tablePos : ctx.tablePos + ctx.table.nodeSize;
    const $edge = state.doc.resolve(edge);
    if (isValidGapCursor($edge)) {
      if (dispatch) dispatch(state.tr.setSelection(new GapCursor($edge)).scrollIntoView());
      return true;
    }
    if (axis === "horiz" && dir < 0 && isMatrix(ctx.table) && edge > 0) {
      const target = Selection.near($edge, -1);
      if (!target.eq(sel)) {
        if (dispatch) dispatch(state.tr.setSelection(target).scrollIntoView());
        return true;
      }
    }
    return false;
  };
}

export const tableKeymap = keymap({
  Tab: tabForward,
  "Shift-Tab": tabBackward,
  Enter: enterInTable,
  ArrowUp: arrowOutOfTable("vert", -1),
  ArrowDown: arrowOutOfTable("vert", 1),
  ArrowLeft: arrowOutOfTable("horiz", -1),
  ArrowRight: arrowOutOfTable("horiz", 1),
});

/// Restores the header cells, column alignment and empty matrix corner of
/// every table on `tr`; true when anything changed.
function normalizeTables(state: EditorState, tr: Transaction): boolean {
  const t = tableNodeTypes(state.schema);
  let changed = false;
  state.doc.descendants((node, pos) => {
    if (node.type !== t.table) return true;
    const matrix = isMatrix(node);
    const headerAligns: (Align | null)[] = [];
    if (!matrix) node.firstChild?.forEach((cell) => headerAligns.push(cell.attrs.align ?? null));
    node.forEach((row, rowOffset, r) => {
      row.forEach((cell, offset, c) => {
        const at = tr.mapping.map(pos + 1 + rowOffset + 1 + offset);
        const corner = matrix && r === 0 && c === 0;
        const header = matrix ? (r === 0) !== (c === 0) : r === 0;
        const want = header ? t.header_cell : t.cell;
        const align = !matrix ? (headerAligns[c] ?? null) : corner || header ? null : (cell.attrs.align ?? null);
        if (corner && (cell.childCount > 1 || (cell.firstChild?.content.size ?? 0) > 0)) {
          tr.replaceWith(at, at + cell.nodeSize, want.createAndFill()!);
          changed = true;
        } else if (cell.type !== want || (cell.attrs.align ?? null) !== align) {
          tr.setNodeMarkup(at, want, { ...cell.attrs, align }, cell.marks);
          changed = true;
        }
      });
    });
    return false;
  });
  return changed;
}

/// Moves a caret out of a matrix's empty corner: a plain selection move
/// within the matrix is undone, anything else lands in the next cell. True
/// when it moved the caret.
function keepCaretOutOfCorner(tr: Transaction, oldState: EditorState, docChanged: boolean): boolean {
  const ctx = cellContext({ selection: tr.selection });
  if (!ctx || !isMatrix(ctx.table) || ctx.row !== 0 || ctx.col !== 0) return false;
  if (tr.selection instanceof CellSelection) return false;
  const oldCtx = cellContext(oldState);
  if (!docChanged && oldCtx && oldCtx.tablePos === ctx.tablePos && (oldCtx.row !== 0 || oldCtx.col !== 0)) {
    tr.setSelection(TextSelection.create(tr.doc, oldState.selection.anchor, oldState.selection.head));
    return true;
  }
  if (ctx.map.width > 1 || ctx.map.height > 1) {
    const [row, col] = ctx.map.width > 1 ? [0, 1] : [1, 0];
    selectCell(tr, cellPos(ctx.tablePos, ctx.map, row, col));
    return true;
  }
  return false;
}

/// Keeps table/matrix invariants true after any edit (row deleted, row moved,
/// paste…): normal tables keep row 0 as headers and propagate column alignment;
/// matrices keep an empty top-left corner, row 0 (except corner) and col 0 as
/// header cells without alignment, and never leave a caret inside the corner.
export const headerRowPlugin = new Plugin({
  appendTransaction(trs, oldState, state) {
    const tr = state.tr;
    const docChanged = trs.some((t) => t.docChanged);
    const normalized = docChanged && normalizeTables(state, tr);
    const caretMoved = keepCaretOutOfCorner(tr, oldState, docChanged);
    return normalized || caretMoved ? tr : null;
  },
});

/// Plugins in the order the editor needs them: keymap first (so Enter/Tab in a
/// cell beat the list and base keymaps), then the library's cell-selection
/// handling and the header invariant.
export const tablePlugins = (): Plugin[] => [tableKeymap, tableEditing(), headerRowPlugin];
