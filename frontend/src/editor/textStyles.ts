/// Text style (block type) commands behind `TEXT_STYLES` in `schema.ts`: the
/// toolbar dropdown and the Accel+K menu. Beyond `setBlockType`, a style can
/// be chosen at a gap cursor, splits a multi-line code block into one block
/// per line, and merges several selected textblocks into one code block.

import type { Attrs, Node as PmNode, NodeType } from "prosemirror-model";
import { type Command, type EditorState, type Selection, TextSelection, type Transaction } from "prosemirror-state";
import { setBlockType } from "prosemirror-commands";
import { GapCursor } from "prosemirror-gapcursor";
import { gapAccepts, insertWithCaret } from "./pmHelpers";

type Dispatch = ((tr: Transaction) => void) | undefined;

/// The selection end, not counting a block the selection merely enters at
/// its very start.
function selectionEnd(state: EditorState): number {
  const { from, to, $to } = state.selection;
  return $to.parentOffset === 0 && to > from ? Math.max(from, $to.before()) : to;
}

/// Whether the selected node, or every textblock in the selection, has this style.
export function isTextStyleActive(state: EditorState, nodeType: NodeType, attrs: Attrs | null): boolean {
  // Without style attrs only the type counts (a run Lua block keeps its results in attrs).
  const is = (node: PmNode) => (attrs ? node.hasMarkup(nodeType, attrs) : node.type === nodeType);
  const sel = state.selection as Selection & { node?: PmNode };
  if (sel.node) return is(sel.node);
  if (sel instanceof GapCursor) return false;
  const { from, $from, $to } = sel;
  if ($from.sameParent($to) && $from.parent.isTextblock) {
    return is($from.parent);
  }
  let saw = false;
  let all = true;
  state.doc.nodesBetween(from, selectionEnd(state), (node) => {
    if (!node.isTextblock) return true;
    saw = true;
    if (!is(node)) all = false;
    return false;
  });
  return saw && all;
}

/// Turns a multi-line code block into one textblock per line: the lines the
/// selection touches get `nodeType`, the others become paragraphs.
function splitCodeBlockToTextblocks(state: EditorState, dispatch: Dispatch, nodeType: NodeType, attrs: Attrs | null): boolean {
  const sel = state.selection;
  if (!(sel instanceof TextSelection)) return false;
  const { $from, $to } = sel;
  if (!$from.sameParent($to) || !$from.parent.type.spec.code || nodeType.spec.code) return false;
  const text = $from.parent.textContent;
  if (!text.includes("\n") || $from.depth < 1) return false;
  const parent = $from.node($from.depth - 1);
  const idx = $from.index($from.depth - 1);
  if (!parent.canReplaceWith(idx, idx + 1, nodeType)) return false;

  if (dispatch) {
    const blockStart = $from.before();
    const fromOff = sel.from - $from.start();
    const toOff = sel.to - $from.start();
    const paraType = state.schema.nodes.paragraph;
    const nodes: PmNode[] = [];

    let offset = 0;
    let outPos = blockStart;
    let newFrom = blockStart + 1;
    let newTo = blockStart + 1;

    for (const line of text.split("\n")) {
      const lineStart = offset;
      const lineEnd = offset + line.length;
      const touched = fromOff <= lineEnd && toOff >= lineStart;
      const type = nodeType === paraType || touched ? nodeType : paraType;
      const node = type.create(type === nodeType ? attrs : null, line ? [state.schema.text(line)] : undefined);
      nodes.push(node);
      if (fromOff >= lineStart && fromOff <= lineEnd) newFrom = outPos + 1 + (fromOff - lineStart);
      if (toOff >= lineStart && toOff <= lineEnd) newTo = outPos + 1 + (toOff - lineStart);
      outPos += node.nodeSize;
      offset = lineEnd + 1;
    }

    const forward = sel.anchor <= sel.head;
    const tr = state.tr.replaceWith(blockStart, $from.after(), nodes);
    tr.setSelection(TextSelection.create(tr.doc, forward ? newFrom : newTo, forward ? newTo : newFrom));
    dispatch(tr.scrollIntoView());
  }
  return true;
}

/// Joins two or more selected sibling textblocks into one code block, a line each.
function mergeSiblingBlocksToCode(state: EditorState, dispatch: Dispatch, nodeType: NodeType, attrs: Attrs | null): boolean {
  if (!nodeType.spec.code) return false;
  const { from } = state.selection;
  const end = selectionEnd(state);
  if (from >= end) return false;
  const $start = state.doc.resolve(from);
  const $end = state.doc.resolve(end);
  const shared = $start.sharedDepth(end);
  const parent = $start.node(shared);
  const startIdx = $start.index(shared);
  const endIdx = $end.depth > shared ? $end.index(shared) + 1 : $end.index(shared);
  if (endIdx - startIdx < 2) return false;
  for (let i = startIdx; i < endIdx; i++) {
    if (!parent.child(i).isTextblock) return false;
  }
  if (!parent.canReplaceWith(startIdx, endIdx, nodeType)) return false;

  if (dispatch) {
    const replaceFrom = $start.posAtIndex(startIdx, shared);
    const replaceTo = $start.posAtIndex(endIdx, shared);
    const lines: string[] = [];
    for (let i = startIdx; i < endIdx; i++) lines.push(parent.child(i).textContent);
    const joined = lines.join("\n");
    const node = nodeType.create(attrs, joined ? [state.schema.text(joined)] : undefined);
    const tr = state.tr.replaceWith(replaceFrom, replaceTo, node);
    tr.setSelection(TextSelection.create(tr.doc, replaceFrom + 1, replaceFrom + 1 + joined.length));
    dispatch(tr.scrollIntoView());
  }
  return true;
}

/// Gives the selection's blocks this style; false when not possible or
/// already that style.
export function setTextStyle(nodeType: NodeType, attrs: Attrs | null): Command {
  const baseCmd = setBlockType(nodeType, attrs);
  return (state, dispatch, view) => {
    if (state.selection instanceof GapCursor) {
      if (!gapAccepts(state.selection, nodeType)) return false;
      if (dispatch) dispatch(insertWithCaret(state.tr, state.selection.from, nodeType.create(attrs)).scrollIntoView());
      return true;
    }
    if (isTextStyleActive(state, nodeType, attrs)) return false;
    if (splitCodeBlockToTextblocks(state, dispatch, nodeType, attrs)) return true;
    if (mergeSiblingBlocksToCode(state, dispatch, nodeType, attrs)) return true;
    return baseCmd(state, dispatch, view);
  };
}
