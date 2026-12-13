import { describe, expect, it, vi } from "vitest";
import { EditorState, TextSelection, type Command } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import type { Node as PmNode } from "prosemirror-model";
import { schema } from "../schema";
import {
  clearLuaBlock,
  deleteLuaBlock,
  goToLuaError,
  hasLuaError,
  insertLuaResultBelow,
  insertLuaSnippet,
  luaBlockAt,
  luaCommentLabel,
  luaResultAt,
  toggleLuaComment,
} from "./luaCommands";
import { luaResultsPlugin } from "./luaResults";
import { LUA_SNIPPETS, type LuaSnippet } from "./luaSnippets";

vi.mock("./luaRun", async (orig) => ({ ...(await orig<typeof import("./luaRun")>()), runLuaBlockAt: vi.fn() }));
const { runLuaBlockAt } = await import("./luaRun");

const lua = (code: string, attrs: object = {}) => schema.nodes.lua_block.create(attrs, code ? schema.text(code) : undefined);
const para = (text: string) => schema.nodes.paragraph.create(null, text ? schema.text(text) : undefined);

/// A state over `blocks` with the caret (or selection) at `from`/`to`.
function stateOf(blocks: PmNode[], from: number, to = from) {
  const doc = schema.nodes.doc.create(null, blocks);
  return EditorState.create({ doc, selection: TextSelection.create(doc, from, to), plugins: [luaResultsPlugin()] });
}

function apply(state: EditorState, cmd: Command): EditorState {
  let next = state;
  expect(cmd(state, (tr) => (next = state.apply(tr)))).toBe(true);
  return next;
}

const blocks = (state: EditorState) => state.doc.children.map((n) => [n.type.name, n.textContent]);

/// Enough of a view for the snippet insertion (results never write back).
function fakeView(state: EditorState) {
  const view = {
    state,
    dom: { isConnected: false },
    nodeDOM: () => null,
    dispatch(tr: import("prosemirror-state").Transaction) {
      view.state = view.state.apply(tr);
    },
  };
  return view as unknown as EditorView & { state: EditorState };
}

describe("luaBlockAt", () => {
  it("finds the block holding the whole selection only", () => {
    const state = stateOf([para("a"), lua("x = 1")], 4);
    expect(luaBlockAt(state)?.pos).toBe(3);
    expect(luaBlockAt(stateOf([para("a"), lua("x = 1")], 1))).toBeNull();
    expect(luaBlockAt(stateOf([para("a"), lua("x = 1")], 1, 5))).toBeNull();
  });
});

describe("deleteLuaBlock", () => {
  it("removes the block and moves the caret to the next block", () => {
    const next = apply(stateOf([para("a"), lua("x"), para("b")], 4), deleteLuaBlock);
    expect(blocks(next)).toEqual([["paragraph", "a"], ["paragraph", "b"]]);
    expect(next.selection.$from.parent.textContent).toBe("b");
  });

  it("moves the caret to the previous block when it was last", () => {
    const next = apply(stateOf([para("a"), lua("x")], 4), deleteLuaBlock);
    expect(blocks(next)).toEqual([["paragraph", "a"]]);
    expect(next.selection.$from.parent.textContent).toBe("a");
  });

  it("leaves an empty paragraph in place of a lone block", () => {
    const next = apply(stateOf([lua("x = 1")], 2), deleteLuaBlock);
    expect(blocks(next)).toEqual([["paragraph", ""]]);
  });

  it("is not offered outside a Lua block", () => {
    expect(deleteLuaBlock(stateOf([para("a")], 1))).toBe(false);
  });
});

describe("toggleLuaComment", () => {
  // Block content starts at 1.
  const code = "a = 1\n  b = 2\n\nc = 3";

  it("comments the caret's line, then uncomments it", () => {
    const state = stateOf([lua(code)], 2);
    expect(luaCommentLabel(state)).toBe("Comment line(s)");
    const commented = apply(state, toggleLuaComment);
    expect(commented.doc.textContent).toBe("-- a = 1\n  b = 2\n\nc = 3");
    expect(luaCommentLabel(commented)).toBe("Uncomment line(s)");
    expect(apply(commented, toggleLuaComment).doc.textContent).toBe(code);
  });

  it("comments every touched non-blank line at their smallest indentation", () => {
    const next = apply(stateOf([lua(code)], 2, 18), toggleLuaComment);
    expect(next.doc.textContent).toBe("-- a = 1\n--   b = 2\n\n-- c = 3");
  });

  it("leaves out a line the selection only reaches at its start", () => {
    // From line 1 to the very start of line 2.
    const next = apply(stateOf([lua(code)], 1, 7), toggleLuaComment);
    expect(next.doc.textContent).toBe("-- a = 1\n  b = 2\n\nc = 3");
  });

  it("uncomments only when every touched line is a comment, keeping indentation", () => {
    const mixed = "  -- a\nb";
    // Mixed: comment them all, at the smallest indentation (0 here).
    expect(apply(stateOf([lua(mixed)], 1, 9), toggleLuaComment).doc.textContent).toBe("--   -- a\n-- b");
    expect(apply(stateOf([lua("  -- a\n  --b")], 1, 12), toggleLuaComment).doc.textContent).toBe("  a\n  b");
  });

  it("comments a blank caret line", () => {
    expect(apply(stateOf([lua("a\n\nb")], 3), toggleLuaComment).doc.textContent).toBe("a\n-- \nb");
  });
});

