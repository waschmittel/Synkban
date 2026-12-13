import { describe, expect, it } from "vitest";
import { filterLuaSnippets } from "./luaSnippetPicker";
import { LUA_SNIPPETS } from "./luaSnippets";

describe("filterLuaSnippets", () => {
  const labels = (q: string) => filterLuaSnippets(q).map((s) => s.label);

  it("shows all snippets, in their groups, for an empty query", () => {
    expect(filterLuaSnippets("")).toEqual(LUA_SNIPPETS);
    expect(filterLuaSnippets("   ")).toEqual(LUA_SNIPPETS);
  });

  it("matches every word in the label or description, case-insensitively", () => {
    expect(labels("BILL")).toEqual(["Split a bill"]);
    expect(labels("tip bill")).toEqual(["Split a bill"]);
    expect(labels("tip nothing")).toEqual([]);
    // A description word finds it too.
    expect(labels("ipairs")).toEqual(["Loops"]);
  });
});
