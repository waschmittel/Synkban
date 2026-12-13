/// Calculator-mode values at the ends of their lines and the error line's
/// highlight inside `lua_block`s (ADR-0028). Built from a block's attributes
/// when they change (a run, Clear, undo), otherwise carried through edits:
/// a value stays with its line (Enter at the line's end leaves it there,
/// typing there moves it along) until the next run.

import type { Node as PmNode } from "prosemirror-model";
import { Plugin, PluginKey, type EditorState, type Transaction } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import { schema, type LuaLineValue } from "../schema";
import { luaErrorLine } from "./luaErrors";

/// `[from, to)` offsets of each line of `text`, without the line break.
export function lineRanges(text: string): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  let from = 0;
  for (const line of text.split("\n")) {
    out.push({ from, to: from + line.length });
    from += line.length + 1;
  }
  return out;
}

/// A value anchored at a position inside its line; drawn at that line's end.
interface Anchor {
  pos: number;
  value: string;
}

interface ResultsState {
  anchors: Anchor[];
  /// Error-line highlights (inline decorations map with their text).
  errors: DecorationSet;
  decorations: DecorationSet;
}

function valueWidget(value: string): HTMLElement {
  const span = document.createElement("span");
  span.className = "lua-line-value";
  span.contentEditable = "false";
  span.textContent = value;
  return span;
}

function blockAnchors(node: PmNode, pos: number): Anchor[] {
  const lines = lineRanges(node.textContent);
  return ((node.attrs.values as LuaLineValue[] | null) ?? []).flatMap(({ line, value }) => {
    const range = lines[line - 1];
    return range ? [{ pos: pos + 1 + range.to, value }] : [];
  });
}

function blockErrors(node: PmNode, pos: number): Decoration[] {
  const error = node.attrs.error as string | null;
  const line = error === null ? null : luaErrorLine(error);
  const range = line === null ? undefined : lineRanges(node.textContent)[line - 1];
  if (!range || range.to === range.from) return [];
  return [Decoration.inline(pos + 1 + range.from, pos + 1 + range.to, { class: "lua-error-line" })];
}

/// Each `lua_block`'s position, keyed by its attrs object: ProseMirror keeps
/// that object while only the text changes, so a new one means new results.
function luaBlocks(doc: PmNode): Map<PmNode["attrs"], { node: PmNode; pos: number }> {
  const out = new Map<PmNode["attrs"], { node: PmNode; pos: number }>();
  doc.descendants((node, pos) => {
    if (node.type === schema.nodes.lua_block) out.set(node.attrs, { node, pos });
    return node.isBlock && !node.isTextblock;
  });
  return out;
}

/// The widgets at the ends of the anchors' lines, one per line.
function decorate(doc: PmNode, anchors: Anchor[], errors: DecorationSet): DecorationSet {
  const seen = new Set<number>();
  const widgets: Decoration[] = [];
  for (const { pos, value } of anchors) {
    const $pos = doc.resolve(pos);
    if ($pos.parent.type !== schema.nodes.lua_block) continue;
    const text = $pos.parent.textContent;
    const nl = text.indexOf("\n", $pos.parentOffset);
    const end = $pos.start() + (nl === -1 ? text.length : nl);
    if (seen.has(end)) continue;
    seen.add(end);
    widgets.push(
      Decoration.widget(end, () => valueWidget(value), { side: 1, ignoreSelection: true, key: `lua-value:${value}`, luaValue: value }),
    );
  }
  return errors.add(doc, widgets);
}

function build(doc: PmNode): ResultsState {
  const anchors: Anchor[] = [];
  const errors: Decoration[] = [];
  for (const { node, pos } of luaBlocks(doc).values()) {
    anchors.push(...blockAnchors(node, pos));
    errors.push(...blockErrors(node, pos));
  }
  const errorSet = DecorationSet.create(doc, errors);
  return { anchors, errors: errorSet, decorations: decorate(doc, anchors, errorSet) };
}

function apply(tr: Transaction, old: ResultsState, oldState: EditorState): ResultsState {
  if (!tr.docChanged) return old;
  const before = luaBlocks(oldState.doc);
  const changed = [...luaBlocks(tr.doc)].filter(([attrs]) => !before.has(attrs)).map(([, block]) => block);
  const inChanged = (pos: number) => changed.some(({ node, pos: at }) => pos > at && pos < at + node.nodeSize);

  // Map to the side before an insertion, so the anchor stays on its line.
  let anchors = old.anchors.flatMap(({ pos, value }) => {
    const mapped = tr.mapping.mapResult(pos, -1);
    return mapped.deletedAcross || inChanged(mapped.pos) ? [] : [{ pos: mapped.pos, value }];
  });
  let errors = old.errors.map(tr.mapping, tr.doc);
  for (const { node, pos } of changed) {
    anchors = anchors.concat(blockAnchors(node, pos));
    errors = errors.remove(errors.find(pos + 1, pos + node.nodeSize - 1)).add(tr.doc, blockErrors(node, pos));
  }
  anchors.sort((a, b) => a.pos - b.pos);
  return { anchors, errors, decorations: decorate(tr.doc, anchors, errors) };
}

const resultsKey = new PluginKey<ResultsState>("lua-results");

/// The value shown at the end of the line holding `pos`, or null.
export function lineValueAt(state: EditorState, pos: number): string | null {
  const results = resultsKey.getState(state);
  const $pos = state.doc.resolve(pos);
  if (!results || $pos.parent.type !== schema.nodes.lua_block) return null;
  const text = $pos.parent.textContent;
  const nl = text.indexOf("\n", $pos.parentOffset);
  const end = $pos.start() + (nl === -1 ? text.length : nl);
  const [widget] = results.decorations.find(end, end, (spec) => typeof spec.luaValue === "string");
  return widget ? (widget.spec.luaValue as string) : null;
}

/// ProseMirror plugin rendering run results inside the code of `lua_block`s.
export function luaResultsPlugin(): Plugin<ResultsState> {
  return new Plugin<ResultsState>({
    key: resultsKey,
    state: {
      init: (_cfg, state) => build(state.doc),
      apply: (tr, old, oldState) => apply(tr, old, oldState),
    },
    props: {
      decorations(state) {
        return this.getState(state)?.decorations;
      },
    },
  });
}
