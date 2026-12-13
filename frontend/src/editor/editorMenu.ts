/// The editor menu (Accel+K or right-click anywhere in the editor — the same
/// menu, anchored at the pointer).
///
/// One mechanism for keyboard and touch: the menu is a small popup beside the
/// caret whose items are clickable *and* carry single-key shortcuts that are
/// shown on screen — so no modifier chord has to be found for every operation,
/// and the only global chord is the one that opens the menu.
///
/// Keyboard focus never leaves the editor (items swallow `mousedown`), which
/// keeps the selection and the touch keyboard intact. While the menu is open it
/// owns the keyboard via `dialogKeys`, so typed letters can't leak into the
/// document. Every action closes the menu once it has run; an action that is
/// not possible right now (shown disabled) is ignored and the menu stays open.
/// Related actions are grouped, separated by a divider. The menu adapts to the
/// context: link · inline code · text style (not in table cells, where the
/// block type is fixed) · then either "insert table" or the table actions;
/// in a Lua block only Lua actions, text styles and block actions.
/// Keys:
///
///   always            l link (add/edit) · u remove link · i inline code · h highlight · g highlight color · m image · f footnote
///                     o status icon (picker: 1–8)
///                     ↑ ↓ Home End move a highlight, Enter runs it
///   outside a table   1/2/3 heading · 0 plain · b code block · e lua block · t table · x matrix · a alert
///   inside a list     c … convert between bullet and ordered list
///   in a block/table  Shift+P / P … insert paragraph above / below
///   in a Lua block    r run (⇧R all) · x clear result · s snippet… · Space completions
///                     d docs for the name at the caret · c comment / uncomment lines
///                     g go to error line · y copy result · v insert result below
///                     b code block · l delete Lua block · Shift+P / P
///   inside a table    w s / a d … move the row up, down / column left, right
///                     x … transpose (matrix only)
///                     Shift+arrow … insert a row / column in that direction
///                     1 / 2 / 3 … align column (matrix: cell) left / center / right
///                     r / c / t … delete row / column / table (or matrix)
///   always            Esc / Accel+K … close

import type { EditorView } from "prosemirror-view";
import type { Command, EditorState } from "prosemirror-state";
import { toggleMark } from "prosemirror-commands";
import { linkTarget, openLinkEditor, removeLink } from "./links";
import { markActive } from "./pmHelpers";
import { TEXT_STYLES, schema } from "./schema";
import { accel, accelShift, hasAccel, isMac } from "../shared/platform";
import { ICONS, MATRIX_ICON, TABLE_ICON, svg } from "./tableIcons";
import { menuNav } from "./menuNav";
import {
  clearLuaBlock,
  copyLuaResult,
  deleteLuaBlock,
  goToLuaError,
  hasLuaError,
  insertLuaResultBelow,
  luaBlockAt,
  luaCommentLabel,
  luaDocTarget,
  runAllLuaBlocks,
  runFocusedLuaBlock,
  showLuaCompletions,
  showLuaDocsAtCaret,
  toggleLuaComment,
} from "./lua/luaCommands";
import { openLuaSnippetPicker } from "./lua/luaSnippetPicker";
import {
  isMenuCommandKey,
  menuElement,
  menuFoot,
  menuIcon,
  menuItem,
  menuSeparator,
  popupSlot,
  type PopupPoint,
} from "./popupMenu";
import { canInsertImage, hooksOf, openImagePicker } from "./imagePicker";
import { canHighlight, hasAnyHighlight, openHighlightPicker, toggleDefaultHighlight } from "./highlights";
import { alertAt, canInsertAlert, openAlertPicker } from "./alerts";
import { canInsertStatusIcon, openStatusIconPicker } from "./iconCodes";
import { inEscapableBlock, insertParagraphAbove, insertParagraphBelow } from "./blockEscape";
import { convertListLabel, enclosingList, toggleListType } from "./lists";
import {
  deleteCurrentFootnote,
  footnoteDefAt,
  footnoteMenuCommand,
  footnoteMenuLabel,
} from "./footnotes";

