// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { GapCursor } from "prosemirror-gapcursor";
import type { Node as PmNode } from "prosemirror-model";
import { EditorState, TextSelection, type Command } from "prosemirror-state";
import { CellSelection } from "prosemirror-tables";
import { schema } from "./proseEditor";
import { createMatrix, createTable } from "./tables";
import {
  blockEscapeKeymap,
  clampGapCursor,
  clearEmptyCodeBlock,
  exitCodeOnTripleEnter,
  inEscapableBlock,
  indentCodeBlock,
  indentSelection,
  insertParagraphAbove,
  insertParagraphBelow,
  isValidGapCursor,
  liftEmptyQuoteOrAlert,
  newlineKeepIndent,
  outdentSelection,
} from "./blockEscape";

const p = (text = "") => schema.node("paragraph", null, text ? [schema.text(text)] : []);
const code = (text = "") => schema.node("code_block", null, text ? [schema.text(text)] : []);
const lua = (text = "") => schema.node("lua_block", null, text ? [schema.text(text)] : []);
const quote = (text = "q") => schema.node("blockquote", null, [p(text)]);
const list = (ordered: boolean, text = "item") =>
  schema.node(ordered ? "ordered_list" : "bullet_list", null, [schema.node("list_item", null, [p(text)])]);

const stateWith = (...blocks: PmNode[]) =>
  EditorState.create({ doc: schema.node("doc", null, blocks) });

function run(state: EditorState, cmd: Command): { ok: boolean; state: EditorState } {
  let next = state;
  const ok = cmd(state, (tr) => (next = state.apply(tr)));
  return { ok, state: next };
}

function caretAtText(state: EditorState, needle: string, offsetFromEnd = 0): EditorState {
  let pos = -1;
  state.doc.descendants((n, p) => {
    if (n.isText && n.text === needle) pos = p + needle.length - offsetFromEnd;
    return true;
  });
  if (pos < 0) throw new Error(`text "${needle}" not found`);
  return state.apply(state.tr.setSelection(TextSelection.create(state.doc, pos)));
}

describe("GapCursor rules on schema blocks", () => {
  it("allows gap cursors before and after code_block, lua_block, blockquote, lists, and table", () => {
    for (const node of [
      code("x"),
      lua("x"),
      quote("x"),
      list(false, "x"),
      list(true, "x"),
      createTable(schema, 2, 2),
    ]) {
      const s = stateWith(node);
      expect(isValidGapCursor(s.doc.resolve(0)), `${node.type.name} start`).toBe(true);
      expect(isValidGapCursor(s.doc.resolve(s.doc.content.size)), `${node.type.name} end`).toBe(true);
    }
  });

  it("allows gap cursor between adjacent closed blocks, but not next to a paragraph", () => {
    const table = createTable(schema, 2, 2);
    const adj = stateWith(table, code("x"));
    expect(isValidGapCursor(adj.doc.resolve(table.nodeSize))).toBe(true);

    const withPara = stateWith(p("hi"), code("x"));
    expect(isValidGapCursor(withPara.doc.resolve(0))).toBe(false);
    expect(isValidGapCursor(withPara.doc.resolve(withPara.doc.child(0).nodeSize))).toBe(false);
    expect(isValidGapCursor(withPara.doc.resolve(withPara.doc.content.size))).toBe(true);
  });

  it("disallows gap cursor inside list_item after a nested list", () => {
    const nested = list(false, "inner");
    const outerItem = schema.node("list_item", null, [p("outer"), nested]);
    const doc = schema.node("doc", null, [schema.node("bullet_list", null, [outerItem])]);
    // Position inside outer list_item right after the nested list: 1 (bullet_list) + 1 (list_item) + p.nodeSize + nested.nodeSize
    const afterNested = 2 + p("outer").nodeSize + nested.nodeSize;
    expect(doc.resolve(afterNested).parent.type.name).toBe("list_item");
    expect(isValidGapCursor(doc.resolve(afterNested))).toBe(false);
  });
});

