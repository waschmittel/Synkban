/// Icon codes (ADR-0041): typing `(/)`, `(x)`, … inserts a status icon — a
/// plain Unicode character that the Synkban Icons font draws (`app.css`, PDF,
/// mirror). The description editor uses them as an input rule
/// (`editor/iconCodes.ts`, which also has the Status icon picker); plain
/// inputs (card titles, the Filter Bar) use the handlers below.
/// Backspace right after a replacement brings the code back.

/// The icons in menu order (the Status icon picker's keys are 1–8).
export const STATUS_ICONS: readonly { code: string; icon: string; label: string }[] = [
  { code: "(/)", icon: "✅", label: "Done" },
  { code: "(x)", icon: "❌", label: "Failed" },
  { code: "(+)", icon: "➕", label: "Added" },
  { code: "(-)", icon: "⛔", label: "Blocked" },
  { code: "(i)", icon: "ℹ", label: "Info" },
  { code: "(?)", icon: "❓", label: "Question" },
  { code: "(!)", icon: "⚠", label: "Warning" },
  { code: "(*)", icon: "⭐", label: "Star" },
];

export const ICON_CODES: Readonly<Record<string, string>> = Object.fromEntries(
  STATUS_ICONS.map((s) => [s.code, s.icon]),
);

const ICONS = Object.values(ICON_CODES).join("");

/// A code right before the caret, only at the start of a word: after the
/// start, whitespace, an opening bracket or quote, another icon, or an inline
/// node (U+FFFC in ProseMirror's text) — so `f(x)` and `a(-)` stay text.
export const ICON_CODE_RE = new RegExp(
  `(?<=^|[\\s([{"'“‘„«‹\\uFFFC${ICONS}])\\((?:/|x|\\+|-|i|\\?|!|\\*)\\)$`,
  "u",
);

/// The icon for the code `textBefore` ends with, if any.
export function iconCodeAt(textBefore: string): { code: string; icon: string } | null {
  const m = ICON_CODE_RE.exec(textBefore);
  return m ? { code: m[0], icon: ICON_CODES[m[0]] } : null;
}

// ── Plain <input> elements ───────────────────────────────────────────────

/// The last replacement per input, so Backspace right after it can undo it.
const last = new WeakMap<HTMLInputElement, { code: string; icon: string; at: number; value: string }>();
let reverting = false;

/// Replaces `from..to` with `text` as if typed: `execCommand` keeps the
/// browser's own undo history (Mod+Z restores the code) and fires `input`.
/// It is deprecated, but nothing else records into that history.
function replace(el: HTMLInputElement, from: number, to: number, text: string) {
  el.setSelectionRange(from, to);
  if (document.execCommand("insertText", false, text)) return;
  el.setRangeText(text, from, to, "end");
  el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertReplacementText", data: text }));
}

/// Call first in an input's `input` handler: turns a code just typed into
/// its icon. The element's value is current when it returns.
export function handleIconCodeInput(e: InputEvent) {
  const el = e.currentTarget as HTMLInputElement;
  if (e.inputType === "historyUndo") {
    // Undoing a replacement selects the code it restores; typing on must
    // not overwrite it, so the caret goes after it.
    const { selectionStart: s, selectionEnd: t } = el;
    if (s !== null && t !== null && el.value.slice(s, t) in ICON_CODES) el.setSelectionRange(t, t);
    return;
  }
  if (reverting || e.inputType !== "insertText" || e.isComposing) return;
  const caret = el.selectionStart;
  if (caret === null || caret !== el.selectionEnd) return;
  const hit = iconCodeAt(el.value.slice(0, caret));
  if (!hit) return;
  const from = caret - hit.code.length;
  replace(el, from, caret, hit.icon);
  last.set(el, { ...hit, at: from + hit.icon.length, value: el.value });
}

/// Call in an input's `keydown` handler: Backspace right after a replacement
/// (nothing typed or moved since) puts the code back. Returns true if it did.
export function handleIconCodeBackspace(e: KeyboardEvent): boolean {
  const el = e.currentTarget as HTMLInputElement;
  const r = last.get(el);
  if (e.key !== "Backspace" || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return false;
  last.delete(el);
  if (!r || el.value !== r.value || el.selectionStart !== r.at || el.selectionEnd !== r.at) return false;
  e.preventDefault();
  reverting = true;
  try {
    replace(el, r.at - r.icon.length, r.at, r.code);
  } finally {
    reverting = false;
  }
  return true;
}
