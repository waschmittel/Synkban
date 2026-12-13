/// Helpers for escaping container/code blocks: gap-cursor block rules,
/// inserting paragraphs above/below a block, padding clicks, and code-block
/// Enter/Backspace ergonomics.

import { chainCommands, lift, setBlockType } from "prosemirror-commands";
import { GapCursor } from "prosemirror-gapcursor";
import { undoInputRule } from "prosemirror-inputrules";
import { keymap } from "prosemirror-keymap";
import type { ResolvedPos } from "prosemirror-model";
import { liftListItem, sinkListItem } from "prosemirror-schema-list";
import { type Command, EditorState, TextSelection } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { ancestorAt, enclosingNode, insertWithCaret, named } from "./pmHelpers";

/// `GapCursor.valid` exists at runtime on `prosemirror-gapcursor` but is
/// marked `@internal` in its `.d.ts`.
export function isValidGapCursor($pos: ResolvedPos): boolean {
  return (GapCursor as unknown as { valid($pos: ResolvedPos): boolean }).valid($pos);
}

const ESCAPABLE_BLOCKS = new Set([
  "table",
  "code_block",
  "lua_block",
  "blockquote",
  "alert",
  "bullet_list",
  "ordered_list",
]);

/// True when the selection sits inside a single top-level block that cannot
/// naturally be escaped by typing/splitting (table, code block, quote, list).
export function inEscapableBlock(state: EditorState): boolean {
  const { $from, $to } = state.selection;
  return (
    $from.depth >= 1 &&
    $to.depth >= 1 &&
    $from.before(1) === $to.before(1) &&
    ESCAPABLE_BLOCKS.has($from.node(1).type.name)
  );
}

function insertParagraph(where: "before" | "after"): Command {
  return (state, dispatch) => {
    if (!inEscapableBlock(state)) return false;
    const { $from } = state.selection;
    const pos = where === "before" ? $from.before(1) : $from.after(1);
    if (dispatch) {
      dispatch(insertWithCaret(state.tr, pos, state.schema.nodes.paragraph.create()).scrollIntoView());
    }
    return true;
  };
}

export const insertParagraphAbove: Command = insertParagraph("before");
export const insertParagraphBelow: Command = insertParagraph("after");

/// Pressing Enter on an already-blank trailing line at the end of a code block
/// strips the two trailing blank lines (indentation included) and exits into
/// a paragraph below.
export const exitCodeOnTripleEnter: Command = (state, dispatch) => {
  if (!(state.selection instanceof TextSelection) || !state.selection.empty) return false;
  const { $head, $anchor } = state.selection;
  if (!$head.parent.type.spec.code || !$head.sameParent($anchor)) return false;
  const text = $head.parent.textContent;
  const blankTail = /\n[ \t]*\n[ \t]*$/.exec(text);
  if ($head.parentOffset !== text.length || !blankTail) return false;
  const above = $head.node(-1);
  const after = $head.indexAfter(-1);
  const paragraph = state.schema.nodes.paragraph;
  if (!above.canReplaceWith(after, after, paragraph)) return false;
  if (dispatch) {
    const tr = state.tr.delete($head.start() + blankTail.index, $head.pos);
    dispatch(insertWithCaret(tr, tr.mapping.map($head.after()), paragraph.create()).scrollIntoView());
  }
  return true;
};

/// Enter in a code or Lua block starts the new line with the current line's
/// indentation. With the caret in a line's indentation (or on a blank line)
/// the whole line moves down instead, so no trailing whitespace is left.
export const newlineKeepIndent: Command = (state, dispatch) => {
  const sel = state.selection;
  if (!(sel instanceof TextSelection) || !sel.$from.parent.type.spec.code || !sel.$from.sameParent(sel.$to)) return false;
  const { $from } = sel;
  const text = $from.parent.textContent;
  const lineStart = text.lastIndexOf("\n", $from.parentOffset - 1) + 1;
  const before = text.slice(lineStart, $from.parentOffset);
  const indent = /^[ \t]*/.exec(before)![0];
  if (dispatch) {
    const tr =
      sel.empty && before === indent
        ? state.tr.insertText("\n", $from.start() + lineStart)
        : state.tr.insertText(`\n${indent}`, sel.from, sel.to);
    dispatch(tr.scrollIntoView());
  }
  return true;
};

