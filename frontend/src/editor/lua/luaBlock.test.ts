import { describe, it, expect } from "vitest";
import { hashLuaCode, runLua } from "./luaRunner";
import { luaCompletionsAt, tokenizeLua } from "./luaSyntax";

describe("hashLuaCode", () => {
  it("produces deterministic 8-char hex hashes", () => {
    expect(hashLuaCode("return 1 + 2")).toMatch(/^[0-9a-f]{8}$/);
    expect(hashLuaCode("return 1 + 2")).toBe(hashLuaCode("return 1 + 2"));
    expect(hashLuaCode("return 1 + 2")).not.toBe(hashLuaCode("return 1 + 3"));
  });
});

describe("tokenizeLua", () => {
  it("classifies keywords, builtins, stdlib members, strings, numbers, and comments", () => {
    const code = [
      "-- compute total",
      "local total = math.sqrt(16) + 0x10",
      'print("ok", total)',
    ].join("\n");
    const tokens = tokenizeLua(code);
    const kind = (text: string) => tokens.find((t) => t.text === text)?.type;
    expect(kind("-- compute total")).toBe("comment");
    expect(kind("local")).toBe("keyword");
    expect(kind("total")).toBe("ident");
    expect(kind("math")).toBe("builtin");
    expect(kind("sqrt")).toBe("builtin");
    expect(kind("16")).toBe("number");
    expect(kind("0x10")).toBe("number");
    expect(kind("print")).toBe("builtin");
    expect(kind('"ok"')).toBe("string");
  });

  it("handles long brackets for strings and block comments", () => {
    const code = "--[[ multi\nline ]] local s = [[hello]]";
    const tokens = tokenizeLua(code);
    expect(tokens[0]).toMatchObject({ type: "comment", text: "--[[ multi\nline ]]", closed: true });
    expect(tokens.find((t) => t.text === "[[hello]]")).toMatchObject({ type: "string", closed: true });
  });
});

describe("luaCompletionsAt", () => {
  it("completes stdlib members right after module dot", () => {
    const code = "local r = math.sq";
    const res = luaCompletionsAt(code, code.length)!;
    expect(res).not.toBeNull();
    expect(code.slice(res.from, res.to)).toBe("sq");
    expect(res.items.map((i) => i.label)).toEqual(["sqrt"]);

    const allMath = luaCompletionsAt("math.", 5)!;
    expect(allMath.items.some((i) => i.label === "floor")).toBe(true);
    expect(allMath.items.some((i) => i.label === "pi")).toBe(true);
  });

  it("completes local variables, builtins, and keywords after 2+ chars", () => {
    const code = "local seat_price = 19\nlocal total = se";
    const res = luaCompletionsAt(code, code.length)!;
    expect(res.items[0]).toMatchObject({ label: "seat_price", kind: "local" });
    expect(res.items.some((i) => i.label === "select" && i.kind === "builtin")).toBe(true);

    expect(luaCompletionsAt("local x = r", 11)).toBeNull();
  });

  it("ignores the identifier at caret, new declaration names, and complete keywords", () => {
    // Naming a variable must not complete `local ta` onto itself.
    expect(luaCompletionsAt("local ta", 8)).toBeNull();
    expect(luaCompletionsAt("local function fo", 17)).toBeNull();
    expect(luaCompletionsAt("for id", 6)).toBeNull();
    // Complete keywords (e.g. `else`, `return`, `do`) must dismiss cleanly.
    expect(luaCompletionsAt("if x then\nelse", 14)).toBeNull();
    expect(luaCompletionsAt("return", 6)).toBeNull();
    // Once declared earlier, referencing `ta` completes `tab`.
    const ref = luaCompletionsAt("local tab = 1\nreturn ta", 23)!;
    expect(ref.items[0]).toMatchObject({ label: "tab", kind: "local" });
  });

  it("suppresses completion inside strings and comments", () => {
    expect(luaCompletionsAt('local s = "math.', 16)).toBeNull();
    expect(luaCompletionsAt("-- math.sq", 10)).toBeNull();
  });
});

describe("runLua (wasmoon sandbox)", () => {
  it("shows bare expressions as line values and keeps print and return in the output", async () => {
    expect(await runLua("1 + 2 * 3")).toEqual({ output: "", error: null, values: [{ line: 1, value: "7" }] });

    const multi = await runLua('local t = { 10, 20, 30 }\nprint("items:", t)\nreturn #t');
    expect(multi).toEqual({
      output: "items:\t{ 10, 20, 30 }\n=> 3",
      error: null,
      values: [{ line: 1, value: "{ 10, 20, 30 }" }],
    });
  });

  it("reports syntax and runtime errors as `Line N:` with partial output and values", async () => {
    const syn = await runLua("local x = (1 + 2");
    expect(syn.output).toBeNull();
    expect(syn.error).toMatch(/^Line 1: .*(expected|syntax)/i);

    const rt = await runLua('print("before")\nx = 2 * 3\nerror("boom")');
    expect(rt.output).toBe("before");
    expect(rt.error).toBe("Line 3: boom");
    expect(rt.values).toEqual([{ line: 2, value: "6" }]);
  });

  it("strips unsafe standard libraries and blocks binary load", async () => {
    const sandbox = await runLua(
      "return io == nil, package == nil, require == nil, debug == nil, dofile == nil, loadfile == nil, os.execute == nil",
    );
    expect(sandbox.output).toBe("=> true, true, true, true, true, true, true");

    const osRead = await runLua('return type(os.time()), type(os.date("%Y"))');
    expect(osRead.output).toBe("=> number, string");

    const bytecode = await runLua('local fn, err = load("\\27Lua", "x", "bt"); return fn == nil, type(err)');
    expect(bytecode.output).toBe("=> true, string");
  });

  it("aborts infinite loops via the instruction-count hook", async () => {
    const res = await runLua('print("start")\nwhile true do end');
    expect(res.output).toBe("start");
    expect(res.error).toContain("timed out");
  });
});

