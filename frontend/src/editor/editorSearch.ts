/// Find & replace plugin for the card description ProseMirror editor (ADR-0029).
///
/// Matches are computed per textblock so queries span inline marks (bold, links,
/// code) without ever bridging across block or table-cell boundaries. Replace
/// all applies edits in reverse document order inside a single transaction so
/// one Undo reverts the whole batch.

import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from "prosemirror-state";
import { Decoration, DecorationSet, type EditorView } from "prosemirror-view";
import type { Node as PmNode } from "prosemirror-model";

export interface SearchMatch {
  from: number;
  to: number;
}

export interface SearchState {
  open: boolean;
  replaceOpen: boolean;
  query: string;
  caseSensitive: boolean;
  regex: boolean;
  matches: SearchMatch[];
  activeIndex: number;
  regexError: string | null;
  decorations: DecorationSet;
}

export const MAX_SEARCH_MATCHES = 10_000;

/// Stands in for inline atoms (images, footnote refs) in searched text.
const OBJECT_REPLACEMENT = "\uFFFC";

export const EMPTY_SEARCH_STATE: SearchState = {
  open: false,
  replaceOpen: false,
  query: "",
  caseSensitive: false,
  regex: false,
  matches: [],
  activeIndex: -1,
  regexError: null,
  decorations: DecorationSet.empty,
};

type SearchAction =
  | { type: "open"; replaceOpen?: boolean; query?: string }
  | { type: "close" }
  | {
      type: "update";
      query?: string;
      caseSensitive?: boolean;
      regex?: boolean;
      replaceOpen?: boolean;
    }
  | { type: "step"; delta: 1 | -1 }
  | { type: "afterReplace" };

export const searchPluginKey = new PluginKey<SearchState>("editorSearch");

export function compileSearchRegex(
  query: string,
  caseSensitive: boolean,
  regex: boolean,
): { re: RegExp | null; error: string | null } {
  if (!query) return { re: null, error: null };
  const flags = caseSensitive ? "g" : "gi";
  try {
    if (regex) return { re: new RegExp(query, flags), error: null };
    const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return { re: new RegExp(escaped, flags), error: null };
  } catch (err) {
    const msg = err instanceof Error ? err.message.replace(/^Invalid regular expression:\s*/, "") : "Invalid regex";
    return { re: null, error: msg };
  }
}

/// Finds all non-empty matches of `re` inside every textblock of `doc`.
export function findMatches(doc: PmNode, re: RegExp): SearchMatch[] {
  const matches: SearchMatch[] = [];
  doc.descendants((node, pos) => {
    if (matches.length >= MAX_SEARCH_MATCHES) return false;
    if (!node.isTextblock) return true;

    let text = "";
    const positions: number[] = [];
    node.forEach((child, offset) => {
      const childPos = pos + 1 + offset;
      if (child.isText && child.text) {
        text += child.text;
        for (let i = 0; i < child.text.length; i++) positions.push(childPos + i);
      } else if (child.type.name === "hard_break") {
        text += "\n";
        positions.push(childPos);
      } else {
        // Inline atom (e.g. image): acts as a barrier so matches never bridge it.
        text += OBJECT_REPLACEMENT;
        positions.push(childPos);
      }
    });

    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      if (m[0].length === 0) {
        re.lastIndex++;
        continue;
      }
      const start = m.index;
      const end = start + m[0].length;
      matches.push({ from: positions[start], to: positions[end - 1] + 1 });
      if (matches.length >= MAX_SEARCH_MATCHES) break;
    }
    return false;
  });
  return matches;
}

/// Computes replacement text for a single match. Literal mode returns
/// `replacement` verbatim so `$1`/`$&` are not expanded; regex mode applies
/// standard JS capture-group expansion.
export function computeReplacement(
  matchedText: string,
  query: string,
  replacement: string,
  caseSensitive: boolean,
  regex: boolean,
): string {
  if (!regex) return replacement;
  const single = new RegExp(query, caseSensitive ? "" : "i");
  return matchedText.replace(single, replacement);
}

