import { describe, expect, it } from "vitest";
import { EditorState, TextSelection } from "prosemirror-state";
import { GapCursor } from "prosemirror-gapcursor";
import type { Node as PmNode } from "prosemirror-model";
import { schema } from "./schema";
import { isTextStyleActive, setTextStyle } from "./textStyles";

const heading2 = setTextStyle(schema.nodes.heading, { level: 2 });
const codeBlock = setTextStyle(schema.nodes.code_block, null);
const p = (text: string) => schema.node("paragraph", null, text ? [schema.text(text)] : []);

function apply(state: EditorState, cmd: typeof heading2): EditorState {
  let next = state;
  expect(cmd(state, (tr) => (next = state.apply(tr)))).toBe(true);
  return next;
}

const blocks = (doc: PmNode) => doc.children.map((n) => [n.type.name, n.textContent]);

describe("setTextStyle", () => {
  it("splits a code block: touched lines get the style, the others become paragraphs", () => {
    const doc = schema.node("doc", null, [schema.node("code_block", null, [schema.text("one\ntwo\nthree")])]);
    // Selection inside "two".
    const state = EditorState.create({ doc, selection: TextSelection.create(doc, 6, 7) });
    const next = apply(state, heading2);
    expect(blocks(next.doc)).toEqual([
      ["paragraph", "one"],
      ["heading", "two"],
      ["paragraph", "three"],
    ]);
    expect(next.selection.$from.parent.textContent).toBe("two");
    expect(next.selection.to - next.selection.from).toBe(1);
  });

  it("merges selected sibling textblocks into one code block, a line each", () => {
    const doc = schema.node("doc", null, [p("a"), p(""), p("c")]);
    const state = EditorState.create({ doc, selection: TextSelection.create(doc, 1, doc.content.size - 1) });
    const next = apply(state, codeBlock);
    expect(blocks(next.doc)).toEqual([["code_block", "a\n\nc"]]);
    expect(isTextStyleActive(next, schema.nodes.code_block, null)).toBe(true);
  });

  it("counts a Lua block that has run (results in its attrs) as a Lua block", () => {
    const ran = { output: "", error: null, ran_hash: "deadbeef", values: [{ line: 1, value: "2" }] };
    const doc = schema.node("doc", null, [schema.node("lua_block", ran, [schema.text("1 + 1")])]);
    const state = EditorState.create({ doc, selection: TextSelection.create(doc, 2) });
    expect(isTextStyleActive(state, schema.nodes.lua_block, null)).toBe(true);
    expect(isTextStyleActive(state, schema.nodes.heading, { level: 2 })).toBe(false);
  });

  it("does not count a block the selection only enters at its start", () => {
    const doc = schema.node("doc", null, [schema.node("heading", { level: 2 }, [schema.text("h")]), p("x")]);
    // From inside the heading to the very start of the paragraph.
    const state = EditorState.create({ doc, selection: TextSelection.create(doc, 1, 4) });
    expect(isTextStyleActive(state, schema.nodes.heading, { level: 2 })).toBe(true);
    expect(heading2(state)).toBe(false);
  });

  it("inserts a block of the style at a gap cursor", () => {
    const doc = schema.node("doc", null, [schema.node("code_block", null, [schema.text("x")])]);
    const state = EditorState.create({ doc, selection: new GapCursor(doc.resolve(0)) });
    const next = apply(state, heading2);
    expect(blocks(next.doc)).toEqual([["heading", ""], ["code_block", "x"]]);
    expect(next.selection.$from.parent.type.name).toBe("heading");
  });
});
