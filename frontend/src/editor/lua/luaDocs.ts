/// Docs for the highlighted Lua completion (ADR-0028): our helpers'
/// (`luaPrelude.ts`), LuaLS's stdlib sentences (`generated/luaStdlibDocs.ts`)
/// with hand-written plain-language text and examples on top, and keywords.
/// `` `code` `` in the text is rendered as code.

import { LUA_STDLIB_DOCS } from "./generated/luaStdlibDocs";
import { LUA_HELPERS } from "./luaPrelude";
import type { LuaCompletionItem } from "./luaSyntax";

export interface LuaDoc {
  /// The call signature.
  detail?: string;
  text: string;
  example?: string;
}

interface HandDoc {
  /// Replaces LuaLS's description.
  text?: string;
  example?: string;
}

/// Plain-language text and examples for the common globals and stdlib
/// members, keyed like `LUA_STDLIB_DOCS`.
export const LUA_HAND_DOCS: Readonly<Record<string, HandDoc>> = {
  print: { text: "Shows values in the block's output, separated by tabs.", example: 'print("total", 42)' },
  tostring: { text: "Converts any value to text.", example: 'tostring(42) → "42"' },
  tonumber: {
    text: "Converts text to a number, or `nil` if it isn't one; `base` reads other bases.",
    example: 'tonumber("3.5") → 3.5, tonumber("ff", 16) → 255',
  },
  type: { example: 'type(42) → "number"' },
  pairs: {
    text: "Loops over every key and value of a table, in no particular order.",
    example: "for key, value in pairs(t) do print(key, value) end",
  },
  ipairs: {
    text: "Loops over a list's items 1, 2, 3, … in order, up to the first `nil`.",
    example: "for i, v in ipairs({ 10, 20 }) do print(i, v) end",
  },
  select: { example: 'select("#", "a", "b") → 2' },
  pcall: {
    text: "Calls `f` and catches its errors: returns `true` and the results, or `false` and the error.",
    example: 'pcall(error, "oops") → false, "oops"',
  },
  error: { text: "Stops with an error message.", example: 'error("price must be positive")' },
  assert: { text: "Stops with `message` when `v` is `false` or `nil`; otherwise returns its arguments.", example: 'assert(n > 0, "n must be positive")' },
  load: { text: "Compiles a string of Lua code into a function (text only).", example: 'load("return 1 + 2")() → 3' },
  math: { text: "Math functions and constants: `math.floor`, `math.sqrt`, `math.pi`, …" },
  string: { text: "Text functions: `string.format`, `string.sub`, `string.upper`, …; also callable as `s:upper()`." },
  table: { text: "List functions: `table.insert`, `table.concat`, `table.sort`, …" },
  utf8: { text: "Functions for UTF-8 text, counting characters rather than bytes." },
  os: { text: "Date and time functions: `os.date`, `os.time`, `os.clock`, `os.difftime`." },
  "math.floor": { text: "Rounds down to a whole number.", example: "math.floor(3.7) → 3" },
  "math.ceil": { text: "Rounds up to a whole number.", example: "math.ceil(3.2) → 4" },
  "math.abs": { example: "math.abs(-5) → 5" },
  "math.max": { text: "The largest of its arguments.", example: "math.max(3, 7, 5) → 7" },
  "math.min": { text: "The smallest of its arguments.", example: "math.min(3, 7, 5) → 3" },
  "math.sqrt": { example: "math.sqrt(16) → 4.0" },
  "math.fmod": { example: "math.fmod(7, 3) → 1" },
  "math.pi": { example: "2 * math.pi * r" },
  "math.random": {
    text: "A random number: a float in [0, 1) without arguments, an integer in [1, `m`] or [`m`, `n`] with them.",
    example: "math.random(1, 6) → e.g. 4",
  },
  "math.randomseed": { text: "Seeds the random generator, making `math.random` repeatable for the same seed." },
  "math.tointeger": { example: "math.tointeger(3.0) → 3" },
  "math.type": { example: 'math.type(1) → "integer"' },
  "string.format": {
    text: "Builds text from a template: `%d` integer, `%.2f` number with 2 decimals, `%s` any value.",
    example: 'string.format("%.2f €", 3.14159) → "3.14 €"',
  },
  "string.sub": { text: "The part of `s` from position `i` to `j` (negative counts from the end).", example: 'string.sub("hello", 2, 4) → "ell"' },
  "string.upper": { example: 'string.upper("hi") → "HI"' },
  "string.lower": { example: 'string.lower("Hi") → "hi"' },
  "string.rep": { example: 'string.rep("ab", 3) → "ababab"' },
  "string.len": { text: "The length of `s` in bytes (use `utf8.len` to count characters).", example: 'string.len("hello") → 5' },
  "string.find": {
    text: "Finds `pat` in `s`: returns its start and end positions, or `nil`.",
    example: 'string.find("hello", "ll") → 3, 4',
  },
  "string.match": { example: 'string.match("v1.25", "%d+") → "1"' },
  "string.gsub": {
    text: "Replaces every match of `pat` in `s` with `repl`; also returns the number of replacements.",
    example: 'string.gsub("a b c", " ", "_") → "a_b_c", 2',
  },
  "string.reverse": { example: 'string.reverse("abc") → "cba"' },
  "string.byte": { example: 'string.byte("A") → 65' },
  "string.char": { example: 'string.char(72, 105) → "Hi"' },
  "table.insert": { text: "Adds `value` to the end of `list`, or at position `pos`.", example: "table.insert(t, 3)  -- {1, 2} → {1, 2, 3}" },
  "table.concat": { text: "Joins a list's items into text, separated by `sep`.", example: 'table.concat({ 1, 2, 3 }, ", ") → "1, 2, 3"' },
  "table.sort": { text: "Sorts `list` in place, ascending unless `comp` says otherwise.", example: "table.sort(t)  -- {3, 1, 2} → {1, 2, 3}" },
  "table.remove": {
    text: "Removes and returns the last item of `list`, or the one at `pos`.",
    example: "table.remove(t) → 3  -- {1, 2, 3} → {1, 2}",
  },
  "table.unpack": { example: "table.unpack({ 1, 2 }) → 1, 2" },
  "os.date": {
    text: "The current (or given) time as text formatted by `fmt`, e.g. `%Y-%m-%d`.",
    example: 'os.date("%Y-%m-%d") → "2026-12-14"',
  },
  "os.time": {
    text: "Seconds since 1970: now, or for a date table with `year`, `month` and `day`.",
    example: "os.time({ year = 2026, month = 12, day = 24 })",
  },
  "utf8.codes": { text: "Loops over the characters of `s`, giving each one's byte position and code point.", example: "for pos, code in utf8.codes(s) do print(pos, code) end" },
  "utf8.len": { example: 'utf8.len("héllo") → 5' },
};

