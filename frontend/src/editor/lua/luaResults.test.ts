import { describe, expect, it } from "vitest";
import { EditorState } from "prosemirror-state";
import type { DecorationSet } from "prosemirror-view";
import { schema, type LuaLineValue } from "../schema";
import { lineRanges, luaResultsPlugin } from "./luaResults";

const plugin = luaResultsPlugin();
type Results = { decorations: DecorationSet };

function stateWith(code: string, attrs: { values?: LuaLineValue[] | null; error?: string | null }) {
  const block = schema.nodes.lua_block.create(
    { output: "", error: null, ran_hash: null, values: null, ...attrs },
    code ? schema.text(code) : undefined,
  );
  return EditorState.create({ schema, doc: schema.nodes.doc.create(null, [block]), plugins: [plugin] });
}

/// Widgets as `key@pos`, inline decorations as `class@from-to`.
function decos(state: EditorState): string[] {
  const set = (plugin.getState(state) as Results).decorations;
  return set
    .find()
    .map((d) =>
      d.from === d.to
        ? `${(d.spec as { key: string }).key}@${d.from}`
        : `${(d as unknown as { type: { attrs: { class: string } } }).type.attrs.class}@${d.from}-${d.to}`,
    );
}

describe("lineRanges", () => {
  it("splits on line breaks, keeping empty lines", () => {
    expect(lineRanges("ab\n\nc")).toEqual([
      { from: 0, to: 2 },
      { from: 3, to: 3 },
      { from: 4, to: 5 },
    ]);
    expect(lineRanges("")).toEqual([{ from: 0, to: 0 }]);
  });
});

describe("luaResultsPlugin", () => {
  // Block content starts at 1: line 1 "x = 1" is 1–6, line 2 "x * 2" 7–12.
  const code = "x = 1\nx * 2";

  it("puts each value at the end of its line and ignores lines past the code", () => {
    const state = stateWith(code, { values: [{ line: 2, value: "2" }, { line: 5, value: "?" }] });
    expect(decos(state)).toEqual(["lua-value:2@12"]);
  });

  it("underlines the error line, not an empty or missing one", () => {
    expect(decos(stateWith(code, { error: "Line 2: boom" }))).toEqual(["lua-error-line@7-12"]);
    expect(decos(stateWith("a\n\nb", { error: "Line 2: boom" }))).toEqual([]);
    expect(decos(stateWith(code, { error: "Line 9: boom" }))).toEqual([]);
    expect(decos(stateWith(code, { error: "boom" }))).toEqual([]);
  });

  it("moves values with their line while the code is edited", () => {
    const state = stateWith(code, { values: [{ line: 2, value: "2" }] });
    const typed = state.apply(state.tr.insertText("-- note\n", 1));
    expect(decos(typed)).toEqual(["lua-value:2@20"]);
    // Typing at the end of the line keeps the value after the text.
    const appended = typed.apply(typed.tr.insertText(" + 1", 20));
    expect(decos(appended)).toEqual(["lua-value:2@24"]);
  });

  it("keeps a value on its line when Enter splits it at the end, drops it with its line", () => {
    const state = stateWith(code, { values: [{ line: 1, value: "1" }, { line: 2, value: "2" }] });
    const split = state.apply(state.tr.insertText("\n", 6));
    expect(decos(split)).toEqual(["lua-value:1@6", "lua-value:2@13"]);
    // Backspacing the line's last character keeps the value; deleting the line drops it.
    const shorter = split.apply(split.tr.delete(5, 6));
    expect(decos(shorter)).toEqual(["lua-value:1@5", "lua-value:2@12"]);
    const gone = shorter.apply(shorter.tr.delete(1, 7));
    expect(decos(gone)).toEqual(["lua-value:2@6"]);
  });

  it("shows one value per line when edits merge lines", () => {
    const state = stateWith(code, { values: [{ line: 1, value: "1" }, { line: 2, value: "2" }] });
    const joined = state.apply(state.tr.delete(6, 7));
    expect(decos(joined)).toEqual(["lua-value:1@11"]);
  });

  it("rebuilds from the attributes when a run or Clear replaces them", () => {
    const state = stateWith(code, { values: [{ line: 2, value: "2" }] });
    const edited = state.apply(state.tr.insertText("-- note\n", 1));
    const rerun = edited.apply(
      edited.tr.setNodeMarkup(0, undefined, { ...edited.doc.child(0).attrs, values: [{ line: 3, value: "2" }] }),
    );
    expect(decos(rerun)).toEqual(["lua-value:2@20"]);
    const cleared = rerun.apply(
      rerun.tr.setNodeMarkup(0, undefined, { output: null, error: null, ran_hash: null, values: null }),
    );
    expect(decos(cleared)).toEqual([]);
  });
});
