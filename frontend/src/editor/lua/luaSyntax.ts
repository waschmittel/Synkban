/// Native ProseMirror syntax highlighting and autocompletion candidates for
/// `lua_block` nodes (ADR-0028; the popup is `luaCompletionPopup.ts`). Zero
/// external dependencies.

import { Plugin, type EditorState } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import { schema } from "../schema";
import { LUA_HELPERS } from "./luaPrelude";
import { LUA_BUILTINS, LUA_STDLIB_MEMBERS } from "./luaNames";

export { LUA_BUILTINS, LUA_STDLIB_MEMBERS };

export type LuaTokenType =
  | "keyword"
  | "builtin"
  | "string"
  | "number"
  | "comment"
  | "ident"
  | "op";

export interface LuaToken {
  type: LuaTokenType;
  from: number;
  to: number;
  text: string;
  closed?: boolean;
}

export interface LuaCompletionItem {
  label: string;
  insert: string;
  kind: "keyword" | "builtin" | "local";
  detail?: string;
  /// The docs name (`luaDocs.ts`) when it isn't `label`: `math.floor`.
  docKey?: string;
}

export interface LuaCompletionResult {
  from: number;
  to: number;
  items: LuaCompletionItem[];
}

export const LUA_KEYWORDS: readonly string[] = [
  "and",
  "break",
  "do",
  "else",
  "elseif",
  "end",
  "false",
  "for",
  "function",
  "goto",
  "if",
  "in",
  "local",
  "nil",
  "not",
  "or",
  "repeat",
  "return",
  "then",
  "true",
  "until",
  "while",
];

const KEYWORD_SET = new Set<string>(LUA_KEYWORDS);

const BUILTIN_SET = new Set<string>([...LUA_BUILTINS, ...LUA_HELPERS].map((b) => b.label));

const STDLIB_MEMBER_SETS: Record<string, Set<string>> = Object.fromEntries(
  Object.entries(LUA_STDLIB_MEMBERS).map(([mod, list]) => [
    mod,
    new Set(list.map((m) => m.label)),
  ]),
);

interface Scanned {
  end: number;
  /// False when the string or comment runs to the end of the code unterminated.
  closed: boolean;
}

/// A long bracket `[[ … ]]` / `[==[ … ]==]` at `start`, or null.
function matchLongBracket(code: string, start: number): Scanned | null {
  if (code[start] !== "[") return null;
  let eq = 0;
  let i = start + 1;
  while (code[i] === "=") {
    eq++;
    i++;
  }
  if (code[i] !== "[") return null;
  const close = "]" + "=".repeat(eq) + "]";
  const idx = code.indexOf(close, i + 1);
  return idx === -1
    ? { end: code.length, closed: false }
    : { end: idx + close.length, closed: true };
}

function isDigit(ch: string): boolean {
  return ch >= "0" && ch <= "9";
}

function isHexDigit(ch: string): boolean {
  return (
    (ch >= "0" && ch <= "9") ||
    (ch >= "a" && ch <= "f") ||
    (ch >= "A" && ch <= "F")
  );
}