function buildDecorations(doc: PmNode, matches: SearchMatch[], activeIndex: number): DecorationSet {
  if (!matches.length) return DecorationSet.empty;
  const decos = matches.map((m, i) =>
    Decoration.inline(m.from, m.to, {
      class: i === activeIndex ? "pm-search-match pm-search-match--active" : "pm-search-match",
    }),
  );
  return DecorationSet.create(doc, decos);
}

function firstMatchAtOrAfter(matches: SearchMatch[], pos: number): number {
  if (!matches.length) return -1;
  const idx = matches.findIndex((m) => m.from >= pos);
  return idx === -1 ? 0 : idx;
}

type SearchOptions = Pick<SearchState, "replaceOpen" | "query" | "caseSensitive" | "regex">;

/// The options `action` asks for, the current ones where it says nothing.
function requestedOptions(prev: SearchState, action: SearchAction | undefined): SearchOptions {
  const patch: Partial<SearchOptions> =
    action?.type === "open"
      ? { replaceOpen: action.replaceOpen, query: action.query }
      : action?.type === "update"
        ? action
        : {};
  return {
    replaceOpen: patch.replaceOpen ?? prev.replaceOpen,
    query: patch.query ?? prev.query,
    caseSensitive: patch.caseSensitive ?? prev.caseSensitive,
    regex: patch.regex ?? prev.regex,
  };
}

const sameQuery = (a: SearchOptions, b: SearchOptions) =>
  a.query === b.query && a.caseSensitive === b.caseSensitive && a.regex === b.regex;

function closed(prev: SearchState): SearchState {
  return { ...prev, open: false, matches: [], activeIndex: -1, regexError: null, decorations: DecorationSet.empty };
}

function stepped(prev: SearchState, delta: 1 | -1, doc: PmNode): SearchState {
  const n = prev.matches.length;
  if (!n) return prev;
  const activeIndex = (prev.activeIndex + delta + n) % n;
  return { ...prev, activeIndex, decorations: buildDecorations(doc, prev.matches, activeIndex) };
}

function nextSearchState(tr: Transaction, prev: SearchState, doc: PmNode): SearchState {
  const action = tr.getMeta(searchPluginKey) as SearchAction | undefined;
  if (!action && !tr.docChanged) return prev;
  if (action?.type === "close") return closed(prev);
  if (action?.type !== "open" && !prev.open) return prev;

  // Stepping does not need to re-scan the document.
  if (action?.type === "step" && !tr.docChanged) return stepped(prev, action.delta, doc);

  const next = requestedOptions(prev, action);
  // Toggling only the replace row doesn't need to re-scan the document.
  if (action?.type === "update" && !tr.docChanged && sameQuery(next, prev)) {
    return next.replaceOpen === prev.replaceOpen ? prev : { ...prev, replaceOpen: next.replaceOpen };
  }

  const { re, error } = compileSearchRegex(next.query, next.caseSensitive, next.regex);
  const matches = re ? findMatches(doc, re) : [];
  // A new search (or replace) starts at the caret; an edit keeps the active
  // match where it was.
  const restart = action !== undefined && action.type !== "step";
  const activeIndex = !matches.length
    ? -1
    : restart
      ? firstMatchAtOrAfter(matches, tr.selection.from)
      : Math.min(Math.max(prev.activeIndex, 0), matches.length - 1);

  return {
    ...next,
    open: true,
    matches,
    activeIndex,
    regexError: error,
    decorations: buildDecorations(doc, matches, activeIndex),
  };
}

export function editorSearchPlugin(onStateChange?: (state: SearchState) => void): Plugin<SearchState> {
  return new Plugin<SearchState>({
    key: searchPluginKey,
    state: {
      init: () => EMPTY_SEARCH_STATE,
      apply: (tr, prev, _oldState, newState) => nextSearchState(tr, prev, newState.doc),
    },
    props: {
      decorations(state) {
        return searchPluginKey.getState(state)?.decorations ?? DecorationSet.empty;
      },
    },
    view(editorView) {
      onStateChange?.(searchPluginKey.getState(editorView.state) ?? EMPTY_SEARCH_STATE);
      return {
        update(view, prevState) {
          const next = searchPluginKey.getState(view.state) ?? EMPTY_SEARCH_STATE;
          const prev = searchPluginKey.getState(prevState) ?? EMPTY_SEARCH_STATE;
          if (next !== prev) onStateChange?.(next);
        },
      };
    },
  });
}