describe("results", () => {
  const error = "Line 2: boom";

  it("go to error line puts the caret at that line's end", () => {
    const state = stateOf([lua("x = 1\ny = x + z", { error })], 1);
    expect(hasLuaError(state)).toBe(true);
    expect(apply(state, goToLuaError).selection.head).toBe(16);
    expect(hasLuaError(stateOf([lua("x", { error: "Line 9: boom" })], 1))).toBe(false);
    expect(hasLuaError(stateOf([lua("x", { error: "boom" })], 1))).toBe(false);
  });

  it("uses the caret line's value, else the output without `=>` markers", () => {
    const values = [{ line: 2, value: "60" }];
    const attrs = { output: "hi\n=> 3", values };
    expect(luaResultAt(stateOf([lua("a = 20\na * 3", attrs)], 9))).toBe("60");
    expect(luaResultAt(stateOf([lua("a = 20\na * 3", attrs)], 2))).toBe("hi\n3");
    expect(luaResultAt(stateOf([lua("a", { output: "" })], 1))).toBeNull();
  });

  it("insert result below adds a paragraph per line after the block", () => {
    const state = stateOf([lua("x", { output: "a\n=> 2" }), para("after")], 1);
    const next = apply(state, insertLuaResultBelow);
    expect(blocks(next)).toEqual([["lua_block", "x"], ["paragraph", "a"], ["paragraph", "2"], ["paragraph", "after"]]);
    expect(next.selection.$from.parent.textContent).toBe("2");
  });

  it("clear is offered only when there is a result", () => {
    expect(clearLuaBlock(stateOf([lua("x")], 1))).toBe(false);
    expect(clearLuaBlock(stateOf([lua("x", { output: "" })], 1))).toBe(true);
  });
});

describe("insertLuaSnippet", () => {
  const calc: LuaSnippet = { label: "Calc", description: "d", group: "Calculations", code: "local p = 20\np * 2", select: "20" };
  const basics = LUA_SNIPPETS.find((s) => s.group === "Lua basics")!;

  it("appends to the end of the block, wherever the caret is, and selects the value", () => {
    const view = fakeView(stateOf([lua("a = 1\nb = 2"), para("after")], 2));
    expect(insertLuaSnippet(view, calc)).toBe(true);
    expect(blocks(view.state)).toEqual([["lua_block", "a = 1\nb = 2\nlocal p = 20\np * 2"], ["paragraph", "after"]]);
    const { from, to } = view.state.selection;
    expect(view.state.doc.textBetween(from, to)).toBe("20");
  });

  it("uses a blank last line, and fills an empty block", () => {
    const blankEnd = fakeView(stateOf([lua("a = 1\n  ")], 2));
    insertLuaSnippet(blankEnd, calc);
    expect(blankEnd.state.doc.textContent).toBe("a = 1\nlocal p = 20\np * 2");

    const empty = fakeView(stateOf([lua("")], 1));
    insertLuaSnippet(empty, basics);
    expect(blocks(empty.state)).toEqual([["lua_block", basics.code]]);
  });

  it("puts the caret after a snippet without a value to select, and never runs", () => {
    vi.mocked(runLuaBlockAt).mockClear();
    const view = fakeView(stateOf([lua("x = 1")], 2));
    insertLuaSnippet(view, basics);
    expect(view.state.doc.textContent).toBe(`x = 1\n${basics.code}`);
    expect(view.state.selection.head).toBe(1 + view.state.doc.textContent.length);
    expect(runLuaBlockAt).not.toHaveBeenCalled();
  });

  it("needs a Lua block", () => {
    expect(insertLuaSnippet(fakeView(stateOf([para("a")], 1)), calc)).toBe(false);
  });
});
