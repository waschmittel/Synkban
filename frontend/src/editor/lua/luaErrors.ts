/// Beginner-friendly Lua errors (ADR-0028): `formatLuaError` turns the raw
/// `[lua_block]:N:` prefix into `Line N:` for persistence, `luaErrorHint`
/// explains common Lua 5.4 mistakes. Hint rules match the real messages of
/// `wasmoon`'s Lua 5.4 (pinned in `luaErrors.test.ts`).

import { LUA_TIMEOUT_MSG } from "./luaEval";
import { LUA_HELPERS } from "./luaPrelude";
import { LUA_BUILTINS, LUA_KEYWORDS, LUA_STDLIB_MEMBERS, tokenizeLua } from "./luaSyntax";

const RAW_PREFIX = /^\[lua_block\]:(\d+):\s*/;
const LINE_PREFIX = /^Line (\d+):\s*/;

/// Persisted form: leading `[lua_block]:N:` → `Line N:`; anything else unchanged.
export function formatLuaError(raw: string): string {
  return raw.replace(RAW_PREFIX, "Line $1: ");
}

/// The 1-based line of a formatted error (`Line N: …`), or null.
export function luaErrorLine(error: string): number | null {
  const m = LINE_PREFIX.exec(formatLuaError(error));
  return m ? Number(m[1]) : null;
}

/// What a rule sees: the message without its line prefix and the code around
/// the error line. `line`/`prev` have strings and comments blanked out.
interface Ctx {
  msg: string;
  code: string;
  line: string;
  prev: string;
  rawLine: string;
  rawPrev: string;
}

interface Rule {
  re: RegExp;
  hint: (m: RegExpExecArray, ctx: Ctx) => string | null;
}

const KEYWORDS = new Set(LUA_KEYWORDS);
const HELPERS = new Set(LUA_HELPERS.map((h) => h.label));
const STRING_METHODS = (LUA_STDLIB_MEMBERS.string ?? []).map((m) => m.label);
const NO_VALUE_WORDS = new Set(["null", "undefined", "None", "nul", "NULL"]);

const COMMENT_HINT = "Comments start with `--` in Lua (`//` divides numbers, `#` counts items).";
const DIVZERO_HINT = "Whole-number division (`//`) and `%` by zero are not allowed: check the divisor.";

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const either = (ctx: Ctx, re: RegExp) => re.test(ctx.line) || re.test(ctx.prev);

/// `x` → "`x` " for messages naming a variable; "" when unnamed.
const named = (name: string | undefined) => (name ? `\`${name}\` ` : "");

/// The undefined-name hint, with a "Did you mean" for likely typos.
function noValue(name: string, ctx: Ctx): string {
  if (NO_VALUE_WORDS.has(name)) return `Lua's "no value" is \`nil\`, not \`${name}\`.`;
  const guess = closestName(name, ctx.code);
  return `\`${name}\` has no value here — not defined yet, or a typo?${guess ? ` Did you mean \`${guess}\`?` : ""}`;
}

/// Lua lists start at 1: hint for a nil list item.
function listIndex(ctx: Ctx): string {
  return /\[\s*0\s*\]/.test(ctx.line)
    ? "Lua lists start at 1, not 0: the first item is `list[1]`."
    : "That list has no item at this position. Lua lists start at 1; the last item is `list[#list]`.";
}