/// Backspace inside an empty code or Lua block converts it to a plain paragraph.
export const clearEmptyCodeBlock: Command = (state, dispatch) => {
  if (!(state.selection instanceof TextSelection) || !state.selection.empty) return false;
  const { $from } = state.selection;
  if (!$from.parent.type.spec.code || $from.parent.content.size !== 0) return false;
  return setBlockType(state.schema.nodes.paragraph)(state, dispatch);
};

const CODE_INDENT = "  ";

/// Offsets (into the code block's text) of the lines the selection touches; a
/// selection ending right after a newline doesn't touch the next line.
function touchedLineStarts(text: string, fromOff: number, toOff: number): number[] {
  const first = fromOff === 0 ? 0 : text.lastIndexOf("\n", fromOff - 1) + 1;
  const end = toOff > fromOff && text[toOff - 1] === "\n" ? toOff - 1 : toOff;
  const starts = [first];
  for (let i = first; i < end; i++) {
    if (text[i] === "\n") starts.push(i + 1);
  }
  return starts;
}

/// Characters an unindent removes at `start`: a tab, one indent unit, or a space.
function unindentWidth(text: string, start: number): number {
  if (text[start] === "\t") return 1;
  if (text.startsWith(CODE_INDENT, start)) return CODE_INDENT.length;
  return text[start] === " " ? 1 : 0;
}

interface LineEdit {
  start: number;
  /// Characters to delete; 0 inserts an indent unit.
  remove: number;
}

function indentEdits(text: string, starts: number[], dir: 1 | -1): LineEdit[] {
  if (dir < 0) {
    return starts.map((start) => ({ start, remove: unindentWidth(text, start) })).filter((e) => e.remove > 0);
  }
  // Indenting several lines leaves blank ones alone.
  const blank = (start: number) => start === text.length || text[start] === "\n";
  return starts.filter((start) => starts.length === 1 || !blank(start)).map((start) => ({ start, remove: 0 }));
}

/// Indents (`dir = 1`) or unindents (`dir = -1`) every line touched by the
/// selection inside a code block. When `onlyIfChanged` is false (default, used
/// by `Tab`/`Shift+Tab`), always returns `true` inside a code block so a no-op
/// `Shift+Tab` never jumps focus out of the editor.
export function indentCodeBlock(dir: 1 | -1, onlyIfChanged = false): Command {
  return (state, dispatch) => {
    const sel = state.selection;
    if (!(sel instanceof TextSelection)) return false;
    const { $from, $to } = sel;
    if (!$from.parent.type.spec.code || !$from.sameParent($to)) return false;

    const blockStart = $from.start();
    const text = $from.parent.textContent;
    const starts = touchedLineStarts(text, sel.from - blockStart, sel.to - blockStart);
    const edits = indentEdits(text, starts, dir);
    if (onlyIfChanged && !edits.length) return false;

    if (dispatch && edits.length) {
      const tr = state.tr;
      for (const { start, remove } of [...edits].reverse()) {
        const pos = blockStart + start;
        if (remove) tr.delete(pos, pos + remove);
        else tr.insertText(CODE_INDENT, pos);
      }
      // A selection edge at the first line's start stays before its new
      // indent, so the selection keeps covering whole lines.
      const startPos = blockStart + starts[0];
      const anchorAssoc = !sel.empty && sel.anchor === startPos && sel.anchor < sel.head ? -1 : 1;
      const headAssoc = !sel.empty && sel.head === startPos && sel.head < sel.anchor ? -1 : 1;
      tr.setSelection(
        TextSelection.create(
          tr.doc,
          tr.mapping.map(sel.anchor, anchorAssoc),
          tr.mapping.map(sel.head, headAssoc),
        ),
      );
      dispatch(tr.scrollIntoView());
    }
    return true;
  };
}

