import { describe, expect, it } from "vitest";
import { luaCompletionsAt, luaNameAt, tokenizeLua, type LuaToken } from "./luaSyntax";

const kinds = (code: string) => tokenizeLua(code).map((t) => [t.type, t.text]);

describe("tokenizeLua", () => {
  it("reads decimal, fractional, exponent and hex numbers", () => {
    expect(kinds("1 2.5 .5 3e10 4E-2 0xFF 0x1.8p3 0XaP+1")).toEqual([
      ["number", "1"],
      ["number", "2.5"],
      ["number", ".5"],
      ["number", "3e10"],
      ["number", "4E-2"],
      ["number", "0xFF"],
      ["number", "0x1.8p3"],
      ["number", "0XaP+1"],
    ]);
  });

  it("keeps `..` after a number an operator", () => {
    expect(kinds("1..x")).toEqual([
      ["number", "1"],
      ["op", ".."],
      ["ident", "x"],
    ]);
  });

  it("reads two-character operators and single ones", () => {
    expect(kinds("a==b ~= c<=d>=e//f<<g>>h::i::+")).toEqual([
      ["ident", "a"], ["op", "=="], ["ident", "b"], ["op", "~="], ["ident", "c"], ["op", "<="],
      ["ident", "d"], ["op", ">="], ["ident", "e"], ["op", "//"], ["ident", "f"], ["op", "<<"],
      ["ident", "g"], ["op", ">>"], ["ident", "h"], ["op", "::"], ["ident", "i"], ["op", "::"], ["op", "+"],
    ]);
  });

  it("marks line, long and unterminated comments", () => {
    const toks = tokenizeLua("-- a\n--[[ b ]] --[==[ c");
    expect(toks.map((t) => [t.type, t.text, t.closed])).toEqual([
      ["comment", "-- a", true],
      ["comment", "--[[ b ]]", true],
      ["comment", "--[==[ c", false],
    ]);
    expect(tokenizeLua("-- end")[0].closed).toBe(false);
  });

  it("reads short strings with escapes, stopping at a newline", () => {
    const toks = tokenizeLua("'a\\'b' \"c\nd [[x]] [=[y");
    expect(toks.map((t) => [t.type, t.text, t.closed])).toEqual([
      ["string", "'a\\'b'", true],
      ["string", '"c', false],
      ["ident", "d", undefined],
      ["string", "[[x]]", true],
      ["string", "[=[y", false],
    ]);
  });

  it("tells keywords, builtins and stdlib members from identifiers", () => {
    expect(kinds("local x = math.floor(y) .. print or x.floor or math . floor")).toEqual([
      ["keyword", "local"], ["ident", "x"], ["op", "="], ["builtin", "math"], ["op", "."], ["builtin", "floor"],
      ["op", "("], ["ident", "y"], ["op", ")"], ["op", ".."], ["builtin", "print"], ["keyword", "or"],
      ["ident", "x"], ["op", "."], ["ident", "floor"], ["keyword", "or"], ["builtin", "math"], ["op", "."],
      ["ident", "floor"],
    ]);
  });

  it("keeps exact offsets and omits `closed` on non-string tokens", () => {
    const [num, str]: LuaToken[] = tokenizeLua("  42 'é'");
    expect(num).toEqual({ type: "number", from: 2, to: 4, text: "42" });
    expect("closed" in num).toBe(false);
    expect(str).toEqual({ type: "string", from: 5, to: 8, text: "'é'", closed: true });
  });
});