/// Ordered: the first rule whose `re` matches the message and returns a hint wins.
const RULES: Rule[] = [
  { re: new RegExp(`^${escape(LUA_TIMEOUT_MSG)}`), hint: () => "This is probably an endless loop: check that the loop's condition eventually stops it (or use `break`)." },
  { re: /^not enough memory/, hint: () => "The code used too much memory: perhaps a loop that keeps adding to a list, or a function that calls itself without end." },
  { re: /stack overflow/, hint: () => "A function keeps calling itself without end. Make sure it has a case that returns without calling itself again." },

  // Operators from other languages.
  {
    re: /near '!'/,
    hint: (_, ctx) =>
      /!=/.test(ctx.line) ? "Lua writes \"not equal\" as `~=`, not `!=`." : "Lua writes \"not\" as `not`, e.g. `if not done then`.",
  },
  { re: /near '&'/, hint: () => "Lua writes `&&` as `and`." },
  { re: /near '\|'/, hint: () => "Lua writes `||` as `or`." },
  {
    // `x += 1`, `x++`; the error is at the operator.
    re: /^(?:syntax error|unexpected symbol) near '[-+*/]'/,
    hint: (_, ctx) => {
      const compound = /([\w.[\]]+)\s*([-+*/])=\s*(.*?)\s*$/.exec(ctx.line);
      if (compound) {
        const [, target, op, value] = compound;
        return `Lua has no \`${op}=\`: write \`${target} = ${target} ${op} ${value || "1"}\`.`;
      }
      const inc = /([\w.[\]]+)\s*\+\+/.exec(ctx.line);
      return inc ? `Lua has no \`++\`: write \`${inc[1]} = ${inc[1]} + 1\`.` : null;
    },
  },
  {
    // `x--` is `x` plus a comment; the error shows up on the next statement.
    re: /^syntax error near/,
    hint: (_, ctx) => {
      const re = /^\s*([\w.[\]]+)\s*--/;
      const dec = re.exec(ctx.rawLine) ?? re.exec(ctx.rawPrev);
      return dec && !KEYWORDS.has(dec[1]) ? `\`--\` starts a comment in Lua, so \`${dec[1]}--\` does nothing: write \`${dec[1]} = ${dec[1]} - 1\`.` : null;
    },
  },
  { re: /near '(?:\/\/|#)'/, hint: () => COMMENT_HINT },
  {
    // `// note` on its own line: the error is near the next word.
    re: /^(?:syntax error|unexpected symbol) near/,
    hint: (_, ctx) => (either(ctx, /^\s*(?:\/\/|#)/) ? COMMENT_HINT : null),
  },
  {
    // `x = 1 // note` divides by `note`; calculator mode reads `# note` as its length.
    re: /^attempt to (?:perform arithmetic on|concatenate|get length of) a nil value \(global '(\w+)'\)/,
    hint: (m, ctx) => (new RegExp(`(?://|^\\s*#)\\s*${m[1]}\\b`).test(ctx.line) ? COMMENT_HINT : null),
  },
  { re: /near '=='/, hint: () => "`==` compares two values; to set a variable use a single `=`." },
  { re: /^'(?:then|do)' expected near '='/, hint: () => "To compare, use `==` (a single `=` sets a variable)." },

  // Block structure.
  {
    re: /^'end' expected/,
    hint: (_, ctx) =>
      /\belse\s+if\b/.test(maskCode(ctx.code))
        ? "Lua writes `elseif` as one word: `else if` starts a second `if` that needs its own `end`."
        : null,
  },
  {
    re: /^'end' expected(?: \(to close '(\w+)' at line (\d+)\))?/,
    hint: (m) =>
      `${m[1] ? `The \`${m[1]}\` on line ${m[2]} needs a closing \`end\`. ` : ""}Every \`if\`, \`for\`, \`while\`, \`function\` and \`do\` ends with \`end\`.`,
  },
  { re: /^'until' expected/, hint: () => "A `repeat` loop ends with `until condition`." },
  {
    re: /^'([)}\]])' expected \(to close '([({[])' at line (\d+)\)/,
    hint: (m) => `The \`${m[2]}\` on line ${m[3]} is never closed: add \`${m[1]}\`, and separate items with commas.`,
  },
  { re: /^'\)' expected/, hint: () => "A `(` isn't closed here, or a comma is missing between two values." },
  { re: /^'then' expected/, hint: () => "An `if` condition must be followed by `then`, e.g. `if x > 1 then`." },
  { re: /^'do' expected/, hint: () => "A loop needs `do` after its condition, e.g. `for i = 1, 3 do` or `while x < 3 do`." },
  { re: /^',' expected near 'to'/, hint: () => "Counting loops are written `for i = 1, 10 do`." },
  {
    re: /^<eof> expected near '(end|else|elseif|until)'/,
    hint: (m) => `This \`${m[1]}\` has no matching opening \`if\`, \`for\`, \`while\` or \`function\` — maybe an extra \`end\` above?`,
  },
  { re: /^unexpected symbol near '\['/, hint: () => "Lists use curly braces in Lua: `{ 1, 2, 3 }`." },
  { re: /^<name> expected/, hint: () => "A name is missing here, e.g. `local total = 5`." },

  // Literals.
  { re: /^unfinished string/, hint: () => "This text is missing its closing quote: a string ends on the same line, with the same quote it started with." },
  { re: /^unfinished long string/, hint: () => "A `[[` text is missing its closing `]]`." },
  { re: /^invalid escape sequence/, hint: () => "A backslash in text starts an escape like `\\n`; write `\\\\` for a backslash itself." },
  { re: /^malformed number near '([^']*)'/, hint: (m) => `\`${m[1]}\` is not a number, and names can't start with a digit.` },

  // Wrong types.
  {
    // The string library's arithmetic metamethod: `"a" + "b"`, `"abc" * 2`.
    re: /^attempt to (\w+) a '(\w+)' with a '(\w+)'/,
    hint: (m) =>
      m[1] === "add" && m[2] === "string" && m[3] === "string"
        ? 'To join text, use `..`: `"a" .. "b"`. `+` only adds numbers.'
        : "Text can only be used in arithmetic when it is a number. Join text with `..`, or convert it with `tonumber(...)`.",
  },
  {
    re: /^attempt to concatenate a (nil|table|boolean|function) value(?: \((\w+) '([^']+)'\))?/,
    hint: (m, ctx) => {
      const [, type, kind, name] = m;
      if (type === "nil") {
        if (!name) return "A value joined with `..` is nil (has no value).";
        const guess = kind === "global" ? closestName(name, ctx.code) : null;
        return `\`${name}\` has no value (nil), so \`..\` can't join it. Check the spelling, or use \`tostring(${name})\`.${guess ? ` Did you mean \`${guess}\`?` : ""}`;
      }
      if (type === "table")
        return `${named(name) || "This value "}is a table: \`..\` only joins text and numbers. Use \`join(${name ?? "list"})\` for a list, or pick one field.`;
      return `${named(name) || "This value "}is a ${type}: convert it first with \`tostring(${name ?? "…"})\`.`;
    },
  },
  {
    re: /^attempt to call a nil value \(method '(\w+)'\)/,
    hint: (m, ctx) => {
      const method = m[1];
      if (HELPERS.has(method)) {
        const recv = new RegExp(`([\\w.]+)\\s*:\\s*${method}\\s*\\(`).exec(ctx.line)?.[1];
        return `\`${method}\` is a helper, not a method: write \`${method}(${recv ?? "…"})\`.`;
      }
      const guess = closest(method, STRING_METHODS);
      return `There is no method \`:${method}\` on this value.${guess ? ` Did you mean \`:${guess}\`?` : ""}`;
    },
  },
  {
    // `math.round(…)`: a stdlib module lacks the function.
    re: /^attempt to call a nil value \(field '(\w+)'\)/,
    hint: (m, ctx) => {
      const field = m[1];
      const mod = new RegExp(`\\b(\\w+)\\s*\\.\\s*${field}\\s*\\(`).exec(ctx.line)?.[1];
      if (!mod || !LUA_STDLIB_MEMBERS[mod]) return null;
      if (HELPERS.has(field)) return `\`${mod}.${field}\` doesn't exist; use the \`${field}(…)\` helper instead.`;
      const guess = closest(field, LUA_STDLIB_MEMBERS[mod].map((x) => x.label));
      return `\`${mod}.${field}\` doesn't exist.${guess ? ` Did you mean \`${mod}.${guess}\`?` : ""}`;
    },
  },
  {
    // Constant (`t[1]`) or computed (`t[i]`) list index.
    re: /^attempt to (?:perform arithmetic on|call|index|get length of|concatenate) a nil value \(field '(?:\?|integer index)'\)/,
    hint: (_, ctx) => listIndex(ctx),
  },
  {
    re: /^attempt to (?:perform arithmetic on|call|index|get length of) a nil value(?: \((?:global|local|field|upvalue|constant) '([^']+)'\))?/,
    hint: (m, ctx) => {
      if (/\[\s*0\s*\]/.test(ctx.line)) return listIndex(ctx);
      return m[1] ? noValue(m[1], ctx) : "A value on this line is nil (has no value).";
    },
  },
  {
    re: /^attempt to call a (\w+) value \(for iterator/,
    hint: () => "Count with `for i = 1, 10 do`, or loop over a list with `for i, v in ipairs(list) do`.",
  },
  {
    re: /^attempt to call a (string|number|table|boolean) value(?: \(\w+ '([^']+)'\))?/,
    hint: (m) => `${named(m[2]) || "This value "}is a ${m[1]}, not a function, so it can't be called with \`()\`.`,
  },
  {
    re: /^attempt to index a (number|boolean|string) value(?: \(\w+ '([^']+)'\))?/,
    hint: (m) =>
      m[1] === "string"
        ? `${named(m[2]) || "This value "}is text: it has methods like \`:upper()\`, but you can't store fields in it.`
        : `${named(m[2]) || "This value "}is a ${m[1]}, so it has no fields or methods.`,
  },
  {
    re: /^attempt to compare (?:(\w+) with (\w+)|two (\w+) values)/,
    hint: (m) => {
      const types = m[3] ? [m[3]] : [m[1], m[2]];
      if (types.includes("nil")) return "One side of the comparison has no value (nil): check that the variable is set.";
      if (types.includes("string") && types.includes("number"))
        return "Text and numbers can't be compared with `<` or `>`: convert the text first with `tonumber(...)`.";
      return "Only numbers (or only texts) can be compared with `<` and `>`.";
    },
  },
  {
    // `s.upper()` instead of `s:upper()`.
    re: /^bad argument #1 to '(\w+)' \(\w+ expected, got no value\)/,
    hint: (m, ctx) => {
      const recv = new RegExp(`([\\w]+)\\s*\\.\\s*${m[1]}\\s*\\(`).exec(ctx.line)?.[1];
      return recv && !LUA_STDLIB_MEMBERS[recv]
        ? `Call methods with a colon: \`${recv}:${m[1]}()\`.`
        : `\`${m[1]}\` needs an argument.`;
    },
  },
  {
    re: /^bad argument #(\d+) to '([^']+)' \((\w+) expected, got nil\)/,
    hint: (m) => `Argument ${m[1]} of \`${m[2]}\` has no value (nil); it should be a ${m[3]}.`,
  },
  { re: /^bad 'for' (\w+) \(number expected, got (\w+)\)/, hint: (m) => `The loop's ${m[1]} must be a number, but it is ${m[2]}.` },
  { re: /^attempt to (?:divide by zero|perform 'n%0')/, hint: () => DIVZERO_HINT },
];