import {
  cellContext,
  insertColumnLeft,
  insertColumnRight,
  insertMatrix,
  insertRowAbove,
  insertRowBelow,
  isMatrix,
  alignCenter,
  alignLeft,
  alignRight,
  insertTable,
  moveColumnLeft,
  moveColumnRight,
  moveRowDown,
  moveRowUp,
  removeColumn,
  removeRow,
  removeTable,
  transposeMatrix,
} from "./tables";

const SHIFT = isMac ? "⇧" : "Shift+";

interface Item {
  label: string | ((state: EditorState) => string);
  /// Shown with a highlight (current style, mark in effect).
  active?: (state: EditorState) => boolean;
  danger?: boolean;
  /// Inner markup of a 24×24 stroke icon (see tableIcons.ts).
  icon: string | ((state: EditorState) => string);
  /// Items of one group sit together; a divider separates groups.
  group: number;
  /// Text shown in the key hint, e.g. "⇧↑".
  hint: string;
  /// The shortcut doing the same without the menu, shown before the hint.
  chord?: string;
  /// Matches a keydown while the menu is open.
  match: (e: KeyboardEvent) => boolean;
  command: Command;
}

const arrow = (key: string, shift: boolean) => (e: KeyboardEvent) =>
  e.key === key && e.shiftKey === shift;
const letter = (ch: string, shift = false) => (e: KeyboardEvent) =>
  e.shiftKey === shift && e.key.toLowerCase() === ch;

const digit = (d: string) => (e: KeyboardEvent) => !e.shiftKey && e.key === d;
const space = (e: KeyboardEvent) => !e.shiftKey && e.key === " ";

const linkType = schema.marks.link;
const codeMark = schema.marks.code;

const LINK_ITEMS: Item[] = [
  {
    label: (s) => (linkTarget(s, linkType)?.mark ? "Edit link…" : "Add link…"),
    icon: ICONS.link,
    group: 0,
    hint: "L",
    active: (s) => markActive(s, linkType),
    match: letter("l"),
    command: (s, d, v) => {
      if (!linkTarget(s, linkType)) return false;
      if (d && v) openLinkEditor(v, linkType);
      return true;
    },
  },
  {
    label: "Remove link",
    icon: ICONS.unlink,
    group: 0,
    hint: "U",
    match: letter("u"),
    command: (s, d, v) => {
      if (!linkTarget(s, linkType)?.mark) return false;
      if (d && v) removeLink(v, linkType);
      return true;
    },
  },
];

const CODE_ITEM: Item = {
  label: "Inline code",
  icon: ICONS.code,
  group: 1,
  hint: "I",
  active: (s) => markActive(s, codeMark),
  match: letter("i"),
  command: toggleMark(codeMark),
};

const HIGHLIGHT_ITEM: Item = {
  label: (s) => (hasAnyHighlight(s) ? "Remove highlight" : "Highlight"),
  icon: ICONS.highlight,
  group: 1,
  hint: "H",
  active: (s) => hasAnyHighlight(s),
  match: letter("h"),
  command: toggleDefaultHighlight,
};

/// A command opening another popup once this menu has closed (it re-focuses
/// the editor on close).
const openLater =
  (possible: (s: EditorState, v?: EditorView) => boolean, open: (v: EditorView) => void): Command =>
  (s, d, v) => {
    if (!possible(s, v)) return false;
    if (d && v) setTimeout(() => open(v), 0);
    return true;
  };

const HIGHLIGHT_COLOR_ITEM: Item = {
  label: "Highlight color…",
  icon: ICONS.highlight,
  group: 1,
  hint: "G",
  match: letter("g"),
  command: openLater(canHighlight, openHighlightPicker),
};

const IMAGE_ITEM: Item = {
  label: "Insert image…",
  icon: ICONS.image,
  group: 1,
  hint: "M",
  match: letter("m"),
  command: openLater((s, v) => !!v && !!hooksOf(v) && canInsertImage(s), openImagePicker),
};