/// One-liners for Lua's keywords.
export const LUA_KEYWORD_DOCS: Readonly<Record<string, HandDoc>> = {
  and: { text: "True when both sides are; returns the first falsy side, else the second.", example: "x > 0 and x < 10" },
  break: { text: "Leaves the innermost loop." },
  do: { text: "Starts a loop body or a block, closed with `end`.", example: "do local tmp = 1 end" },
  else: { text: "The branch of an `if` taken when no condition held." },
  elseif: { text: "Another condition to try when the previous ones failed.", example: 'elseif n == 0 then return "zero"' },
  end: { text: "Closes a `function`, `if`, `for`, `while` or `do` block." },
  false: { text: "The boolean false; with `nil` the only falsy values." },
  for: {
    text: "Loops over a range of numbers, or over a table with `pairs`/`ipairs`.",
    example: "for i = 1, 10 do print(i) end",
  },
  function: { text: "Defines a function.", example: "local function add(a, b) return a + b end" },
  goto: { text: "Jumps to a `::label::`." },
  if: { text: "Runs code only when a condition holds.", example: 'if n > 0 then print("positive") end' },
  in: { text: "Separates the loop variables from the iterator in a `for` loop.", example: "for k, v in pairs(t) do" },
  local: { text: "Declares a variable visible only in the current block.", example: "local total = 0" },
  nil: { text: "No value: what missing variables and table entries hold." },
  not: { text: "Negates a condition: `true` for `nil`/`false`, else `false`.", example: "if not done then" },
  or: { text: "Returns the first truthy side, else the second; handy for defaults.", example: 'name or "unknown"' },
  repeat: { text: "Loops at least once, until the condition after `until` holds.", example: "repeat n = n - 1 until n == 0" },
  return: { text: "Ends a function or the block and gives back values; a block's result is shown after Run.", example: "return total * 1.19" },
  then: { text: "Follows the condition of an `if` or `elseif`." },
  true: { text: "The boolean true." },
  until: { text: "Ends a `repeat` loop once its condition holds." },
  while: { text: "Loops as long as a condition holds.", example: "while n > 1 do n = n / 2 end" },
};

const HELPERS = new Map(LUA_HELPERS.map((h) => [h.label, h]));

/// The docs for a completion item, or null (locals, undocumented names).
export function luaDocFor(item: LuaCompletionItem): LuaDoc | null {
  if (item.kind === "local") return null;
  if (item.kind === "keyword") {
    const kw = LUA_KEYWORD_DOCS[item.label];
    return kw?.text ? { text: kw.text, example: kw.example } : null;
  }
  const helper = item.docKey ? undefined : HELPERS.get(item.label);
  if (helper) return { detail: helper.detail, text: helper.doc, example: helper.example };
  const key = item.docKey ?? item.label;
  const hand = LUA_HAND_DOCS[key];
  const text = hand?.text ?? LUA_STDLIB_DOCS[key];
  // Only call signatures; values (`math.pi`) show theirs in the row already.
  const detail = item.detail?.includes("(") ? item.detail : undefined;
  return text ? { detail, text, example: hand?.example } : null;
}
