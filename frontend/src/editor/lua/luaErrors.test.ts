import { describe, it, expect, beforeAll } from "vitest";
import { LuaFactory } from "wasmoon";
import { LUA_TIMEOUT_MSG, evaluateLuaWithFactory } from "./luaEval";
import { LUA_PRELUDE } from "./luaPrelude";
import { formatLuaError, luaErrorHint, luaErrorLine } from "./luaErrors";

let factory: LuaFactory;
beforeAll(() => {
  factory = new LuaFactory();
});

/// The raw error of `code` as the production evaluator reports it.
async function evalError(code: string): Promise<string | null> {
  return (await evaluateLuaWithFactory(factory, code)).error;
}

/// The raw error of `code` loaded as one statement chunk after the helper
/// prelude: production's fallback when calculator mode can't split the code.
async function stmtError(code: string): Promise<string | null> {
  const lua = await factory.createEngine({ injectObjects: false });
  try {
    await lua.doString(LUA_PRELUDE);
    lua.global.set("__code", code);
    return (await lua.doString(`
      local fn, err = load(__code, "=[lua_block]", "t")
      if not fn then return err end
      local ok, res = pcall(fn)
      if not ok then return tostring(res) end
      return nil
    `)) as string | null;
  } finally {
    lua.global.close();
  }
}

interface Case {
  code: string;
  /// The exact message wasmoon's Lua 5.4 reports (pins the wording hints match).
  raw: string;
  /// A fragment of the hint, or null for no hint.
  hint: string | null;
  /// Run as one statement chunk (calculator mode turns some of these into values).
  stmt?: boolean;
}

