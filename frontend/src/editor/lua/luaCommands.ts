/// Lua block actions for the keymap and the editor menu (ADR-0028): run, run
/// all, clear, delete, comment lines, go to the error, copy or insert a
/// result, insert a snippet, and completion on request.

import type { Node as PmNode } from "prosemirror-model";
import { Selection, TextSelection, type Command, type EditorState, type Plugin } from "prosemirror-state";
import { keymap } from "prosemirror-keymap";
import { closeHistory } from "prosemirror-history";
import type { EditorView } from "prosemirror-view";
import { schema } from "../schema";
import { openLuaCompletions, showLuaDocs, luaDocTarget } from "./luaCompletionPopup";
import { luaErrorLine } from "./luaErrors";
import { lineRanges, lineValueAt } from "./luaResults";
import { clearLuaBlockAt, runFocusedLuaBlock, runLuaBlockAt } from "./luaRun";
import type { LuaSnippet } from "./luaSnippets";

export { runFocusedLuaBlock, luaDocTarget };

/// The `lua_block` holding the whole selection, or null.
export function luaBlockAt(state: EditorState): { node: PmNode; pos: number } | null {
  const { $from, $to } = state.selection;
  if ($from.parent.type !== schema.nodes.lua_block || !$from.sameParent($to)) return null;
  return { node: $from.parent, pos: $from.before() };
}

const hasResult = (node: PmNode) =>
  node.attrs.output !== null || node.attrs.error !== null || node.attrs.values !== null;

export const runAllLuaBlocks: Command = (state, dispatch, view) => {
  if (!luaBlockAt(state)) return false;
  if (dispatch && view) {
    state.doc.descendants((node, pos) => {
      if (node.type === schema.nodes.lua_block) runLuaBlockAt(view, pos);
      return node.isBlock && !node.isTextblock;
    });
  }
  return true;
};

export const clearLuaBlock: Command = (state, dispatch, view) => {
  const at = luaBlockAt(state);
  if (!at || !hasResult(at.node)) return false;
  if (dispatch && view) clearLuaBlockAt(view, at.pos);
  return true;
};

/// Removes the block (code and results; Undo brings it back). The caret goes
/// to the next block, else the previous; a lone block becomes a paragraph.
export const deleteLuaBlock: Command = (state, dispatch) => {
  const at = luaBlockAt(state);
  if (!at) return false;
  if (dispatch) {
    const end = at.pos + at.node.nodeSize;
    // Its own Undo step, not merged with the typing just before.
    const tr = closeHistory(state.tr);
    if (state.doc.resolve(at.pos).parent.childCount === 1) tr.replaceWith(at.pos, end, schema.nodes.paragraph.create());
    else tr.delete(at.pos, end);
    tr.setSelection(Selection.near(tr.doc.resolve(Math.min(at.pos, tr.doc.content.size)), 1));
    dispatch(tr.scrollIntoView());
  }
  return true;
};

/// The lines the selection touches (a range ending at a line's start leaves
/// that line out), as offsets into the block's text.
function touchedLines(state: EditorState, node: PmNode, pos: number) {
  const from = state.selection.from - pos - 1;
  const to = state.selection.to - pos - 1;
  return lineRanges(node.textContent).filter(
    (r) => r.from <= to && r.to >= from && !(from < to && r.from === to && r.from !== from),
  );
}

const COMMENT = /^(\s*)-- ?/;

/// The lines to comment: the non-blank touched lines, else all touched.
function commentTargets(state: EditorState) {
  const at = luaBlockAt(state);
  if (!at) return null;
  const text = at.node.textContent;
  const touched = touchedLines(state, at.node, at.pos);
  const filled = touched.filter((r) => text.slice(r.from, r.to).trim());
  const lines = filled.length ? filled : touched;
  const commented = filled.length > 0 && filled.every((r) => COMMENT.test(text.slice(r.from, r.to)));
  return { ...at, text, lines, commented };
}

export const luaCommentLabel = (state: EditorState): string =>
  commentTargets(state)?.commented ? "Uncomment line(s)" : "Comment line(s)";

/// `-- ` before every touched line at their smallest indentation, or removes
/// it when they're all comments already.
export const toggleLuaComment: Command = (state, dispatch) => {
  const t = commentTargets(state);
  if (!t) return false;
  if (dispatch) {
    const start = t.pos + 1;
    const indent = Math.min(...t.lines.map((r) => t.text.slice(r.from, r.to).match(/^\s*/)![0].length));
    const tr = state.tr;
    for (const r of [...t.lines].reverse()) {
      const line = t.text.slice(r.from, r.to);
      const m = COMMENT.exec(line);
      if (t.commented && m) tr.delete(start + r.from + m[1].length, start + r.from + m[0].length);
      else if (!t.commented) tr.insertText("-- ", start + r.from + Math.min(indent, line.length));
    }
    dispatch(tr.scrollIntoView());
  }
  return true;
};