export function getSearchState(state: EditorState): SearchState {
  return searchPluginKey.getState(state) ?? EMPTY_SEARCH_STATE;
}

/// Extracts a clean single-line selection to pre-fill Find (empty if none or multi-line).
function selectedSingleLineText(state: EditorState): string | undefined {
  const { from, to, empty } = state.selection;
  if (empty || to - from > 200) return undefined;
  const text = state.doc.textBetween(from, to, "\n", OBJECT_REPLACEMENT);
  if (!text || text.includes("\n") || text.includes(OBJECT_REPLACEMENT)) return undefined;
  return text;
}

function scrollActiveMatchIntoView(view: EditorView) {
  const el = view.dom.querySelector(".pm-search-match--active");
  if (el && typeof el.scrollIntoView === "function") {
    el.scrollIntoView({ block: "nearest" });
  }
}

export function openSearch(view: EditorView, opts?: { replace?: boolean }) {
  const prev = getSearchState(view.state);
  const prefill = !prev.open || view.hasFocus() ? selectedSingleLineText(view.state) : undefined;
  view.dispatch(
    view.state.tr.setMeta(searchPluginKey, {
      type: "open",
      replaceOpen: opts?.replace,
      query: prefill,
    } satisfies SearchAction),
  );
  scrollActiveMatchIntoView(view);
}

export function closeSearch(view: EditorView, focusEditor = true) {
  const prev = getSearchState(view.state);
  if (!prev.open) return;
  const active = prev.matches[prev.activeIndex];
  let tr = view.state.tr.setMeta(searchPluginKey, { type: "close" } satisfies SearchAction);
  if (active && active.to <= tr.doc.content.size) {
    tr = tr.setSelection(TextSelection.create(tr.doc, active.from, active.to)).scrollIntoView();
  }
  view.dispatch(tr);
  if (focusEditor) view.focus();
}

export function updateSearch(
  view: EditorView,
  patch: { query?: string; caseSensitive?: boolean; regex?: boolean; replaceOpen?: boolean },
) {
  view.dispatch(
    view.state.tr.setMeta(searchPluginKey, { type: "update", ...patch } satisfies SearchAction),
  );
  if (patch.query !== undefined || patch.caseSensitive !== undefined || patch.regex !== undefined) {
    scrollActiveMatchIntoView(view);
  }
}

export function stepSearch(view: EditorView, delta: 1 | -1) {
  const prev = getSearchState(view.state);
  if (!prev.open || !prev.matches.length) return;
  view.dispatch(view.state.tr.setMeta(searchPluginKey, { type: "step", delta } satisfies SearchAction));
  scrollActiveMatchIntoView(view);
}

/// The text replacing `match`, with capture groups expanded in regex mode.
function replacementFor(doc: PmNode, s: SearchState, match: SearchMatch, replacement: string): string {
  const matchedText = doc.textBetween(match.from, match.to, "\n", OBJECT_REPLACEMENT);
  return computeReplacement(matchedText, s.query, replacement, s.caseSensitive, s.regex);
}

export function replaceActive(view: EditorView, replacement: string): boolean {
  const s = getSearchState(view.state);
  if (!s.open || s.regexError || s.activeIndex < 0) return false;
  const match = s.matches[s.activeIndex];
  if (!match) return false;

  const repText = replacementFor(view.state.doc, s, match, replacement);
  const tr = view.state.tr
    .insertText(repText, match.from, match.to)
    .setMeta(searchPluginKey, { type: "afterReplace" } satisfies SearchAction);
  tr.setSelection(TextSelection.create(tr.doc, match.from + repText.length));
  view.dispatch(tr.scrollIntoView());
  scrollActiveMatchIntoView(view);
  return true;
}

export function replaceAllMatches(view: EditorView, replacement: string): number {
  const s = getSearchState(view.state);
  if (!s.open || s.regexError || !s.matches.length) return 0;

  const tr = view.state.tr;
  for (const m of [...s.matches].reverse()) {
    tr.insertText(replacementFor(view.state.doc, s, m, replacement), m.from, m.to);
  }
  view.dispatch(tr.scrollIntoView());
  return s.matches.length;
}