describe("insertParagraphAbove / insertParagraphBelow", () => {
  it("works on code_block, lua_block, blockquote, bullet_list, ordered_list, table, and matrix", () => {
    for (const node of [
      code("abc"),
      lua("abc"),
      quote("abc"),
      list(false, "abc"),
      list(true, "abc"),
      createTable(schema, 2, 2),
      createMatrix(schema, 2, 2),
    ]) {
      let s = stateWith(node);
      s = s.apply(s.tr.setSelection(TextSelection.near(s.doc.resolve(1), 1)));
      if (node.type === schema.nodes.table && isFirstCellCorner(node)) {
        // Select (0, 1) for matrix.
        s = s.apply(s.tr.setSelection(TextSelection.near(s.doc.resolve(s.doc.child(0).child(0).child(0).nodeSize + 2), 1)));
      }
      expect(inEscapableBlock(s), node.type.name).toBe(true);

      const above = run(s, insertParagraphAbove);
      expect(above.ok).toBe(true);
      expect(above.state.doc.childCount).toBe(2);
      expect(above.state.doc.child(0).type.name).toBe("paragraph");
      expect(above.state.selection.$from.before(1)).toBe(0);

      const below = run(s, insertParagraphBelow);
      expect(below.ok).toBe(true);
      expect(below.state.doc.childCount).toBe(2);
      expect(below.state.doc.child(1).type.name).toBe("paragraph");
      expect(below.state.selection.$from.before(1)).toBe(node.nodeSize);
    }
  });

  it("works with a CellSelection inside a table", () => {
    const table = createTable(schema, 2, 2);
    const s0 = stateWith(table);
    const firstCell = s0.doc.resolve(2); // inside table (1) -> row (2) -> before first cell
    const s = s0.apply(s0.tr.setSelection(new CellSelection(firstCell, firstCell)));
    expect(inEscapableBlock(s)).toBe(true);

    const above = run(s, insertParagraphAbove);
    expect(above.ok).toBe(true);
    expect(above.state.doc.child(0).type.name).toBe("paragraph");

    const below = run(s, insertParagraphBelow);
    expect(below.ok).toBe(true);
    expect(below.state.doc.child(1).type.name).toBe("paragraph");
  });

  it("returns false for paragraph, heading, and GapCursor", () => {
    for (const node of [p("text"), schema.node("heading", { level: 1 }, [schema.text("h")])]) {
      let s = stateWith(node);
      s = s.apply(s.tr.setSelection(TextSelection.create(s.doc, 1)));
      expect(inEscapableBlock(s)).toBe(false);
      expect(insertParagraphAbove(s)).toBe(false);
      expect(insertParagraphBelow(s)).toBe(false);
    }

    const gapState = stateWith(code("x"));
    const withGap = gapState.apply(gapState.tr.setSelection(new GapCursor(gapState.doc.resolve(0))));
    expect(inEscapableBlock(withGap)).toBe(false);
    expect(insertParagraphAbove(withGap)).toBe(false);
    expect(insertParagraphBelow(withGap)).toBe(false);
  });
});

function isFirstCellCorner(node: PmNode): boolean {
  return !!node.attrs.matrix;
}