/// A short beginner hint for a formatted error, given the block's current code, or null.
export function luaErrorHint(error: string, code: string): string | null {
  const formatted = formatLuaError(error);
  const n = luaErrorLine(formatted);
  const lines = code.split(/\r\n|\r|\n/);
  const masked = maskCode(code).split(/\r\n|\r|\n/);
  const at = (arr: string[], i: number | null) => (i !== null && i >= 1 ? (arr[i - 1] ?? "") : "");
  const ctx: Ctx = {
    msg: formatted.replace(LINE_PREFIX, ""),
    code,
    line: at(masked, n),
    prev: at(masked, n === null ? null : n - 1),
    rawLine: at(lines, n),
    rawPrev: at(lines, n === null ? null : n - 1),
  };
  for (const rule of RULES) {
    const m = rule.re.exec(ctx.msg);
    const hint = m && rule.hint(m, ctx);
    if (hint) return hint;
  }
  return null;
}

/// `code` with strings and comments blanked (line breaks kept), so operator
/// checks don't see text inside them.
function maskCode(code: string): string {
  let out = code;
  for (const t of tokenizeLua(code)) {
    if (t.type !== "string" && t.type !== "comment") continue;
    out = out.slice(0, t.from) + t.text.replace(/[^\r\n]/g, " ") + out.slice(t.to);
  }
  return out;
}