export const inListItem = (state: EditorState): boolean => !!ancestorAt(state, named("list_item"));

/// Depth of the innermost blockquote or alert holding the whole selection, or 0.
function enclosingContainerDepth(state: EditorState): number {
  return enclosingNode(state, named("blockquote", "alert"))?.depth ?? 0;
}

/// Indents the current list item or code-block lines.
export const indentSelection: Command = (state, dispatch) => {
  if (indentCodeBlock(1, true)(state, dispatch)) return true;
  if (inListItem(state)) {
    return sinkListItem(state.schema.nodes.list_item)(state, dispatch);
  }
  return false;
};

/// Unindents code-block lines, lifts a list item (unindenting nested lists or
/// lifting out of a top-level list), or lifts blocks out of a blockquote/alert.
export const outdentSelection: Command = (state, dispatch) => {
  if (indentCodeBlock(-1, true)(state, dispatch)) return true;
  if (inListItem(state)) {
    return liftListItem(state.schema.nodes.list_item)(state, dispatch);
  }
  if (enclosingContainerDepth(state) > 0) {
    return lift(state, dispatch);
  }
  return false;
};

const liftContainerOnShiftTab: Command = (state, dispatch) => {
  if (inListItem(state) || enclosingContainerDepth(state) === 0) return false;
  lift(state, dispatch);
  return true;
};

/// Whether `$pos` sits in the first block at every level below `depth`.
function firstBlockBelow($pos: ResolvedPos, depth: number): boolean {
  for (let d = $pos.depth; d > depth; d--) {
    if ($pos.index(d - 1) !== 0) return false;
  }
  return true;
}

/// Backspace at the start of an empty paragraph (or the very first block)
/// inside a blockquote or alert lifts it out to a normal block.
export const liftEmptyQuoteOrAlert: Command = (state, dispatch) => {
  if (!(state.selection instanceof TextSelection) || !state.selection.empty) return false;
  const { $from } = state.selection;
  if ($from.parentOffset !== 0 || inListItem(state)) return false;
  const depth = enclosingContainerDepth(state);
  if (depth === 0) return false;
  if ($from.parent.content.size !== 0 && !firstBlockBelow($from, depth)) return false;
  return lift(state, dispatch);
};

/// Keeps a boundary gap cursor at the start/end of the document instead of
/// letting the browser's native arrow fallback pull the caret back into the block.
export function clampGapCursor(dir: -1 | 1): Command {
  return (state) => {
    if (!(state.selection instanceof GapCursor)) return false;
    return state.selection.head === (dir < 0 ? 0 : state.doc.content.size);
  };
}

export const blockEscapeKeymap = keymap({
  Tab: indentCodeBlock(1),
  "Shift-Tab": chainCommands(indentCodeBlock(-1), liftContainerOnShiftTab),
  Enter: chainCommands(exitCodeOnTripleEnter, newlineKeepIndent),
  Backspace: chainCommands(undoInputRule, clearEmptyCodeBlock, liftEmptyQuoteOrAlert),
  ArrowUp: clampGapCursor(-1),
  ArrowLeft: clampGapCursor(-1),
  ArrowDown: clampGapCursor(1),
  ArrowRight: clampGapCursor(1),
});

/// Finds a valid gap-cursor boundary at viewport coordinate `y` when clicking
/// editor padding above the first block, between blocks, or below the last one.
export function gapPosAtY(view: EditorView, y: number): number | null {
  const { doc } = view.state;
  let pos = 0;
  let prevBottom = -Infinity;
  for (let i = 0; i < doc.childCount; i++) {
    const child = doc.child(i);
    const dom = view.nodeDOM(pos);
    if (dom instanceof Element) {
      const rect = dom.getBoundingClientRect();
      if (y < rect.top && y > prevBottom) {
        return isValidGapCursor(doc.resolve(pos)) ? pos : null;
      }
      prevBottom = rect.bottom;
    }
    pos += child.nodeSize;
  }
  if (y > prevBottom) {
    return isValidGapCursor(doc.resolve(doc.content.size)) ? doc.content.size : null;
  }
  return null;
}