function isIdentStart(ch: string): boolean {
  return (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || ch === "_";
}

function isIdentCont(ch: string): boolean {
  return isIdentStart(ch) || isDigit(ch);
}

function isSpace(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\r" || ch === "\n";
}

const TWO_CHAR_OPS = new Set(["..", "==", "~=", "<=", ">=", "//", "<<", ">>", "::"]);

function skipWhile(code: string, i: number, test: (ch: string) => boolean): number {
  while (i < code.length && test(code[i])) i++;
  return i;
}

/// `--[[ … ]]` or `-- …` up to (not including) the line end; a line comment
/// is closed once its line ends.
function scanComment(code: string, start: number): Scanned {
  const long = matchLongBracket(code, start + 2);
  if (long) return long;
  const nl = code.indexOf("\n", start + 2);
  return nl === -1 ? { end: code.length, closed: false } : { end: nl, closed: true };
}

/// `"…"` or `'…'` with backslash escapes; a newline ends it unclosed.
function scanShortString(code: string, start: number): Scanned {
  const quote = code[start];
  let i = start + 1;
  while (i < code.length) {
    const c = code[i];
    if (c === "\n") break;
    if (c === "\\") {
      i += i + 1 < code.length ? 2 : 1;
      continue;
    }
    i++;
    if (c === quote) return { end: i, closed: true };
  }
  return { end: i, closed: false };
}

/// Decimal (`1`, `2.5`, `.5`, `3e-2`) or hex (`0xFF`, `0x1.8p3`) number.
function scanNumber(code: string, start: number): number {
  const hex = code[start] === "0" && (code[start + 1] === "x" || code[start + 1] === "X");
  const digit = hex ? isHexDigit : isDigit;
  let i = skipWhile(code, hex ? start + 2 : start, digit);
  // A fraction — after a decimal, not the `..` concatenation operator.
  if (code[i] === "." && (hex || code[i + 1] !== ".")) i = skipWhile(code, i + 1, digit);
  const [exp, EXP] = hex ? ["p", "P"] : ["e", "E"];
  if (code[i] === exp || code[i] === EXP) {
    i++;
    if (code[i] === "+" || code[i] === "-") i++;
    i = skipWhile(code, i, isDigit);
  }
  return i;
}

/// Keywords, builtins and members of a stdlib module (`math.floor`, written
/// without spaces) are highlighted; other names are plain identifiers.
function identType(tokens: LuaToken[], text: string, start: number): LuaTokenType {
  const dot = tokens[tokens.length - 1];
  const mod = tokens[tokens.length - 2];
  const stdlibMember =
    dot?.type === "op" &&
    dot.text === "." &&
    dot.to === start &&
    mod?.to === dot.from &&
    STDLIB_MEMBER_SETS[mod.text]?.has(text);
  if (stdlibMember) return "builtin";
  if (KEYWORD_SET.has(text)) return "keyword";
  return BUILTIN_SET.has(text) ? "builtin" : "ident";
}

/// Tokenizes a Lua 5.4 source string for syntax highlighting and identifier
/// scraping. Preserves exact UTF-16 character offsets for ProseMirror.
export function tokenizeLua(code: string): LuaToken[] {
  const tokens: LuaToken[] = [];
  const push = (type: LuaTokenType, from: number, to: number) =>
    tokens.push({ type, from, to, text: code.slice(from, to) });
  const pushScanned = (type: "comment" | "string", from: number, { end, closed }: Scanned) =>
    tokens.push({ type, from, to: end, text: code.slice(from, end), closed });

  let i = 0;
  while (i < code.length) {
    const ch = code[i];
    if (isSpace(ch)) {
      i++;
      continue;
    }
    const start = i;
    const longString = matchLongBracket(code, start);
    if (ch === "-" && code[i + 1] === "-") {
      pushScanned("comment", start, scanComment(code, start));
    } else if (longString) {
      pushScanned("string", start, longString);
    } else if (ch === '"' || ch === "'") {
      pushScanned("string", start, scanShortString(code, start));
    } else if (isDigit(ch) || (ch === "." && isDigit(code[i + 1] ?? ""))) {
      push("number", start, scanNumber(code, start));
    } else if (isIdentStart(ch)) {
      const end = skipWhile(code, start + 1, isIdentCont);
      const text = code.slice(start, end);
      tokens.push({ type: identType(tokens, text, start), from: start, to: end, text });
    } else {
      push("op", start, start + (TWO_CHAR_OPS.has(code.slice(start, start + 2)) ? 2 : 1));
    }
    i = tokens[tokens.length - 1].to;
  }

  return tokens;
}

/// Extracts local variable, function, and parameter names from tokenized Lua,
/// ignoring any identifier currently being edited at `caretOffset`.
function extractLocalNames(tokens: LuaToken[], caretOffset?: number): string[] {
  const names = new Set<string>();
  const skipComments = (idx: number) => {
    while (idx < tokens.length && tokens[idx].type === "comment") idx++;
    return idx;
  };
  const isOp = (idx: number, text: string) => tokens[idx]?.type === "op" && tokens[idx].text === text;
  const addIdent = (tok: LuaToken | undefined) => {
    if (!tok || tok.type !== "ident") return;
    if (caretOffset !== undefined && tok.from <= caretOffset && caretOffset <= tok.to) return;
    names.add(tok.text);
  };
  /// Adds the names of `a, b, c` starting at `j`, up to the `stop` operator.
  const addNameList = (j: number, stop?: string) => {
    while (j < tokens.length && !(stop && isOp(j, stop))) {
      addIdent(tokens[j]);
      j = skipComments(j + 1);
      if (!isOp(j, ",")) break;
      j = skipComments(j + 1);
    }
  };

  tokens.forEach((t, i) => {
    if (t.type !== "keyword") return;
    let j = skipComments(i + 1);
    if (t.text === "local") {
      // `local function f` or `local a, b`
      if (tokens[j]?.type === "keyword" && tokens[j].text === "function") addIdent(tokens[skipComments(j + 1)]);
      else addNameList(j);
    } else if (t.text === "function") {
      // `function f(a, b)`
      if (tokens[j]?.type === "ident") {
        addIdent(tokens[j]);
        j = skipComments(j + 1);
      }
      if (isOp(j, "(")) addNameList(skipComments(j + 1), ")");
    } else if (t.text === "for") {
      // `for i, v`
      addNameList(j);
    }
  });
  for (const path of collectAssignments(tokens, caretOffset).keys()) if (!path.includes(".")) names.add(path);
  return [...names];
}

/// Fields assigned in the code, by owner path: `t = { a = 1 }`, `t.b = 2`,
/// `function t.f()` and `function t:m()` give `t` → {a, b, f, m}; a plain
/// assignment (`x = 1`, a global) is listed under its own name with no fields.
function collectAssignments(tokens: LuaToken[], caretOffset?: number): Map<string, Set<string>> {
  const toks = tokens.filter((t) => t.type !== "comment");
  const out = new Map<string, Set<string>>();
  const isOp = (i: number, text: string) => toks[i]?.type === "op" && toks[i].text === text;
  const touchesCaret = (t: LuaToken) => caretOffset !== undefined && t.from <= caretOffset && caretOffset <= t.to;
  const add = (owner: string, tok: LuaToken) => {
    if (!out.has(owner)) out.set(owner, new Set());
    if (!touchesCaret(tok)) out.get(owner)!.add(tok.text);
  };
  /// Names the fields of the table constructor opening at `open`, nested ones
  /// too; returns the index after it.
  const fieldsOf = (open: number, owner: string) => {
    let depth = 0;
    for (let i = open; i < toks.length; i++) {
      const t = toks[i];
      if (t.type === "op" && "{([".includes(t.text)) depth++;
      else if (t.type === "op" && "})]".includes(t.text) && --depth === 0) return i + 1;
      else if (depth === 1 && t.type === "ident" && isOp(i + 1, "=") && ["{", ",", ";"].includes(toks[i - 1]?.text)) {
        add(owner, t);
        if (isOp(i + 2, "{")) i = fieldsOf(i + 2, `${owner}.${t.text}`) - 1;
      }
    }
    return toks.length;
  };
  for (let i = 0; i < toks.length; i++) {
    const isFn = toks[i].type === "keyword" && toks[i].text === "function";
    const start = isFn ? i + 1 : i;
    if (toks[start]?.type !== "ident" || isOp(start - 1, ".") || isOp(start - 1, ":")) continue;
    const path = [toks[start]];
    let j = start + 1;
    while ((isOp(j, ".") || (isFn && isOp(j, ":"))) && toks[j + 1]?.type === "ident") {
      path.push(toks[j + 1]);
      j += 2;
    }
    if (!isFn && !isOp(j, "=")) continue;
    if (path.length === 1 && touchesCaret(path[0])) continue;
    const full = path.map((t) => t.text).join(".");
    if (!out.has(full)) out.set(full, new Set());
    if (path.length > 1) add(path.slice(0, -1).map((t) => t.text).join("."), path[path.length - 1]);
    if (!isFn && isOp(j + 1, "{")) fieldsOf(j + 1, full);
  }
  return out;
}

function insideCommentOrString(tokens: LuaToken[], offset: number): boolean {
  for (const tok of tokens) {
    if (tok.type !== "comment" && tok.type !== "string") continue;
    if (offset > tok.from && (offset < tok.to || !tok.closed)) return true;
  }
  return false;
}

/// The last non-comment token ending at or before `pos`.
function tokenBefore(tokens: LuaToken[], pos: number): LuaToken | undefined {
  for (let i = tokens.length - 1; i >= 0; i--) {
    const t = tokens[i];
    if (t.type !== "comment" && t.to <= pos) return t;
  }
  return undefined;
}

/// Null when nothing but the already typed word itself would be offered.
/// Asked for (Tab after a word, the shortcut or the menu) rather than typed:
/// no minimum prefix, exact matches and declaration names are offered too.
export interface CompletionOptions {
  explicit?: boolean;
}

function completionResult(
  items: LuaCompletionItem[],
  prefix: string,
  offset: number,
  explicit = false,
): LuaCompletionResult | null {
  if (items.length === 0 || (!explicit && items.length === 1 && items[0].label === prefix)) return null;
  return { from: offset - prefix.length, to: offset, items };
}

function stdlibMemberCompletions(mod: string, prefix: string, offset: number, explicit: boolean): LuaCompletionResult | null {
  const low = prefix.toLowerCase();
  const items: LuaCompletionItem[] = (LUA_STDLIB_MEMBERS[mod] ?? [])
    .filter((m) => m.label.toLowerCase().startsWith(low))
    .map((m) => ({ label: m.label, insert: m.label, kind: "builtin", detail: m.detail, docKey: `${mod}.${m.label}` }));
  return completionResult(items, prefix, offset, explicit);
}

/// The name touching UTF-16 `offset` (`floor` in `math.floor`, `round`, a
/// keyword) and where it ends; null outside names, strings and comments.
export function luaNameAt(code: string, offset: number): { label: string; to: number } | null {
  if (insideCommentOrString(tokenizeLua(code), offset)) return null;
  const start = offset - (code.slice(0, offset).match(/[A-Za-z_]\w*$/)?.[0].length ?? 0);
  const word = code.slice(start).match(/^[A-Za-z_]\w*/)?.[0];
  return word ? { label: word, to: start + word.length } : null;
}

/// Computes Lua autocompletion candidates at UTF-16 `offset` within `code`, or
/// `null` when inside comments/strings or when nothing useful matches.
export function luaCompletionsAt(
  code: string,
  offset: number,
  { explicit = false }: CompletionOptions = {},
): LuaCompletionResult | null {
  const tokens = tokenizeLua(code);
  if (insideCommentOrString(tokens, offset)) return null;

  const before = code.slice(0, offset);
  const memberMatch = before.match(/(?:^|[^A-Za-z0-9_.])(math|string|table|utf8|os)\.([A-Za-z_]\w*)?$/);
  if (memberMatch) return stdlibMemberCompletions(memberMatch[1], memberMatch[2] ?? "", offset, explicit);

  const fieldMatch = before.match(/(?:^|[^A-Za-z0-9_.:])([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)[.:]([A-Za-z_]\w*)?$/);
  if (fieldMatch) {
    const prefix = fieldMatch[2] ?? "";
    const low = prefix.toLowerCase();
    const fields = collectAssignments(tokens, offset).get(fieldMatch[1]);
    const items: LuaCompletionItem[] = [...(fields ?? [])]
      .filter((f) => f.toLowerCase().startsWith(low))
      .map((f) => ({ label: f, insert: f, kind: "local" }));
    return completionResult(items, prefix, offset, explicit);
  }

  const prefix = before.match(/([A-Za-z_]\w*)$/)?.[1] ?? (explicit ? "" : null);
  if (prefix === null) return null;
  const prefixStart = offset - prefix.length;
  // Don't offer globals right after an arbitrary member dot like `foo.ba`.
  if (before[prefixStart - 1] === ".") return null;
  if (!explicit) {
    if (prefix.length < 2) return null;
    // Already a complete keyword (e.g. `else`, `do`, `in`, `return`).
    if (KEYWORD_SET.has(prefix)) return null;
    // Don't pop up while naming a new variable, function, or loop counter.
    const prevTok = tokenBefore(tokens, prefixStart);
    if (prevTok?.type === "keyword" && ["local", "function", "for"].includes(prevTok.text)) return null;
  }

  const low = prefix.toLowerCase();
  const items: LuaCompletionItem[] = [];
  const seen = new Set<string>();
  const offer = (item: LuaCompletionItem) => {
    if (seen.has(item.label) || !item.label.toLowerCase().startsWith(low)) return;
    seen.add(item.label);
    items.push(item);
  };
  for (const name of extractLocalNames(tokens, offset)) offer({ label: name, insert: name, kind: "local" });
  for (const b of [...LUA_HELPERS, ...LUA_BUILTINS]) {
    offer({ label: b.label, insert: b.label, kind: "builtin", detail: b.detail });
  }
  for (const kw of LUA_KEYWORDS) offer({ label: kw, insert: kw, kind: "keyword" });
  return completionResult(items, prefix, offset, explicit);
}

function buildHighlightDecorations(state: EditorState): DecorationSet {
  const luaType = schema.nodes.lua_block;
  const decos: Decoration[] = [];
  state.doc.descendants((node, pos) => {
    if (node.type !== luaType) return;
    const base = pos + 1;
    for (const tok of tokenizeLua(node.textContent)) {
      if (tok.type === "ident" || tok.type === "op") continue;
      decos.push(Decoration.inline(base + tok.from, base + tok.to, { class: `lua-tok-${tok.type}` }));
    }
    return false;
  });
  return DecorationSet.create(state.doc, decos);
}

/// ProseMirror plugin applying inline syntax-token classes inside `lua_block`s.
export function luaHighlightPlugin(): Plugin {
  return new Plugin({
    state: {
      init(_cfg, state) {
        return buildHighlightDecorations(state);
      },
      apply(tr, old, _oldState, newState) {
        return tr.docChanged ? buildHighlightDecorations(newState) : old;
      },
    },
    props: {
      decorations(state) {
        return this.getState(state);
      },
    },
  });
}
