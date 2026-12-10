/// Icon codes in the description editor (ADR-0041): typing `(x)` inserts ❌
/// etc. via an input rule, keeping the surrounding marks. Not in code blocks,
/// Lua blocks (both `code` nodes) or inline code. Backspace right after it
/// restores the code (`undoInputRule` in `blockEscape.ts`). The Status icon
/// picker (Insert dropdown, editor menu `O`) inserts the same characters and
/// shows each code, so the codes can be learnt there.

import { InputRule, inputRules } from "prosemirror-inputrules";
import type { Schema } from "prosemirror-model";
import type { Command, EditorState, Plugin } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { el } from "./editorDom";
import { menuNav } from "./menuNav";
import { isMenuCommandKey, menuElement, menuFoot, menuItem, popupSlot, type PopupPoint } from "./popupMenu";
import { schema } from "./schema";
import { ICON_CODE_RE, ICON_CODES, STATUS_ICONS } from "../shared/iconCodes";

export function iconCodeInputRules(schema: Schema): Plugin {
  const code = schema.marks.code;
  const rule = new InputRule(ICON_CODE_RE, (state, match, start, end) => {
    const typedMarks = state.storedMarks ?? state.selection.$from.marks();
    if (state.doc.rangeHasMark(start, end, code) || code.isInSet(typedMarks)) return null;
    return state.tr.insertText(ICON_CODES[match[0]], start, end);
  });
  return inputRules({ rules: [rule] });
}

/// Text can go at the selection and it isn't code (where codes stay text too).
export function canInsertStatusIcon(state: EditorState): boolean {
  const { $from } = state.selection;
  if (!$from.parent.inlineContent || $from.parent.type.spec.code) return false;
  return !schema.marks.code.isInSet(state.storedMarks ?? $from.marks());
}

/// Inserts `icon` over the selection, keeping the marks there.
export const insertStatusIcon =
  (icon: string): Command =>
  (state, dispatch) => {
    if (!canInsertStatusIcon(state)) return false;
    dispatch?.(state.tr.insertText(icon).scrollIntoView());
    return true;
  };

const pickerSlot = popupSlot();

/// Opens the Status icon picker at the caret (or `at`), or closes it if open.
export function openStatusIconPicker(view: EditorView, opts: { at?: PopupPoint } = {}): void {
  if (pickerSlot.closeOpen()) return;
  if (!canInsertStatusIcon(view.state)) return;

  const menu = menuElement("table-menu status-icon-menu", "Status icon");
  const nav = menuNav(menu);
  const run = (icon: string) => {
    if (insertStatusIcon(icon)(view.state, view.dispatch)) popup.dispose();
  };

  STATUS_ICONS.forEach((s, i) => {
    const glyph = el("span", "table-menu-icon status-icon-menu-glyph", s.icon);
    glyph.setAttribute("aria-hidden", "true");
    const btn = menuItem({ label: s.label, hint: String(i + 1), icon: glyph, onClick: () => run(s.icon) });
    // The code to type instead, before the key hint.
    btn.lastElementChild!.before(el("code", "status-icon-menu-code", s.code));
    btn.dataset.statusIcon = s.icon;
    menu.appendChild(btn);
  });
  menu.appendChild(menuFoot("1–8 insert · or type the code · Esc to close"));

  const popup = pickerSlot.open(view, {
    el: menu,
    at: opts.at,
    ignoreOutside: (t) => !!t?.closest(".insert-status-icon-btn"),
    onKey(e) {
      if (!isMenuCommandKey(e, nav, popup.dispose)) return;
      if (/^[1-8]$/.test(e.key)) run(STATUS_ICONS[Number(e.key) - 1].icon);
    },
  });
  nav.edge(false);
}