const FOOTNOTE_ITEM: Item = {
  label: footnoteMenuLabel,
  icon: ICONS.footnote,
  group: 1,
  hint: "F",
  match: letter("f"),
  command: footnoteMenuCommand,
};

const STATUS_ICON_ITEM: Item = {
  label: "Insert status icon…",
  icon: ICONS.statusIcon,
  group: 1,
  hint: "O",
  match: letter("o"),
  command: openLater(canInsertStatusIcon, openStatusIconPicker),
};

const DELETE_FOOTNOTE_ITEM: Item = {
  label: "Delete footnote",
  icon: ICONS.deleteTable,
  group: 7,
  danger: true,
  hint: "D",
  match: letter("d"),
  command: deleteCurrentFootnote,
};

const STYLE_ITEMS: Item[] = TEXT_STYLES.map((t) => ({
  label: t.label,
  icon: t.icon,
  group: 2,
  hint: t.key.toUpperCase(),
  active: t.active,
  match: letter(t.key),
  // The current style is a no-op choice, not a disabled one.
  command: (s, d, v) => t.command(s, d, v) || t.active(s),
}));

const inMatrix = (s: EditorState) => {
  const c = cellContext(s);
  return !!c && isMatrix(c.table);
};

const MOVE_ITEMS: Item[] = [
  { label: "Move row up", icon: ICONS.moveUp, group: 3, hint: "W", match: letter("w"), command: moveRowUp },
  { label: "Move row down", icon: ICONS.moveDown, group: 3, hint: "S", match: letter("s"), command: moveRowDown },
  { label: "Move column left", icon: ICONS.moveLeft, group: 3, hint: "A", match: letter("a"), command: moveColumnLeft },
  { label: "Move column right", icon: ICONS.moveRight, group: 3, hint: "D", match: letter("d"), command: moveColumnRight },
];

const TRANSPOSE_ITEM: Item = {
  label: "Transpose",
  icon: ICONS.transpose,
  group: 3,
  hint: "X",
  match: letter("x"),
  command: transposeMatrix,
};

const TABLE_REST_ITEMS: Item[] = [
  // Insert
  { label: "Insert row above", icon: ICONS.rowAbove, group: 4, hint: `${SHIFT}↑`, match: arrow("ArrowUp", true), command: insertRowAbove },
  { label: "Insert row below", icon: ICONS.rowBelow, group: 4, hint: `${SHIFT}↓`, match: arrow("ArrowDown", true), command: insertRowBelow },
  { label: "Insert column left", icon: ICONS.colLeft, group: 4, hint: `${SHIFT}←`, match: arrow("ArrowLeft", true), command: insertColumnLeft },
  { label: "Insert column right", icon: ICONS.colRight, group: 4, hint: `${SHIFT}→`, match: arrow("ArrowRight", true), command: insertColumnRight },
  // Align
  { label: (s) => (inMatrix(s) ? "Align cell left" : "Align column left"), icon: ICONS.alignLeft, group: 5, hint: "1", match: digit("1"), command: alignLeft },
  { label: (s) => (inMatrix(s) ? "Align cell center" : "Align column center"), icon: ICONS.alignCenter, group: 5, hint: "2", match: digit("2"), command: alignCenter },
  { label: (s) => (inMatrix(s) ? "Align cell right" : "Align column right"), icon: ICONS.alignRight, group: 5, hint: "3", match: digit("3"), command: alignRight },
];

const CONVERT_LIST_ITEM: Item = {
  label: convertListLabel,
  icon: (s) => (enclosingList(s)?.node.type === schema.nodes.ordered_list ? ICONS.bulletList : ICONS.orderedList),
  group: 5,
  hint: "C",
  match: letter("c"),
  command: toggleListType,
};

const PARAGRAPH_ITEMS: Item[] = [
  { label: "Insert paragraph above", icon: ICONS.paraAbove, group: 6, hint: `${SHIFT}P`, match: letter("p", true), command: insertParagraphAbove },
  { label: "Insert paragraph below", icon: ICONS.paraBelow, group: 6, hint: "P", match: letter("p"), command: insertParagraphBelow },
];