describe("luaCompletionsAt", () => {
  const labels = (code: string, offset = code.length) => luaCompletionsAt(code, offset)?.items.map((i) => i.label);

  it("offers locals, function names, parameters and loop variables first", () => {
    const code = "local alpha, alphabet = 1, 2\nlocal function alfa(alt1, alt2) end\nfor alx, aly in pairs(t) do end\nal";
    expect(labels(code)).toEqual(["alpha", "alphabet", "alfa", "alt1", "alt2", "alx", "aly"]);
  });

  it("offers globals assigned without `local`", () => {
    expect(labels("total = 1\nfunction tally() end\ntot")).toEqual(["total"]);
    expect(labels("total = 1\ntotal")).toBeUndefined();
    expect(labels("local ab = 1\nif ab == 2 then abc = 3 end\nab")).toEqual(["ab", "abc"]);
    expect(labels("t.total = 1\ntot")).toBeUndefined();
  });

  it("offers fields of tables from constructors, assignments and functions", () => {
    const code = "t = { name = 1, tags = { a = 1 }, 5; size = 2 }\nt.extra = 3\nfunction t.go() end\nfunction t:run() end\n";
    expect(labels(code + "t.")).toEqual(["name", "tags", "size", "extra", "go", "run"]);
    expect(labels(code + "t:r")).toEqual(["run"]);
    expect(labels(code + "t.tags.")).toEqual(["a"]);
    expect(labels(code + "t.na")).toEqual(["name"]);
    expect(labels(code + "x = t.si")).toEqual(["size"]);
  });

  it("offers fields of local tables and nested assignments", () => {
    expect(labels("local cfg = {}\ncfg.depth = 1\ncfg.sub = {}\ncfg.sub.leaf = 2\ncfg.")).toEqual(["depth", "sub"]);
    expect(labels("local cfg = {}\ncfg.sub = {}\ncfg.sub.leaf = 2\ncfg.sub.l")).toEqual(["leaf"]);
  });

  it("does not offer the field being typed, or fields of unknown tables", () => {
    expect(labels("t = {}\nt.ab")).toBeUndefined();
    expect(labels("t = {}\nt.abc = 1\nt.ab")).toEqual(["abc"]);
    expect(labels("t = { a = 1 }\nu.")).toBeUndefined();
    expect(labels("t = { a = f(b = 1) }\nt.")).toEqual(["a"]);
    expect(labels("-- t.x = 1\nt = {}\nt.")).toBeUndefined();
    expect(labels("t = { a = 1 }\nt.a.b.")).toBeUndefined();
  });

  it("offers builtins and keywords with their kind", () => {
    const res = luaCompletionsAt("pr", 2)!;
    expect(res.items).toEqual([{ label: "print", insert: "print", kind: "builtin", detail: "print(...)" }]);
    expect(luaCompletionsAt("wh", 2)!.items).toEqual([{ label: "while", insert: "while", kind: "keyword" }]);
  });

  it("offers stdlib members after a module dot", () => {
    expect(luaCompletionsAt("string.su", 9)!.items).toEqual([
      { label: "sub", insert: "sub", kind: "builtin", detail: "string.sub(s, i [, j])", docKey: "string.sub" },
    ]);
    expect(luaCompletionsAt("x = table.", 10)).toMatchObject({ from: 10, to: 10 });
  });

  it("stays quiet inside strings, comments, after member dots, and while naming", () => {
    expect(luaCompletionsAt("'pr", 3)).toBeNull();
    expect(luaCompletionsAt("-- pr", 5)).toBeNull();
    expect(luaCompletionsAt("foo.pr", 6)).toBeNull();
    expect(luaCompletionsAt("local pr", 8)).toBeNull();
    expect(luaCompletionsAt("for pr", 6)).toBeNull();
    expect(luaCompletionsAt("p", 1)).toBeNull();
    expect(luaCompletionsAt("else", 4)).toBeNull();
    expect(luaCompletionsAt("print", 5)).toBeNull();
  });

  it("ignores the identifier being typed as a local", () => {
    expect(labels("local abc = 1\nab")).toEqual(["abc"]);
    expect(labels("local abcd\nlocal ab")).toBeUndefined();
  });
});

describe("luaCompletionsAt (explicit: Tab after a name, shortcut, menu)", () => {
  const explicit = (code: string, offset = code.length) =>
    luaCompletionsAt(code, offset, { explicit: true })?.items.map((i) => i.label);

  it("offers everything with nothing typed, and after one letter", () => {
    const all = explicit("local price = 1\n");
    expect(all).toContain("price");
    expect(all).toContain("round");
    expect(all).toContain("while");
    expect(explicit("p")).toEqual(expect.arrayContaining(["print", "percent", "pairs"]));
    expect(luaCompletionsAt("p", 1)).toBeNull();
  });

  it("keeps an exact match and offers it after declaration keywords too", () => {
    expect(explicit("math.floor")).toEqual(["floor"]);
    expect(explicit("local pri")).toContain("print");
  });

  it("still offers nothing inside strings and comments", () => {
    expect(luaCompletionsAt('"ab', 3, { explicit: true })).toBeNull();
    expect(luaCompletionsAt("-- ab", 5, { explicit: true })).toBeNull();
  });
});

describe("luaNameAt", () => {
  it("finds the name touching the caret, before, inside or after it", () => {
    const code = "x = math.floor(2.5)";
    expect(luaNameAt(code, 9)).toEqual({ label: "floor", to: 14 });
    expect(luaNameAt(code, 11)).toEqual({ label: "floor", to: 14 });
    expect(luaNameAt(code, 14)).toEqual({ label: "floor", to: 14 });
    expect(luaNameAt(code, 4)).toEqual({ label: "math", to: 8 });
  });

  it("is null between names and in strings or comments", () => {
    expect(luaNameAt("x = 1", 3)).toBeNull();
    expect(luaNameAt('s = "abc"', 6)).toBeNull();
    expect(luaNameAt("-- note", 5)).toBeNull();
  });
});