/// The likeliest intended name for an undefined `name`: names in the code,
/// builtins, helpers and `module.member`s.
function closestName(name: string, code: string): string | null {
  const fromCode = tokenizeLua(code)
    .filter((t) => (t.type === "ident" || t.type === "builtin") && !KEYWORDS.has(t.text))
    .map((t) => t.text);
  const stdlib = Object.entries(LUA_STDLIB_MEMBERS).flatMap(([mod, members]) => [mod, ...members.map((m) => `${mod}.${m.label}`)]);
  return closest(name, [...fromCode, ...LUA_BUILTINS.map((b) => b.label), ...HELPERS, ...stdlib]);
}

/// The first candidate within a small, case-insensitive edit distance of
/// `name` (none for names under 3 characters: too many false matches).
function closest(name: string, candidates: Iterable<string>): string | null {
  if (name.length < 3) return null;
  const max = name.length <= 4 ? 1 : 2;
  const low = name.toLowerCase();
  let best: string | null = null;
  let bestDist = max + 1;
  for (const c of new Set(candidates)) {
    if (c === name) continue;
    const d = editDistance(low, c.toLowerCase());
    if (d < bestDist) {
      best = c;
      bestDist = d;
    }
  }
  return best;
}

/// Optimal string alignment distance: insert, delete, substitute, swap neighbours.
function editDistance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return Infinity;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}