const CASES: Record<string, Case> = {
  // Operators from other languages.
  "!= in if": { code: "local x = 1\nif x != 2 then print(x) end", raw: "[lua_block]:2: 'then' expected near '!'", hint: "`~=`" },
  "!= in assignment": { code: "x = a != b", raw: "[lua_block]:1: unexpected symbol near '!'", hint: "`~=`" },
  "!= in call": { code: "print(1 != 2)", raw: "[lua_block]:1: ')' expected near '!'", hint: "`~=`" },
  "!= in while": { code: "while x != 3 do end", raw: "[lua_block]:1: 'do' expected near '!'", hint: "`~=`" },
  "! as not": { code: "if !x then end", raw: "[lua_block]:1: unexpected symbol near '!'", hint: "`not`" },
  "&&": { code: "if a && b then end", raw: "[lua_block]:1: unexpected symbol near '&'", hint: "`and`" },
  "||": { code: "if a || b then end", raw: "[lua_block]:1: unexpected symbol near '|'", hint: "`or`" },
  "+=": { code: "x = 1\nx += 1", raw: "[lua_block]:2: syntax error near '+'", hint: "Lua has no `+=`: write `x = x + 1`" },
  "-=": { code: "x = 1\nx -= 2", raw: "[lua_block]:2: syntax error near '-'", hint: "write `x = x - 2`" },
  "*= on a field": { code: "local t = { n = 1 }\nt.n *= 2", raw: "[lua_block]:2: syntax error near '*'", hint: "write `t.n = t.n * 2`" },
  "/= without spaces": { code: "x=1\nx/=2", raw: "[lua_block]:2: syntax error near '/'", hint: "write `x = x / 2`" },
  "++": { code: "local x = 1\nx++\nprint(x)", raw: "[lua_block]:2: syntax error near '+'", hint: "Lua has no `++`: write `x = x + 1`" },
  "-- as decrement": { code: "local x = 10\nx--\nprint(x)", raw: "[lua_block]:3: syntax error near 'print'", hint: "`x--` does nothing: write `x = x - 1`", stmt: true },
  "-- as decrement, last line": { code: "local x = 10\nx--", raw: "[lua_block]:2: syntax error near <eof>", hint: "`x = x - 1`", stmt: true },
  "= in if": { code: "if x = 1 then end", raw: "[lua_block]:1: 'then' expected near '='", hint: "use `==`" },
  "== as statement": { code: "x == 1", raw: "[lua_block]:1: syntax error near '=='", hint: "single `=`", stmt: true },

  // Comments.
  "// on the first line": { code: "// comment\nx = 1", raw: "[lua_block]:1: unexpected symbol near '//'", hint: "start with `--`" },
  "// on its own line": { code: "x = 1\n// note here\ny = 2", raw: "[lua_block]:3: syntax error near 'y'", hint: "start with `--`" },
  "// after code": { code: "x = 1 // comment", raw: "[lua_block]:1: attempt to perform arithmetic on a nil value (global 'comment')", hint: "start with `--`" },
  "// one word on its own line": { code: "x = 1\n// note\ny = 2", raw: "[lua_block]:2: attempt to perform arithmetic on a nil value (global 'note')", hint: "start with `--`" },
  "# on its own line": { code: "x = 1\n# note\ny = 2", raw: "[lua_block]:2: unexpected symbol near '#'", hint: "start with `--`", stmt: true },
  // Calculator mode evaluates `# note` as the length of `note`.
  "# on its own line, calculator mode": {
    code: "x = 1\n# note\ny = 2",
    raw: "[lua_block]:2: attempt to get length of a nil value (global 'note')",
    hint: "start with `--`",
  },
  "# heading after code": { code: "x = 1\n# total\nreturn x", raw: "[lua_block]:2: attempt to get length of a nil value (global 'total')", hint: "start with `--`" },
  "# after code": { code: "x = 1 # comment", raw: "[lua_block]:1: unexpected symbol near '#'", hint: "start with `--`" },

  // Block structure.
  "missing end (if)": { code: "if x then\n  print(1)\n", raw: "[lua_block]:3: 'end' expected (to close 'if' at line 1) near <eof>", hint: "The `if` on line 1 needs a closing `end`" },
  "missing end (for)": { code: "for i = 1, 3 do\nprint(i)", raw: "[lua_block]:2: 'end' expected (to close 'for' at line 1) near <eof>", hint: "The `for` on line 1" },
  "missing end (function), not at eof": {
    code: "function f(a)\n  return a\n\nprint(f(1))",
    raw: "[lua_block]:4: 'end' expected (to close 'function' at line 1) near 'print'",
    hint: "The `function` on line 1",
  },
  "missing end (while)": { code: "while true do\n", raw: "[lua_block]:2: 'end' expected (to close 'while' at line 1) near <eof>", hint: "`while`" },
  "missing until": { code: "repeat\nx = 1", raw: "[lua_block]:2: 'until' expected (to close 'repeat' at line 1) near <eof>", hint: "`until condition`" },
  "else if": {
    code: "if x == 1 then\n  y = 2\nelse if x == 2 then\n  y = 3\nend",
    raw: "[lua_block]:5: 'end' expected (to close 'if' at line 1) near <eof>",
    hint: "`elseif` as one word",
  },
  "missing then": { code: "local x = 1\nif x > 1\n  print(x)\nend", raw: "[lua_block]:3: 'then' expected near 'print'", hint: "followed by `then`" },
  "missing then after elseif": { code: "if x then\nelseif y\nend", raw: "[lua_block]:3: 'then' expected near 'end'", hint: "followed by `then`" },
  "missing do (for)": { code: "for i = 1, 3\nprint(i) end", raw: "[lua_block]:2: 'do' expected near 'print'", hint: "needs `do`" },
  "missing do (while)": { code: "while x\nprint(1) end", raw: "[lua_block]:2: 'do' expected near 'print'", hint: "needs `do`" },
  "for … to": { code: "for i = 1 to 3 do end", raw: "[lua_block]:1: ',' expected near 'to'", hint: "`for i = 1, 10 do`" },
  "unclosed {": { code: "x = {1, 2\nprint(x)", raw: "[lua_block]:2: '}' expected (to close '{' at line 1) near 'print'", hint: "The `{` on line 1 is never closed: add `}`" },
  "missing comma in call": { code: 'print("a" "b")', raw: "[lua_block]:1: ')' expected near '\"b\"'", hint: "comma is missing" },
  "stray else": { code: "else", raw: "[lua_block]:1: <eof> expected near 'else'", hint: "This `else` has no matching" },
  "[ list": { code: "local t = [1, 2, 3]", raw: "[lua_block]:1: unexpected symbol near '['", hint: "`{ 1, 2, 3 }`" },
  "local without name": { code: "local = 5", raw: "[lua_block]:1: <name> expected near '='", hint: "A name is missing" },

  // Literals.
  "unfinished string": { code: 'local s = "abc\nprint(s)', raw: "[lua_block]:1: unfinished string near '\"abc'", hint: "closing quote" },
  "unfinished string at eof": { code: "local s = 'abc", raw: "[lua_block]:1: unfinished string near <eof>", hint: "closing quote" },
  "unfinished long string": { code: "local s = [[abc", raw: "[lua_block]:1: unfinished long string (starting at line 1) near <eof>", hint: "`]]`" },
  "invalid escape": { code: "return 'abc\\q'", raw: "[lua_block]:1: invalid escape sequence near ''abc\\q'", hint: "`\\\\`" },
  "malformed number": { code: "local 1x = 2", raw: "[lua_block]:1: malformed number near '1x'", hint: "`1x` is not a number" },

  // Text and arithmetic.
  '"a" + "b"': { code: 'return "a" + "b"', raw: "[lua_block]:1: attempt to add a 'string' with a 'string'", hint: 'join text, use `..`: `"a" .. "b"`' },
  "text + number": { code: 'local s = "abc"\nreturn s + 1', raw: "[lua_block]:2: attempt to add a 'string' with a 'number'", hint: "`tonumber(...)`" },
  "text * number": { code: 'local s = "abc"\nreturn s * 2', raw: "[lua_block]:2: attempt to mul a 'string' with a 'number'", hint: "`tonumber(...)`" },
  "-text": { code: 'local a = "x"\nreturn -a', raw: "[lua_block]:2: attempt to unm a 'string' with a 'string'", hint: "`tonumber(...)`" },
  "concat nil local": { code: 'local n\nreturn "a" .. n', raw: "[lua_block]:2: attempt to concatenate a nil value (local 'n')", hint: "`n` has no value (nil), so `..` can't join it. Check the spelling, or use `tostring(n)`." },
  "concat nil global, typo": {
    code: 'local name = "Al"\nreturn "Hi " .. nmae',
    raw: "[lua_block]:2: attempt to concatenate a nil value (global 'nmae')",
    hint: "Did you mean `name`?",
  },
  "concat nil field": { code: 'local p = {}\nreturn "x" .. p.name', raw: "[lua_block]:2: attempt to concatenate a nil value (field 'name')", hint: "`name` has no value (nil)" },
  "concat nil, unnamed": { code: 'return "a" .. nil', raw: "[lua_block]:1: attempt to concatenate a nil value", hint: "joined with `..` is nil" },
  "concat table": { code: 'local t = {}\nreturn "a" .. t', raw: "[lua_block]:2: attempt to concatenate a table value (local 't')", hint: "`t` is a table: `..` only joins text and numbers. Use `join(t)`" },
  "concat table, unnamed": { code: 'return "a" .. {}', raw: "[lua_block]:1: attempt to concatenate a table value", hint: "This value is a table" },
  "concat boolean": { code: 'local b = true\nreturn "a" .. b', raw: "[lua_block]:2: attempt to concatenate a boolean value (local 'b')", hint: "`tostring(b)`" },
  "concat function": { code: 'local f = function() end\nreturn "a" .. f', raw: "[lua_block]:2: attempt to concatenate a function value (local 'f')", hint: "is a function" },

  // Names without a value.
  "typo in arithmetic": {
    code: "price = 3\nreturn pricee * 2",
    raw: "[lua_block]:2: attempt to perform arithmetic on a nil value (global 'pricee')",
    hint: "`pricee` has no value here — not defined yet, or a typo? Did you mean `price`?",
  },
  "typo of a builtin": { code: "return tostrin(1)", raw: "[lua_block]:1: attempt to call a nil value (global 'tostrin')", hint: "Did you mean `tostring`?" },
  "typo of a helper": { code: "return days_untl('2026-12-24')", raw: "[lua_block]:1: attempt to call a nil value (global 'days_untl')", hint: "Did you mean `days_until`?" },
  "module.member without the dot": { code: "return mathfloor(2)", raw: "[lua_block]:1: attempt to call a nil value (global 'mathfloor')", hint: "Did you mean `math.floor`?" },
  "module in wrong case": { code: "return Math.floor(2)", raw: "[lua_block]:1: attempt to index a nil value (global 'Math')", hint: "Did you mean `math`?" },
  "undefined, no close name": { code: "return foo()", raw: "[lua_block]:1: attempt to call a nil value (global 'foo')", hint: "`foo` has no value here — not defined yet, or a typo?" },
  "nil local": { code: "local z\nreturn z + 1", raw: "[lua_block]:2: attempt to perform arithmetic on a nil value (local 'z')", hint: "`z` has no value here" },
  "nil field": { code: "local t = {}\nreturn t.y.z", raw: "[lua_block]:2: attempt to index a nil value (field 'y')", hint: "`y` has no value here" },
  "nil upvalue": { code: "local x\nlocal function f() return x + 1 end\nreturn f()", raw: "[lua_block]:2: attempt to perform arithmetic on a nil value (upvalue 'x')", hint: "`x` has no value here" },
  "nil parameter": { code: "function f(x) return x * 2 end\nreturn f()", raw: "[lua_block]:1: attempt to perform arithmetic on a nil value (local 'x')", hint: "`x` has no value here" },
  "nil length": { code: "return #nil", raw: "[lua_block]:1: attempt to get length of a nil value", hint: "is nil" },
  "null": { code: "x = null + 1", raw: "[lua_block]:1: attempt to perform arithmetic on a nil value (global 'null')", hint: "`nil`, not `null`" },
  "nil method receiver": { code: "local s = nil\nreturn s:upper()", raw: "[lua_block]:2: attempt to index a nil value (local 's')", hint: "`s` has no value here" },

  // Missing functions and methods.
  "math.round": { code: "return math.round(2.5)", raw: "[lua_block]:1: attempt to call a nil value (field 'round')", hint: "`math.round` doesn't exist; use the `round(…)` helper instead." },
  "string.trim": { code: 'return string.trim(" x ")', raw: "[lua_block]:1: attempt to call a nil value (field 'trim')", hint: "use the `trim(…)` helper" },
  "math typo": { code: "return math.flor(2.5)", raw: "[lua_block]:1: attempt to call a nil value (field 'flor')", hint: "Did you mean `math.floor`?" },
  "field call on own table": { code: "local t = {}\nreturn t.go()", raw: "[lua_block]:2: attempt to call a nil value (field 'go')", hint: "`go` has no value here" },
  "unknown method": { code: 'local s = "abc"\nreturn s:foo()', raw: "[lua_block]:2: attempt to call a nil value (method 'foo')", hint: "There is no method `:foo` on this value." },
  "method typo": { code: 'local s = "abc"\nreturn s:uper()', raw: "[lua_block]:2: attempt to call a nil value (method 'uper')", hint: "Did you mean `:upper`?" },
  "helper as method": { code: 'local s = " x "\nreturn s:trim()', raw: "[lua_block]:2: attempt to call a nil value (method 'trim')", hint: "write `trim(s)`" },
  "method on a number": { code: "local n = 5\nreturn n:upper()", raw: "[lua_block]:2: attempt to index a number value (local 'n')", hint: "`n` is a number, so it has no fields or methods." },
  "method on a literal number": { code: "return (5):abs()", raw: "[lua_block]:1: attempt to index a number value", hint: "This value is a number" },
  "field on a boolean": { code: "local x = true\nreturn x.y", raw: "[lua_block]:2: attempt to index a boolean value (local 'x')", hint: "is a boolean" },
  "field into text": { code: "local s = 'abc'\ns.x = 1", raw: "[lua_block]:2: attempt to index a string value (local 's')", hint: "can't store fields" },
  "dot instead of colon": { code: 'local s = "abc"\nprint(s.upper())', raw: "[lua_block]:2: bad argument #1 to 'upper' (string expected, got no value)", hint: "colon: `s:upper()`" },
  "stdlib call without argument": { code: "return string.upper()", raw: "[lua_block]:1: bad argument #1 to 'upper' (string expected, got no value)", hint: "`upper` needs an argument." },
  "nil argument": { code: "return string.upper(nil)", raw: "[lua_block]:1: bad argument #1 to 'upper' (string expected, got nil)", hint: "Argument 1 of `upper` has no value" },
  "calling text": { code: 'local s = "x"\nreturn s()', raw: "[lua_block]:2: attempt to call a string value (local 's')", hint: "`s` is a string, not a function" },
  "for … in a number": { code: "for i in 1, 3 do end", raw: "[lua_block]:1: attempt to call a number value (for iterator 'for iterator')", hint: "`for i, v in ipairs(list) do`" },
  "nil for limit": { code: "local n\nfor i = 1, n do end", raw: "[lua_block]:2: bad 'for' limit (number expected, got nil)", hint: "The loop's limit must be a number, but it is nil." },

  // Lists start at 1.
  "t[0] arithmetic": { code: "local t = {1,2,3}\nreturn t[0] + 1", raw: "[lua_block]:2: attempt to perform arithmetic on a nil value (field 'integer index')", hint: "Lua lists start at 1, not 0" },
  "t[0] index": { code: "local t = {{a=1}}\nreturn t[0].a", raw: "[lua_block]:2: attempt to index a nil value (field 'integer index')", hint: "start at 1, not 0" },
  "t[i] with i = 0": { code: "local t = {1,2}\nlocal i = 0\nreturn t[i] + 1", raw: "[lua_block]:3: attempt to perform arithmetic on a nil value (field '?')", hint: "has no item at this position" },
  "past the end": { code: "local t = {1,2,3}\nreturn t[4] * 2", raw: "[lua_block]:2: attempt to perform arithmetic on a nil value (field 'integer index')", hint: "`list[#list]`" },
  "[0] on a nil local": { code: "local list\nreturn list[0] + 1", raw: "[lua_block]:2: attempt to index a nil value (local 'list')", hint: "start at 1, not 0" },

  // Comparisons.
  "number < nil": { code: "local x\nreturn x > 1", raw: "[lua_block]:2: attempt to compare number with nil", hint: "has no value (nil)" },
  "string < number": { code: 'return "a" < 1', raw: "[lua_block]:1: attempt to compare string with number", hint: "`tonumber(...)`" },
  "number < string": { code: 'return 1 < "a"', raw: "[lua_block]:1: attempt to compare number with string", hint: "`tonumber(...)`" },
  "two tables": { code: "return {} < {}", raw: "[lua_block]:1: attempt to compare two table values", hint: "Only numbers" },

  // Limits.
  "endless loop": { code: "while true do end", raw: LUA_TIMEOUT_MSG, hint: "endless loop" },
  // The 16 MB cap is hit before Lua's stack limit.
  "endless recursion": { code: "local function f() return f() + 1 end\nreturn f()", raw: "not enough memory", hint: "calls itself" },
  "endless recursion, statement chunk": {
    code: "local function f() return f() + 1 end\nreturn f()",
    raw: "[lua_block]:1: stack overflow",
    hint: "calling itself",
    stmt: true,
  },
  "growing list": { code: "local t = {}\nwhile true do t[#t + 1] = string.rep('x', 1000) end", raw: "not enough memory", hint: "too much memory" },
  "integer division by zero": { code: "return 1//0", raw: "[lua_block]:1: attempt to divide by zero", hint: "by zero" },
  "modulo zero": { code: "return 1 % 0", raw: "[lua_block]:1: attempt to perform 'n%0'", hint: "by zero" },

  // Messages without a hint.
  "error() with level 0": { code: 'error("boom", 0)', raw: "boom", hint: null },
  "error() with a message": { code: 'error("boom")', raw: "[lua_block]:1: boom", hint: null },
  "error(nil)": { code: "error(nil)", raw: "nil", hint: null },
  "error(42)": { code: "error(42)", raw: "42", hint: null },
  "goto": { code: "goto done", raw: "[lua_block]:1: no visible label 'done' for <goto> at line 1", hint: null },

  // Helper errors (already plain) point at the user's line.
  "sum of text": { code: 'local x = sum(1, "abc")', raw: "[lua_block]:1: sum: item 2 is not a number (abc)", hint: null },
  "avg of nothing": { code: "x = avg()", raw: "[lua_block]:1: avg: no numbers given", hint: null },
  "min of text": { code: 'local m = min(1, "q")\nprint(m)', raw: "[lua_block]:1: min: item 2 is not a number (q)", hint: null },
  "bad date": { code: 'local d = days_until("tomorrow")', raw: '[lua_block]:1: days_until: expected a date like "2026-12-24", got tomorrow', hint: null },
  // A tail call drops the caller's frame: no line.
  "helper in a tail call": { code: 'return sum(1, "abc")', raw: "sum: item 2 is not a number (abc)", hint: null },
};