/// The error's line in the current code (`[from, to)` in the document), or null.
function errorLineRange(state: EditorState) {
  const at = luaBlockAt(state);
  const error = at?.node.attrs.error as string | null | undefined;
  const line = error ? luaErrorLine(error) : null;
  const range = at && line !== null ? lineRanges(at.node.textContent)[line - 1] : undefined;
  return at && range ? { from: at.pos + 1 + range.from, to: at.pos + 1 + range.to } : null;
}

/// Puts the caret at the end of the line the error names.
export const goToLuaError: Command = (state, dispatch) => {
  const range = errorLineRange(state);
  if (!range) return false;
  dispatch?.(state.tr.setSelection(TextSelection.create(state.doc, range.to)).scrollIntoView());
  return true;
};

export const hasLuaError = (state: EditorState): boolean => errorLineRange(state) !== null;

/// What "copy / insert result" uses: the value shown on the caret's line,
/// else the printed output (`=> ` markers dropped), else null.
export function luaResultAt(state: EditorState): string | null {
  const at = luaBlockAt(state);
  if (!at) return null;
  const value = lineValueAt(state, state.selection.head);
  if (value !== null) return value;
  const output = at.node.attrs.output as string | null;
  return output ? output.replace(/^=> /gm, "") : null;
}

export const copyLuaResult: Command = (state, dispatch) => {
  const result = luaResultAt(state);
  if (result === null || !navigator.clipboard) return false;
  if (dispatch) void navigator.clipboard.writeText(result);
  return true;
};

/// The result as paragraphs (one per line) after the block, caret at its end.
export const insertLuaResultBelow: Command = (state, dispatch) => {
  const at = luaBlockAt(state);
  const result = luaResultAt(state);
  if (!at || result === null) return false;
  if (dispatch) {
    const paras = result.split("\n").map((l) => schema.nodes.paragraph.create(null, l ? schema.text(l) : undefined));
    const after = at.pos + at.node.nodeSize;
    const tr = state.tr.insert(after, paras);
    const end = after + paras.reduce((n, p) => n + p.nodeSize, 0);
    dispatch(tr.setSelection(TextSelection.create(tr.doc, end - 1)).scrollIntoView());
  }
  return true;
};

/// Appends `snippet` to the end of the current block (its own line; a
/// blank last line is used), selecting its `select` text to type over, else
/// putting the caret after it. Never runs: that would run the code above too.
export function insertLuaSnippet(view: EditorView, snippet: LuaSnippet): boolean {
  const { state } = view;
  const at = luaBlockAt(state);
  if (!at) return false;
  const text = at.node.textContent;
  const start = at.pos + 1;
  const end = start + text.length;
  const lastLine = start + text.lastIndexOf("\n") + 1;
  const blankEnd = !state.doc.textBetween(lastLine, end).trim();
  const codeStart = blankEnd ? lastLine : end + 1;
  const tr = state.tr.insertText(blankEnd ? snippet.code : `\n${snippet.code}`, blankEnd ? lastLine : end, end);
  const sel = snippet.select ? snippet.code.indexOf(snippet.select) : -1;
  const selection =
    sel >= 0
      ? TextSelection.create(tr.doc, codeStart + sel, codeStart + sel + snippet.select!.length)
      : TextSelection.create(tr.doc, codeStart + snippet.code.length);
  view.dispatch(tr.setSelection(selection).scrollIntoView());
  return true;
}

/// Opens the completion list at the caret (also with nothing typed yet).
export const showLuaCompletions: Command = (state, dispatch, view) => {
  if (!luaBlockAt(state) || !state.selection.empty) return false;
  if (dispatch && view) openLuaCompletions(view);
  return true;
};

export const showLuaDocsAtCaret: Command = (state, dispatch, view) => {
  if (!luaDocTarget(state)) return false;
  if (dispatch && view) showLuaDocs(view);
  return true;
};

/// Tab right after a name (`pri`, `math.fl`, `math.`) opens the completions;
/// anywhere else Tab keeps indenting.
const completeAfterName: Command = (state, _dispatch, view) => {
  const sel = state.selection;
  if (!view || !sel.empty || sel.$from.parent.type !== schema.nodes.lua_block) return false;
  const before = sel.$from.parent.textContent.slice(0, sel.$from.parentOffset);
  if (!/(?:^|[^\w.])[A-Za-z_]\w*$|[A-Za-z_]\w*\.\w*$/.test(before)) return false;
  return openLuaCompletions(view);
};

/// Bold/italic/underline do nothing in code: keep the browser from trying.
const swallowInLua: Command = (state) => luaBlockAt(state) !== null;

/// Lua block keys (before the general editor keymaps).
export function luaKeymap(): Plugin {
  return keymap({
    "Mod-Enter": runFocusedLuaBlock,
    "Mod-Shift-Enter": runAllLuaBlocks,
    "Mod-Shift-Space": showLuaCompletions,
    Tab: completeAfterName,
    "Mod-b": swallowInLua,
    "Mod-i": swallowInLua,
    "Mod-u": swallowInLua,
  });
}