describe("code block Enter / Backspace ergonomics", () => {
  it("exits a code block on a blank trailing line (2 trailing newlines + Enter)", () => {
    // 0 or 1 trailing newline stays inside the code block (allows blank lines inside code).
    expect(exitCodeOnTripleEnter(caretAtText(stateWith(code("let x = 1;")), "let x = 1;"))).toBe(false);
    expect(exitCodeOnTripleEnter(caretAtText(stateWith(code("let x = 1;\n")), "let x = 1;\n"))).toBe(false);

    // \n\n not at the cursor/end returns false.
    const mid = caretAtText(stateWith(code("a\n\nb")), "a\n\nb", 1);
    expect(exitCodeOnTripleEnter(mid)).toBe(false);

    // Cursor at end with trailing \n\n exits into a new paragraph below and strips \n\n.
    const ready = caretAtText(stateWith(code("let x = 1;\n\n")), "let x = 1;\n\n");
    const res = run(ready, exitCodeOnTripleEnter);
    expect(res.ok).toBe(true);
    expect(res.state.doc.childCount).toBe(2);
    expect(res.state.doc.child(0).textContent).toBe("let x = 1;");
    expect(res.state.doc.child(1).type.name).toBe("paragraph");
    expect(res.state.selection.$from.parent.type.name).toBe("paragraph");
    expect(res.state.selection.$from.before(1)).toBe(res.state.doc.child(0).nodeSize);
  });

  it("exits on a blank trailing line when the blank lines carry indentation", () => {
    const ready = caretAtText(stateWith(lua("  x = 1\n\n  ")), "  x = 1\n\n  ");
    const res = run(ready, exitCodeOnTripleEnter);
    expect(res.ok).toBe(true);
    expect(res.state.doc.child(0).textContent).toBe("  x = 1");
    expect(res.state.doc.child(1).type.name).toBe("paragraph");
    // One indented blank line isn't enough.
    expect(exitCodeOnTripleEnter(caretAtText(stateWith(lua("  x\n  ")), "  x\n  "))).toBe(false);
  });

  describe("newlineKeepIndent (Enter in code and Lua blocks)", () => {
    /// Presses Enter at `offset` into the single block's text (or over `to`).
    const enter = (block: PmNode, offset: number, to = offset) => {
      const s = stateWith(block);
      const sel = s.apply(s.tr.setSelection(TextSelection.create(s.doc, 1 + offset, 1 + to)));
      const res = run(sel, newlineKeepIndent);
      expect(res.ok).toBe(true);
      return { text: res.state.doc.textContent, caret: res.state.selection.head - 1 };
    };

    it("starts the new line with the current line's indentation, in code and Lua blocks", () => {
      expect(enter(lua("for i = 1, 3 do\n  print(i)"), 26)).toEqual({ text: "for i = 1, 3 do\n  print(i)\n  ", caret: 29 });
      expect(enter(code("\tif (x) {"), 9)).toEqual({ text: "\tif (x) {\n\t", caret: 11 });
      expect(enter(lua("x = 1"), 5)).toEqual({ text: "x = 1\n", caret: 6 });
    });

    it("splits mid-line keeping the indentation, and replaces a selection", () => {
      expect(enter(lua("  a = 1 b = 2"), 8)).toEqual({ text: "  a = 1 \n  b = 2", caret: 11 });
      expect(enter(lua("  ab"), 3, 4)).toEqual({ text: "  a\n  ", caret: 6 });
    });

    it("in a line's indentation or on a blank line, moves the line down (no trailing whitespace)", () => {
      expect(enter(lua("x\n    "), 6)).toEqual({ text: "x\n\n    ", caret: 7 });
      expect(enter(lua("    x"), 2)).toEqual({ text: "\n    x", caret: 3 });
      expect(enter(lua("    x"), 0)).toEqual({ text: "\n    x", caret: 1 });
    });

    it("leaves other blocks to the default Enter", () => {
      const s = stateWith(p("  text"));
      expect(newlineKeepIndent(s.apply(s.tr.setSelection(TextSelection.create(s.doc, 7))))).toBe(false);
    });
  });

  it("converts an empty code block to a paragraph on Backspace, and ignores non-empty ones", () => {
    const empty = stateWith(code());
    const sEmpty = empty.apply(empty.tr.setSelection(TextSelection.create(empty.doc, 1)));
    const res = run(sEmpty, clearEmptyCodeBlock);
    expect(res.ok).toBe(true);
    expect(res.state.doc.child(0).type.name).toBe("paragraph");

    const nonEmpty = stateWith(code("x"));
    const sStart = nonEmpty.apply(nonEmpty.tr.setSelection(TextSelection.create(nonEmpty.doc, 1)));
    expect(clearEmptyCodeBlock(sStart)).toBe(false);
  });

  it("clamps boundary GapCursor arrows without blocking mid-document gaps or TextSelections", () => {
    const first = code("a");
    const second = code("b");
    const s = stateWith(first, second);
    const atStart = s.apply(s.tr.setSelection(new GapCursor(s.doc.resolve(0))));
    const atMid = s.apply(s.tr.setSelection(new GapCursor(s.doc.resolve(first.nodeSize))));
    const atEnd = s.apply(s.tr.setSelection(new GapCursor(s.doc.resolve(s.doc.content.size))));
    const textSel = s.apply(s.tr.setSelection(TextSelection.create(s.doc, 1)));

    expect(clampGapCursor(-1)(atStart)).toBe(true);
    expect(clampGapCursor(1)(atStart)).toBe(false);
    expect(clampGapCursor(-1)(atEnd)).toBe(false);
    expect(clampGapCursor(1)(atEnd)).toBe(true);
    expect(clampGapCursor(-1)(atMid)).toBe(false);
    expect(clampGapCursor(1)(atMid)).toBe(false);
    expect(clampGapCursor(-1)(textSel)).toBe(false);
    expect(clampGapCursor(1)(textSel)).toBe(false);
  });
});