const TABLE_DELETE_ITEMS: Item[] = [
  // Delete
  { label: "Delete row", icon: ICONS.deleteRow, group: 7, danger: true, hint: "R", match: letter("r"), command: removeRow },
  { label: "Delete column", icon: ICONS.deleteColumn, group: 7, danger: true, hint: "C", match: letter("c"), command: removeColumn },
  { label: (s) => (inMatrix(s) ? "Delete matrix" : "Delete table"), icon: ICONS.deleteTable, group: 7, danger: true, hint: "T", match: letter("t"), command: removeTable },
];

const INSERT_ITEMS: Item[] = [
  { label: "Insert table (3×3)", icon: TABLE_ICON, group: 3, hint: "T", match: letter("t"), command: insertTable },
  { label: "Insert matrix (3×3)", icon: MATRIX_ICON, group: 3, hint: "X", match: letter("x"), command: insertMatrix },
  {
    label: (s) => (alertAt(s) ? "Change alert…" : "Insert alert…"),
    icon: ICONS.alert,
    group: 3,
    hint: "A",
    active: (s) => alertAt(s) !== null,
    match: letter("a"),
    command: openLater(canInsertAlert, openAlertPicker),
  },
];

/// `cmd`, run once this menu has closed (so its popup isn't closed with it).
const afterClose =
  (cmd: Command): Command =>
  (s, d, v) => {
    if (!cmd(s)) return false;
    if (d && v) setTimeout(() => cmd(v.state, v.dispatch, v), 0);
    return true;
  };

const luaDocLabel = (s: EditorState) => {
  const item = luaDocTarget(s)?.item;
  return item ? `Docs for “${item.docKey ?? item.label}”` : "Docs for the name at the caret";
};

const LUA_ITEMS: Item[] = [
  { label: "Run", icon: ICONS.run, group: 0, hint: "R", chord: accel("Enter"), match: letter("r"), command: runFocusedLuaBlock },
  {
    label: "Run all Lua blocks",
    icon: ICONS.runAll,
    group: 0,
    hint: `${SHIFT}R`,
    chord: accelShift("Enter"),
    match: letter("r", true),
    command: runAllLuaBlocks,
  },
  { label: "Clear result", icon: ICONS.clearResult, group: 0, hint: "X", match: letter("x"), command: clearLuaBlock },
  {
    label: "Insert snippet…",
    icon: ICONS.snippet,
    group: 1,
    hint: "S",
    match: letter("s"),
    command: openLater((s) => !!luaBlockAt(s), openLuaSnippetPicker),
  },
  {
    label: "Show completions",
    icon: ICONS.completions,
    group: 1,
    hint: "Space",
    chord: accelShift("Space"),
    match: space,
    command: afterClose(showLuaCompletions),
  },
  {
    label: luaDocLabel,
    icon: ICONS.docs,
    group: 1,
    hint: "D",
    match: letter("d"),
    command: afterClose(showLuaDocsAtCaret),
  },
  { label: luaCommentLabel, icon: ICONS.comment, group: 1, hint: "C", match: letter("c"), command: toggleLuaComment },
  { label: "Copy result", icon: ICONS.copy, group: 3, hint: "Y", match: letter("y"), command: copyLuaResult },
  { label: "Insert result below", icon: ICONS.paraBelow, group: 3, hint: "V", match: letter("v"), command: insertLuaResultBelow },
];

const GO_TO_ERROR_ITEM: Item = {
  label: "Go to error line",
  icon: ICONS.goToError,
  group: 3,
  hint: "G",
  match: letter("g"),
  command: goToLuaError,
};

const DELETE_LUA_ITEM: Item = {
  label: "Delete Lua block",
  icon: ICONS.deleteTable,
  group: 7,
  danger: true,
  hint: "L",
  match: letter("l"),
  command: deleteLuaBlock,
};

