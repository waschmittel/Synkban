import { describe, expect, it } from "vitest";
import { LUALS_SHA, LUA_STDLIB_DOCS } from "./generated/luaStdlibDocs";
import { LUA_HAND_DOCS, LUA_KEYWORD_DOCS, luaDocFor } from "./luaDocs";
import { LUA_BUILTINS, LUA_STDLIB_MEMBERS } from "./luaNames";
import { LUA_HELPERS } from "./luaPrelude";
import { LUA_KEYWORDS, luaCompletionsAt, type LuaCompletionItem } from "./luaSyntax";

/// Every global and stdlib member name completion offers, as docs keys.
const OFFERED = [
  ...LUA_BUILTINS.map((b) => b.label),
  ...Object.entries(LUA_STDLIB_MEMBERS).flatMap(([mod, list]) => list.map((m) => `${mod}.${m.label}`)),
];

const REGENERATE = "run `node scripts/gen-lua-docs.mjs` in frontend/";

const item = (code: string, label: string): LuaCompletionItem => {
  const found = luaCompletionsAt(code, code.length)?.items.find((i) => i.label === label);
  if (!found) throw new Error(`no ${label} offered for ${code}`);
  return found;
};

describe("generated LuaLS docs", () => {
  it("documents every offered name, by LuaLS or by hand", () => {
    const missing = OFFERED.filter((name) => !LUA_STDLIB_DOCS[name] && !LUA_HAND_DOCS[name]?.text);
    expect(missing, REGENERATE).toEqual([]);
  });

  it("holds only names completion offers", () => {
    const offered = new Set(OFFERED);
    expect(Object.keys(LUA_STDLIB_DOCS).filter((k) => !offered.has(k)), REGENERATE).toEqual([]);
    expect(Object.keys(LUA_HAND_DOCS).filter((k) => !offered.has(k))).toEqual([]);
  });

  it("keeps one short plain sentence per name", () => {
    for (const [name, text] of Object.entries(LUA_STDLIB_DOCS)) {
      expect(text, name).toMatch(/^\S.*[.!?]$/);
      expect(text.length, name).toBeLessThanOrEqual(200);
      expect(text, name).not.toMatch(/[\n§$]|```|\*\w/);
      expect(text.split("`").length % 2, `${name}: unbalanced backticks`).toBe(1);
    }
  });

  it("pins a LuaLS commit", () => {
    expect(LUALS_SHA).toMatch(/^[0-9a-f]{40}$/);
  });
});

describe("hand-written docs", () => {
  it("documents every keyword and only keywords", () => {
    expect(Object.keys(LUA_KEYWORD_DOCS).sort()).toEqual([...LUA_KEYWORDS].sort());
  });

  it("keep backticks balanced", () => {
    const texts = [
      ...[...Object.values(LUA_HAND_DOCS), ...Object.values(LUA_KEYWORD_DOCS)].map((d) => d.text ?? ""),
      ...LUA_HELPERS.map((h) => h.doc),
    ];
    for (const t of texts) expect(t.split("`").length % 2, t).toBe(1);
  });
});

describe("luaDocFor", () => {
  it("gives stdlib members their signature, plain text and example", () => {
    expect(luaDocFor(item("math.fl", "floor"))).toEqual({
      detail: "math.floor(x)",
      text: "Rounds down to a whole number.",
      example: "math.floor(3.7) → 3",
    });
  });

  it("falls back to LuaLS's sentence without an example", () => {
    expect(luaDocFor(item("math.ac", "acos"))).toEqual({
      detail: "math.acos(x)",
      text: LUA_STDLIB_DOCS["math.acos"],
      example: undefined,
    });
  });

  it("uses our helpers' own docs, apart from the same-named stdlib members", () => {
    const round = LUA_HELPERS.find((h) => h.label === "round")!;
    expect(luaDocFor(item("rou", "round"))).toEqual({ detail: round.detail, text: round.doc, example: round.example });
    expect(luaDocFor(item("mi", "min"))?.text).toBe("The smallest number.");
    expect(luaDocFor(item("math.mi", "min"))?.example).toBe("math.min(3, 7, 5) → 3");
  });

  it("documents globals and modules, leaving value details out of the signature", () => {
    expect(luaDocFor(item("pr", "print"))).toMatchObject({ detail: "print(...)", example: 'print("total", 42)' });
    expect(luaDocFor(item("ma", "math"))).toMatchObject({ detail: undefined, text: expect.stringContaining("`math.floor`") });
    expect(luaDocFor(item("math.p", "pi"))).toMatchObject({ detail: undefined, text: "The value of π." });
  });

  it("documents keywords, never locals", () => {
    expect(luaDocFor(item("wh", "while"))).toEqual({
      text: "Loops as long as a condition holds.",
      example: "while n > 1 do n = n / 2 end",
    });
    expect(luaDocFor(item("local total = 1\nto", "total"))).toBeNull();
  });

  it("documents every completion offered at the top level and after each module dot", () => {
    const items = [
      // Two letters open the popup, so `os` is only ever typed, never offered.
      ...[...LUA_BUILTINS, ...LUA_HELPERS].filter((b) => b.label.length > 2).map((b) => item(b.label.slice(0, 2), b.label)),
      ...Object.keys(LUA_STDLIB_MEMBERS).flatMap((mod) => luaCompletionsAt(`${mod}.`, mod.length + 1)!.items),
    ];
    expect(items.filter((i) => !luaDocFor(i)?.text).map((i) => i.docKey ?? i.label)).toEqual([]);
  });
});