describe("luaErrorHint on real Lua 5.4 errors", () => {
  it.each(Object.entries(CASES))("%s", async (_, c) => {
    const raw = await (c.stmt ? stmtError(c.code) : evalError(c.code));
    expect(raw).toBe(c.raw);
    const hint = luaErrorHint(formatLuaError(raw!), c.code);
    if (c.hint === null) expect(hint).toBeNull();
    else expect(hint).toContain(c.hint);
  });

  it("division by zero results aren't errors and get no hint", async () => {
    for (const code of ["1/0", "0/0", "-1/0", "return 0/0"]) {
      const res = await evaluateLuaWithFactory(factory, code);
      expect(res.error).toBeNull();
      expect(JSON.stringify(res)).toMatch(/inf|nan/);
    }
    for (const value of ["inf", "-inf", "nan", "-nan", "=> -nan"]) expect(luaErrorHint(value, "0/0")).toBeNull();
  });
});

describe("formatLuaError", () => {
  it.each([
    ["[lua_block]:3: attempt to call a nil value (global 'f')", "Line 3: attempt to call a nil value (global 'f')"],
    ["[lua_block]:12:no space", "Line 12: no space"],
    ["boom", "boom"],
    ["", ""],
    [LUA_TIMEOUT_MSG, LUA_TIMEOUT_MSG],
    // Only the leading prefix.
    ["[lua_block]:1: a\n[lua_block]:2: b", "Line 1: a\n[lua_block]:2: b"],
    ["x [lua_block]:1: y", "x [lua_block]:1: y"],
    ['[string "x"]:1: y', '[string "x"]:1: y'],
    ["Line 4: already formatted", "Line 4: already formatted"],
  ])("%j → %j", (raw, formatted) => {
    expect(formatLuaError(raw)).toBe(formatted);
    expect(formatLuaError(formatted)).toBe(formatted);
  });
});