describe("calculator mode", () => {
  const values = async (code: string) => (await runLua(code)).values;

  it("shows expressions and computed assignments, not literal ones", async () => {
    const code = "price = 20\nqty = 3\nprice * qty\nlocal total = price * qty * 1.19\ntotal";
    expect(await values(code)).toEqual([
      { line: 3, value: "60" },
      { line: 4, value: "71.4" },
      { line: 5, value: "71.4" },
    ]);
    expect(await values('local s = "x"\nlocal n = -2.5\nlocal f = function() end\nlocal z = nil')).toBeNull();
    expect(await values('local s = "x" -- note\nlocal n = 3 --[[ c ]]\nlocal t = 2 * 3 -- six')).toEqual([
      { line: 3, value: "6" },
    ]);
  });

  it("puts a multi-line statement's value on its last line", async () => {
    expect(await values("local t = { 1, 2,\n  3 }\nx = 1 +\n  2\nlocal y = x\n  * 2")).toEqual([
      { line: 2, value: "{ 1, 2, 3 }" },
      { line: 4, value: "3" },
      { line: 6, value: "6" },
    ]);
  });

  it("skips statements, comments, blank lines and calls that return nothing", async () => {
    const code = "-- note\n\nif true then\n  y = 1\nend\nfor i = 1, 2 do end\nprint('hi')\ny";
    expect(await runLua(code)).toEqual({ output: "hi", error: null, values: [{ line: 8, value: "1" }] });
  });

  it("joins multiple values, keeps them on one line and caps their length", async () => {
    expect(await values("1, 'a'")).toEqual([{ line: 1, value: "1, a" }]);
    expect(await values("'a\\nb'")).toEqual([{ line: 1, value: "a\u21B5b" }]);
    const [long] = (await values("string.rep('é', 300)")) ?? [];
    expect(long.value).toBe("é".repeat(120) + "\u2026");
  });

  it("keeps locals across lines and line numbers in errors", async () => {
    expect(await values("local a = 2\na * 21")).toEqual([{ line: 2, value: "42" }]);
    const res = await runLua("local a = 2\n\nb + a");
    expect(res.error).toBe("Line 3: attempt to perform arithmetic on a nil value (global 'b')");
  });

  it("falls back to a plain run when lines can't stand alone", async () => {
    // `f\n(1)` is a call in Lua; splitting it would change its meaning.
    expect(await runLua("local s = ('abc')\n:upper()\nprint(s)")).toMatchObject({ output: "ABC", error: null });
  });
});

describe("helpers (luaPrelude)", () => {
  const value = async (code: string) => {
    const res = await runLua(code);
    return res.error ?? res.values?.[0]?.value;
  };

  it.each([
    ["sum(4, 5, 6)", "15"],
    ["sum({ 1, 2.5 })", "3.5"],
    ["sum()", "0"],
    ["avg({ 2, 4 })", "3.0"],
    ["min(3, 1, 2), max({ 3, 1, 2 })", "1, 3"],
    ['sum("2", 3)', "5"],
    ["round(2.345, 2)", "2.35"],
    ["round(2.5), round(-2.5), round(7)", "3, -3, 7"],
    ["round(1234.5, -2)", "1200"],
    ["percent(1, 4)", "25.0"],
    ['split("a,b,,c", ",")', '{ "a", "b", "", "c" }'],
    ['split("  a  b ")', '{ "a", "b" }'],
    ['trim("  hi \\n")', "hi"],
    ['join({ 1, "x", true })', "1, x, true"],
    ['join({ 1, 2 }, "-")', "1-2"],
    ['days_between("2026-12-01", "2026-12-24")', "23"],
    ['days_between("2026-03-01", "2026-03-31")', "30"],
    ['add_days("2026-12-30", 3)', "2027-01-02"],
    ['add_days("2026-03-01", -1)', "2026-02-28"],
    ['days_until(add_days(today(), 5))', "5"],
  ])("%s → %s", async (code, expected) => {
    expect(await value(code)).toBe(expected);
  });

  it("matches today's date format", async () => {
    expect(await value("today()")).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it.each([
    ['x = 1\nsum(1, "a")', 'Line 2: sum: item 2 is not a number (a)'],
    ["avg()", "Line 1: avg: no numbers given"],
    ["max({})", "Line 1: max: no numbers given"],
    ["min(1, {})", "Line 1: min: item 2 is not a number"],
    ['days_until("24.12.2026")', 'Line 1: days_until: expected a date like "2026-12-24", got 24.12.2026'],
    ['add_days("2026-12-01", "x")', "Line 1: add_days: expected a number of days"],
    ["split(1)", "Line 1: split: expected text"],
    ["join('a')", "Line 1: join: expected a list"],
  ])("%s errors at the user's line", async (code, expected) => {
    expect(await value(code)).toContain(expected);
  });

  it("can be shadowed by the user's own names", async () => {
    expect(await value("local function sum() return 'mine' end\nsum(1, 2)")).toBe("mine");
  });
});