describe("indentCodeBlock (Tab / Shift+Tab)", () => {
  it("indents and unindents the current line at start, middle, end, and on an empty line", () => {
    for (const [text, offset] of [
      ["", 0],
      ["abc", 0],
      ["abc", 1],
      ["abc", 3],
    ] as const) {
      const s0 = stateWith(code(text));
      const pos0 = 1 + offset;
      const s = s0.apply(s0.tr.setSelection(TextSelection.create(s0.doc, pos0)));

      const indented = run(s, indentCodeBlock(1));
      expect(indented.ok).toBe(true);
      expect(indented.state.doc.child(0).textContent).toBe(`  ${text}`);
      expect(indented.state.selection.from).toBe(pos0 + 2);

      const unindented = run(indented.state, indentCodeBlock(-1));
      expect(unindented.ok).toBe(true);
      expect(unindented.state.doc.child(0).textContent).toBe(text);
      expect(unindented.state.selection.from).toBe(pos0);
    }
  });

  it("indents and unindents all non-empty selected lines in forward and backward selections", () => {
    const raw = "one\n\ntwo\nthree";
    const s0 = stateWith(code(raw));
    // Forward selection spanning from col 0 of "one" to end of "three".
    const fwd = s0.apply(s0.tr.setSelection(TextSelection.create(s0.doc, 1, 1 + raw.length)));
    const fwdIndented = run(fwd, indentCodeBlock(1));
    expect(fwdIndented.ok).toBe(true);
    expect(fwdIndented.state.doc.child(0).textContent).toBe("  one\n\n  two\n  three");
    expect(fwdIndented.state.selection.anchor).toBe(1);
    expect(fwdIndented.state.selection.head).toBe(1 + "  one\n\n  two\n  three".length);

    const fwdUnindented = run(fwdIndented.state, indentCodeBlock(-1));
    expect(fwdUnindented.state.doc.child(0).textContent).toBe(raw);
    expect(fwdUnindented.state.selection.anchor).toBe(1);
    expect(fwdUnindented.state.selection.head).toBe(1 + raw.length);

    // Backward selection from end of "three" back to col 0 of "one".
    const bwd = s0.apply(s0.tr.setSelection(TextSelection.create(s0.doc, 1 + raw.length, 1)));
    const bwdIndented = run(bwd, indentCodeBlock(1));
    expect(bwdIndented.state.doc.child(0).textContent).toBe("  one\n\n  two\n  three");
    expect(bwdIndented.state.selection.anchor).toBe(1 + "  one\n\n  two\n  three".length);
    expect(bwdIndented.state.selection.head).toBe(1);
  });

  it("does not indent a following line when the selection ends right after its newline", () => {
    const s0 = stateWith(code("line1\nline2"));
    const s = s0.apply(s0.tr.setSelection(TextSelection.create(s0.doc, 1, 1 + "line1\n".length)));
    const res = run(s, indentCodeBlock(1));
    expect(res.state.doc.child(0).textContent).toBe("  line1\nline2");
  });

  it("strips 2 spaces, 1 space, or 1 tab, and stays a no-op without dispatching when unindented", () => {
    const s0 = stateWith(code("  two\n one\n\ttab\nzero"));
    const s = s0.apply(s0.tr.setSelection(TextSelection.create(s0.doc, 1, 1 + s0.doc.child(0).content.size)));
    const res = run(s, indentCodeBlock(-1));
    expect(res.ok).toBe(true);
    expect(res.state.doc.child(0).textContent).toBe("two\none\ntab\nzero");

    let dispatched = false;
    const ok = indentCodeBlock(-1)(res.state, () => {
      dispatched = true;
    });
    expect(ok).toBe(true);
    expect(dispatched).toBe(false);
  });

  it("returns false outside a code block or across multiple blocks", () => {
    const pState = stateWith(p("hello"));
    const inPara = pState.apply(pState.tr.setSelection(TextSelection.create(pState.doc, 2)));
    expect(indentCodeBlock(1)(inPara)).toBe(false);
    expect(indentCodeBlock(-1)(inPara)).toBe(false);

    const multi = stateWith(code("a"), p("b"));
    const cross = multi.apply(multi.tr.setSelection(TextSelection.create(multi.doc, 1, 5)));
    expect(indentCodeBlock(1)(cross)).toBe(false);
  });
});