describe("luaErrorLine", () => {
  it.each([
    ["Line 3: boom", 3],
    ["Line 120: boom", 120],
    ["[lua_block]:7: raw is accepted too", 7],
    ["boom", null],
    ["", null],
    ["line 3: lower case", null],
    ["x Line 3: not leading", null],
  ])("%j → %j", (error, line) => {
    expect(luaErrorLine(error)).toBe(line);
  });
});

describe("luaErrorHint corner cases", () => {
  it("accepts raw errors as well as formatted ones", () => {
    const raw = "[lua_block]:2: syntax error near '+'";
    expect(luaErrorHint(raw, "x = 1\nx += 1")).toBe(luaErrorHint(formatLuaError(raw), "x = 1\nx += 1"));
  });

  it("returns null for unknown errors", () => {
    expect(luaErrorHint("Line 1: something odd", "x = 1")).toBeNull();
    expect(luaErrorHint("", "")).toBeNull();
    expect(luaErrorHint("table: 0x1234", "error({})")).toBeNull();
  });

  it("tolerates empty code and lines beyond the code (stale errors)", () => {
    expect(luaErrorHint("Line 9: syntax error near '+'", "x = 1")).toBeNull();
    expect(luaErrorHint("Line 9: syntax error near '+'", "")).toBeNull();
    expect(luaErrorHint("Line 0: syntax error near '+'", "x += 1")).toBeNull();
    // Rules that don't need the line still apply.
    expect(luaErrorHint("Line 9: 'end' expected (to close 'if' at line 1) near <eof>", "")).toContain("`if` on line 1");
    expect(luaErrorHint("Line 9: attempt to call a nil value (global 'pricee')", "")).toContain("`pricee` has no value");
  });

  it("reads lines split by CRLF and CR", () => {
    expect(luaErrorHint("Line 2: syntax error near '+'", "x = 1\r\nx += 1\r\n")).toContain("`x = x + 1`");
    expect(luaErrorHint("Line 2: syntax error near '+'", "x = 1\rx += 1")).toContain("`x = x + 1`");
    expect(luaErrorHint("Line 3: syntax error near 'y'", "x = 1\r\n// note\r\ny = 2")).toContain("`--`");
  });

  it("matches multi-line messages by their first line", () => {
    expect(luaErrorHint("Line 1: attempt to compare number with nil\nstack traceback: …", "x < 1")).toContain("(nil)");
  });

  it("ignores operators inside strings and comments", () => {
    // `+=` only in a comment / string: no compound-assignment hint.
    expect(luaErrorHint("Line 1: syntax error near '+'", "x + -- y += 1")).toBeNull();
    expect(luaErrorHint("Line 1: syntax error near '+'", 'x + "y += 1"')).toBeNull();
    // `!=` only in a string: the `not` hint.
    expect(luaErrorHint("Line 1: unexpected symbol near '!'", 'x = !y .. "!="')).toContain("`not`");
    // `else if` only in a comment.
    expect(luaErrorHint("Line 3: 'end' expected (to close 'if' at line 1) near <eof>", "if a then\n-- else if b\n")).toContain("`if` on line 1");
  });

  it("doesn't mistake `end --` for a decrement", () => {
    expect(luaErrorHint("Line 2: syntax error near 'z'", "end -- done\nz z")).toBeNull();
  });

  it("only uses `//` as a comment hint when the nil name follows it", () => {
    expect(luaErrorHint("Line 1: attempt to perform arithmetic on a nil value (global 'y')", "x = y // 2")).toContain("`y` has no value");
  });

  it("doesn't suggest names for very short ones", () => {
    expect(luaErrorHint("Line 1: attempt to perform arithmetic on a nil value (global 'y')", "x = 1\nreturn y + 1")).toBe(
      "`y` has no value here — not defined yet, or a typo?",
    );
  });

  it("prefers names from the code over builtins", () => {
    expect(luaErrorHint("Line 2: attempt to call a nil value (global 'prnt')", "local prnt2 = 1\nprnt(1)")).toContain("`prnt2`");
    expect(luaErrorHint("Line 1: attempt to call a nil value (global 'prnt')", "prnt(1)")).toContain("`print`");
    expect(luaErrorHint("Line 2: attempt to call a nil value (global 'totl')", "local total = 1\ntotl(1)")).toContain("`total`");
  });
});
