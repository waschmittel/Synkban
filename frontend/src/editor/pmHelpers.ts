/// Small ProseMirror queries and edits shared by the description editor modules.

import type { Mark, MarkType, Node as PmNode, NodeType, ResolvedPos } from "prosemirror-model";
import { TextSelection, type EditorState, type Transaction } from "prosemirror-state";
import type { GapCursor } from "prosemirror-gapcursor";

export interface FoundNode {
  node: PmNode;
  /// Position before the node.
  pos: number;
  depth: number;
}

/// Node predicate matching any of the given type names.
export const named =
  (...names: string[]) =>
  (node: PmNode): boolean =>
    names.includes(node.type.name);

/// Innermost ancestor of the selection start matching `test`.
export function ancestorAt(state: EditorState, test: (node: PmNode) => boolean): FoundNode | null {
  const { $from } = state.selection;
  for (let d = $from.depth; d > 0; d--) {
    const node = $from.node(d);
    if (test(node)) return { node, pos: $from.before(d), depth: d };
  }
  return null;
}

/// Innermost ancestor matching `test` that contains the whole selection.
export function enclosingNode(state: EditorState, test: (node: PmNode) => boolean): FoundNode | null {
  const { $from, $to } = state.selection;
  for (let d = Math.min($from.depth, $to.depth); d > 0; d--) {
    const node = $from.node(d);
    if (test(node) && $from.before(d) === $to.before(d)) return { node, pos: $from.before(d), depth: d };
  }
  return null;
}

/// Whether the caret's (stored) marks or any part of the selection carry `type`.
export function markActive(state: EditorState, type: MarkType): boolean {
  const { from, $from, to, empty } = state.selection;
  if (empty) return !!type.isInSet(state.storedMarks || $from.marks());
  return state.doc.rangeHasMark(from, to, type);
}

/// The contiguous run of `mark` around `$pos` within its parent textblock.
export function markExtent($pos: ResolvedPos, mark: Mark): { from: number; to: number } {
  const parent = $pos.parent;
  let start = $pos.index();
  let end = $pos.indexAfter();
  while (start > 0 && mark.isInSet(parent.child(start - 1).marks)) start--;
  while (end < parent.childCount && mark.isInSet(parent.child(end).marks)) end++;
  return { from: $pos.posAtIndex(start), to: $pos.posAtIndex(end) };
}

/// Whether a node of `type` may be inserted at the gap cursor.
export function gapAccepts(gap: GapCursor, type: NodeType): boolean {
  const { $from } = gap;
  return $from.parent.canReplaceWith($from.index(), $from.index(), type);
}

/// Inserts `node` at `pos` and puts the caret `caretOffset` into it (1 = the
/// start of an inserted textblock).
export function insertWithCaret(tr: Transaction, pos: number, node: PmNode, caretOffset = 1): Transaction {
  tr.insert(pos, node);
  return tr.setSelection(TextSelection.create(tr.doc, pos + caretOffset));
}