describe("indentSelection / outdentSelection / container unindent", () => {
  const bq = (...children: any[]) => schema.nodes.blockquote.create(null, children);
  const alert = (kind: string, ...children: any[]) => schema.nodes.alert.create({ kind }, children);
  const li = (text: string) => schema.nodes.list_item.create(null, p(text));
  const ul = (...items: any[]) => schema.nodes.bullet_list.create(null, items);

  it("outdents a blockquote and an alert to a normal paragraph", () => {
    const qState = stateWith(bq(p("cited")));
    const inQuote = qState.apply(qState.tr.setSelection(TextSelection.create(qState.doc, 3)));
    expect(indentSelection(inQuote)).toBe(false);
    const qRes = run(inQuote, outdentSelection);
    expect(qRes.ok).toBe(true);
    expect(qRes.state.doc.child(0).type).toBe(schema.nodes.paragraph);
    expect(qRes.state.doc.child(0).textContent).toBe("cited");

    const aState = stateWith(alert("note", p("heads up")));
    const inAlert = aState.apply(aState.tr.setSelection(TextSelection.create(aState.doc, 3)));
    const aRes = run(inAlert, outdentSelection);
    expect(aRes.ok).toBe(true);
    expect(aRes.state.doc.child(0).type).toBe(schema.nodes.paragraph);
    expect(aRes.state.doc.child(0).textContent).toBe("heads up");
  });

  it("indents and outdents list items, and lifts a list inside a quote step by step", () => {
    const lState = stateWith(ul(li("one"), li("two")));
    // Caret in "two"
    const posTwo = 1 + lState.doc.child(0).child(0).nodeSize + 2;
    const inTwo = lState.apply(lState.tr.setSelection(TextSelection.create(lState.doc, posTwo)));
    const nested = run(inTwo, indentSelection);
    expect(nested.ok).toBe(true);
    expect(nested.state.doc.child(0).child(0).childCount).toBe(2);

    const liftedOnce = run(nested.state, outdentSelection);
    expect(liftedOnce.ok).toBe(true);
    expect(liftedOnce.state.doc.child(0).childCount).toBe(2);

    const liftedTwice = run(liftedOnce.state, outdentSelection);
    expect(liftedTwice.ok).toBe(true);
    expect(liftedTwice.state.doc.child(1).type).toBe(schema.nodes.paragraph);
    expect(liftedTwice.state.doc.child(1).textContent).toBe("two");
  });

  it("liftEmptyQuoteOrAlert lifts at start of empty or first block, not second non-empty block", () => {
    const s0 = stateWith(bq(p("first"), p("second")));
    // Start of "first": doc(0) -> blockquote(1) -> p(2)
    const atFirst = s0.apply(s0.tr.setSelection(TextSelection.create(s0.doc, 2)));
    const resFirst = run(atFirst, liftEmptyQuoteOrAlert);
    expect(resFirst.ok).toBe(true);
    expect(resFirst.state.doc.child(0).type).toBe(schema.nodes.paragraph);
    expect(resFirst.state.doc.child(0).textContent).toBe("first");
    expect(resFirst.state.doc.child(1).type).toBe(schema.nodes.blockquote);

    // Start of "second" (non-empty 2nd child): should return false so joinBackward joins it
    const posSecond = 1 + s0.doc.child(0).child(0).nodeSize + 1;
    const atSecond = s0.apply(s0.tr.setSelection(TextSelection.create(s0.doc, posSecond)));
    expect(liftEmptyQuoteOrAlert(atSecond)).toBe(false);

    // Empty 2nd paragraph inside alert: lifts out
    const a0 = stateWith(alert("tip", p("keep"), p("")));
    const posEmpty = 1 + a0.doc.child(0).child(0).nodeSize + 1;
    const atEmpty = a0.apply(a0.tr.setSelection(TextSelection.create(a0.doc, posEmpty)));
    const resEmpty = run(atEmpty, liftEmptyQuoteOrAlert);
    expect(resEmpty.ok).toBe(true);
    expect(resEmpty.state.doc.child(0).type).toBe(schema.nodes.alert);
    expect(resEmpty.state.doc.child(1).type).toBe(schema.nodes.paragraph);
  });

  it("blockEscapeKeymap handles Shift-Tab inside quote/alert without returning false", () => {
    const qState = stateWith(bq(p("cited")));
    const inQuote = qState.apply(qState.tr.setSelection(TextSelection.create(qState.doc, 3)));
    let nextState = inQuote;
    const handler = blockEscapeKeymap.props.handleKeyDown!;
    const handled = handler.call(
      blockEscapeKeymap,
      {
        state: inQuote,
        dispatch(tr: any) {
          nextState = inQuote.apply(tr);
        },
      } as any,
      new KeyboardEvent("keydown", { key: "Tab", shiftKey: true }),
    );
    expect(handled).toBe(true);
    expect(nextState.doc.child(0).type).toBe(schema.nodes.paragraph);
  });
});
