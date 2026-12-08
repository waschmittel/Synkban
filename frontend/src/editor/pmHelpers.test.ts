import { describe, expect, it } from "vitest";
import { EditorState, TextSelection } from "prosemirror-state";
import { GapCursor } from "prosemirror-gapcursor";
import type { Node as PmNode } from "prosemirror-model";
import { schema } from "./schema";
import {
  ancestorAt,
  enclosingNode,
  gapAccepts,
  insertWithCaret,
  markActive,
  markExtent,
  named,
} from "./pmHelpers";

const p = (...text: (string | PmNode)[]) =>
  schema.node("paragraph", null, text.map((t) => (typeof t === "string" ? schema.text(t) : t)));
const at = (doc: PmNode, from: number, to = from) =>
  EditorState.create({ doc, selection: TextSelection.create(doc, from, to) });

// quote > [p("ab"), list > item > p("cd")]
const nested = schema.node("doc", null, [
  schema.node("blockquote", null, [
    p("ab"),
    schema.node("bullet_list", null, [schema.node("list_item", null, [p("cd")])]),
  ]),
]);

describe("ancestorAt", () => {
  it("finds the innermost matching ancestor of the selection start", () => {
    const found = ancestorAt(at(nested, 8), named("list_item", "blockquote"))!;
    expect(found.node.type.name).toBe("list_item");
    expect(found.depth).toBe(3);
    expect(nested.nodeAt(found.pos)!.type.name).toBe("list_item");
    expect(ancestorAt(at(nested, 2), named("list_item"))).toBeNull();
  });
});

describe("enclosingNode", () => {
  it("only returns an ancestor holding the whole selection", () => {
    expect(enclosingNode(at(nested, 8, 9), named("list_item"))?.node.type.name).toBe("list_item");
    // From the paragraph into the list: only the quote holds both ends.
    expect(enclosingNode(at(nested, 2, 8), named("list_item"))).toBeNull();
    expect(enclosingNode(at(nested, 2, 8), named("list_item", "blockquote"))).toMatchObject({ pos: 0, depth: 1 });
  });
});

describe("markActive", () => {
  const strong = schema.marks.strong;
  const doc = schema.node("doc", null, [p("a", schema.text("bc", [strong.create()]), "d")]);

  it("checks the caret's marks, stored marks and any part of a range", () => {
    expect(markActive(at(doc, 3), strong)).toBe(true);
    expect(markActive(at(doc, 1), strong)).toBe(false);
    const stored = at(doc, 1);
    expect(markActive(stored.apply(stored.tr.addStoredMark(strong.create())), strong)).toBe(true);
    expect(markActive(at(doc, 1, 3), strong)).toBe(true);
    expect(markActive(at(doc, 4, 5), strong)).toBe(false);
  });
});

describe("markExtent", () => {
  it("spans adjacent text nodes carrying the same mark", () => {
    const link = schema.marks.link.create({ href: "https://a.b" });
    const doc = schema.node("doc", null, [
      p("x", schema.text("li", [link]), schema.text("nk", [link, schema.marks.strong.create()]), "y"),
    ]);
    expect(markExtent(doc.resolve(3), link)).toEqual({ from: 2, to: 6 });
    expect(markExtent(doc.resolve(5), link)).toEqual({ from: 2, to: 6 });
  });
});

describe("gapAccepts / insertWithCaret", () => {
  it("inserts at a gap cursor and puts the caret into the new block", () => {
    const doc = schema.node("doc", null, [schema.node("code_block", null, [schema.text("x")])]);
    const gap = new GapCursor(doc.resolve(doc.content.size));
    expect(gapAccepts(gap, schema.nodes.paragraph)).toBe(true);
    expect(gapAccepts(gap, schema.nodes.list_item)).toBe(false);

    const state = EditorState.create({ doc, selection: gap });
    const tr = insertWithCaret(state.tr, gap.from, schema.nodes.paragraph.create());
    expect(tr.doc.child(1).type.name).toBe("paragraph");
    expect(tr.selection.from).toBe(gap.from + 1);
    expect(tr.selection.$from.parent.type.name).toBe("paragraph");

    const alert = schema.nodes.alert.create({ kind: "note" }, [schema.nodes.paragraph.create()]);
    const tr2 = insertWithCaret(state.tr, gap.from, alert, 2);
    expect(tr2.selection.$from.node(1).type.name).toBe("alert");
    expect(tr2.selection.$from.parent.type.name).toBe("paragraph");
  });
});
