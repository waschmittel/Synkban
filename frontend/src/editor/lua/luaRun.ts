/// Running and clearing `lua_block`s (ADR-0028): results go to the node's
/// `{ output, error, ran_hash, values }` attributes. NodeViews register here
/// so a run can show "Running…" and find its block after edits.

import type { Node as PmNode } from "prosemirror-model";
import type { Command } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { hashLuaCode, runLua } from "./luaRunner";
import { schema } from "../schema";

export interface BlockController {
  getPos: () => number | undefined;
  setRunning: (running: boolean) => void;
}

const controllers = new WeakMap<Element, BlockController>();

export function registerLuaBlock(dom: Element, ctrl: BlockController): void {
  controllers.set(dom, ctrl);
}

export function unregisterLuaBlock(dom: Element): void {
  controllers.delete(dom);
}

function attrsEqual(a: PmNode["attrs"], b: Record<string, unknown>): boolean {
  return (
    a.output === b.output &&
    a.error === b.error &&
    a.ran_hash === b.ran_hash &&
    JSON.stringify(a.values) === JSON.stringify(b.values)
  );
}

/// Runs the `lua_block` at `pos` asynchronously and writes `{ output, error,
/// ran_hash, values }` back to the document if anything changed.
export function runLuaBlockAt(view: EditorView, pos: number): boolean {
  const node = view.state.doc.nodeAt(pos);
  if (!node || node.type !== schema.nodes.lua_block) return false;
  const dom = view.nodeDOM(pos);
  const ctrl = dom instanceof Element ? controllers.get(dom) : undefined;
  const code = node.textContent;
  const hash = hashLuaCode(code);

  ctrl?.setRunning(true);
  void runLua(code).then((res) => {
    ctrl?.setRunning(false);
    if (!view.dom.isConnected) return;
    const curPos = ctrl?.getPos() ?? pos;
    const current = view.state.doc.nodeAt(curPos);
    if (!current || current.type !== schema.nodes.lua_block) return;
    const nextAttrs = { output: res.output, error: res.error, ran_hash: hash, values: res.values };
    if (attrsEqual(current.attrs, nextAttrs)) return;
    view.dispatch(view.state.tr.setNodeMarkup(curPos, undefined, nextAttrs));
  });
  return true;
}

/// Clears the results of the `lua_block` at `pos`; false when there are none.
export function clearLuaBlockAt(view: EditorView, pos: number): boolean {
  const node = view.state.doc.nodeAt(pos);
  if (!node || node.type !== schema.nodes.lua_block) return false;
  const nextAttrs = { output: null, error: null, ran_hash: null, values: null };
  if (attrsEqual(node.attrs, nextAttrs)) return false;
  view.dispatch(view.state.tr.setNodeMarkup(pos, undefined, nextAttrs));
  return true;
}

/// ProseMirror command for `Mod-Enter` inside a `lua_block`.
export const runFocusedLuaBlock: Command = (state, dispatch, view) => {
  const { $from } = state.selection;
  if ($from.parent.type !== schema.nodes.lua_block) return false;
  if (dispatch && view) runLuaBlockAt(view, $from.before());
  return true;
};