const BASE_ITEMS: Item[] = [
  ...LINK_ITEMS,
  CODE_ITEM,
  HIGHLIGHT_ITEM,
  HIGHLIGHT_COLOR_ITEM,
  IMAGE_ITEM,
  FOOTNOTE_ITEM,
  STATUS_ICON_ITEM,
];

/// The items for the selection's context: table actions inside a table, else
/// text styles, inserts and the block actions that apply here.
function itemsFor(state: EditorState): Item[] {
  if (luaBlockAt(state)) {
    const [run, results] = [LUA_ITEMS.filter((i) => i.group < 3), LUA_ITEMS.filter((i) => i.group === 3)];
    // A Lua block can only usefully become a code block.
    const styles = STYLE_ITEMS.filter((_, i) => TEXT_STYLES[i].node === schema.nodes.code_block).map((i) => ({
      ...i,
      group: 4,
    }));
    return [
      ...run,
      ...(hasLuaError(state) ? [GO_TO_ERROR_ITEM] : []),
      ...results,
      ...styles,
      ...PARAGRAPH_ITEMS,
      DELETE_LUA_ITEM,
    ];
  }
  const ctx = cellContext(state);
  if (!ctx) {
    return [
      ...BASE_ITEMS,
      ...STYLE_ITEMS,
      ...INSERT_ITEMS,
      ...(enclosingList(state) ? [CONVERT_LIST_ITEM] : []),
      ...(inEscapableBlock(state) ? PARAGRAPH_ITEMS : []),
      ...(footnoteDefAt(state) ? [DELETE_FOOTNOTE_ITEM] : []),
    ];
  }
  const moveItems = isMatrix(ctx.table) ? [...MOVE_ITEMS, TRANSPOSE_ITEM] : MOVE_ITEMS;
  return [...BASE_ITEMS, ...moveItems, ...TABLE_REST_ITEMS, ...PARAGRAPH_ITEMS, ...TABLE_DELETE_ITEMS];
}

const resolve = <T extends string>(value: T | ((s: EditorState) => T), state: EditorState): T =>
  typeof value === "function" ? value(state) : value;

function renderItem(view: EditorView, item: Item, run: (item: Item) => void): HTMLButtonElement {
  const { state } = view;
  return menuItem({
    label: resolve(item.label, state),
    hint: item.hint,
    chord: item.chord,
    icon: menuIcon(svg(resolve(item.icon, state))), // static markup from tableIcons.ts
    checked: item.active?.(state),
    danger: item.danger,
    disabled: !item.command(state, undefined, view),
    onClick: () => run(item),
  });
}

const menuSlot = popupSlot();

export interface MenuOptions {
  /// Anchor at this viewport point instead of the caret.
  at?: PopupPoint;
}

/// Opens the menu for `view`, or closes it if it is already open.
export function openEditorMenu(view: EditorView, opts: MenuOptions = {}): void {
  if (menuSlot.closeOpen()) return;

  const menu = menuElement("table-menu", "Editor");
  const nav = menuNav(menu);

  const run = (item: Item) => {
    // Not possible right now (the item is shown disabled): ignore, stay open.
    if (!item.command(view.state, view.dispatch, view)) return;
    popup.dispose();
  };

  const onKey = (e: KeyboardEvent) => {
    // Accel+K toggles; other chords (save, …) pass through untouched.
    if (hasAccel(e) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      e.stopPropagation();
      popup.dispose();
      return;
    }
    if (!isMenuCommandKey(e, nav, popup.dispose)) return;
    if (!e.shiftKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) return;
    const item = itemsFor(view.state).find((i) => i.match(e) && i.command(view.state, undefined, view));
    if (item) run(item);
  };

  const popup = menuSlot.open(view, { el: menu, at: opts.at, onKey });

  const items = itemsFor(view.state);
  items.forEach((item, i) => {
    if (i > 0 && item.group !== items[i - 1].group) menu.appendChild(menuSeparator());
    menu.appendChild(renderItem(view, item, run));
  });
  menu.appendChild(menuFoot(`↑↓ Enter · Esc / ${accel("K")} to close`));
  popup.reposition();
  nav.apply();
}
