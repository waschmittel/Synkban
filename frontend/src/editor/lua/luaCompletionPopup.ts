/// Caret-anchored autocomplete popup for `lua_block`s (ADR-0028); the
/// candidates come from `luaCompletionsAt` in `luaSyntax.ts`.

import { Plugin, TextSelection, type EditorState } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { button, el, keepEditorFocus } from "../editorDom";
import { hidePopoverSafe, positionFloating, showPopoverSafe } from "../../shared/floatingPopup";
import { luaCompletionsAt, type LuaCompletionItem } from "./luaSyntax";
import { onOverlayOpen } from "../../shared/overlayLayers";
import { schema } from "../schema";

const KIND_BADGE: Record<LuaCompletionItem["kind"], string> = { keyword: "kw", builtin: "fn", local: "var" };

function renderItem(item: LuaCompletionItem, accept: () => void): HTMLButtonElement {
  const btn = button("lua-autocomplete-item");
  btn.setAttribute("role", "option");
  keepEditorFocus(btn);
  btn.addEventListener("click", accept);
  btn.append(
    el("span", `lua-ac-kind lua-ac-kind--${item.kind}`, KIND_BADGE[item.kind]),
    el("span", "lua-ac-label", item.label),
  );
  if (item.detail) btn.append(el("span", "lua-ac-detail", item.detail));
  return btn;
}

/// The empty caret inside a `lua_block`, or null.
function luaCaret(state: EditorState): TextSelection | null {
  const sel = state.selection;
  return sel instanceof TextSelection && sel.empty && sel.$from.parent.type === schema.nodes.lua_block ? sel : null;
}

/// ProseMirror plugin rendering a caret-anchored Lua autocomplete popup with
/// non-intrusive keyboard navigation (Tab accepts, Arrow+Enter accepts while a
/// passive popup lets Enter insert a newline, Esc dismisses the popup without
/// closing the card modal).
export function luaCompletionPlugin(): Plugin {
  let onKey: ((e: KeyboardEvent) => boolean) | null = null;

  return new Plugin({
    props: {
      handleKeyDown(_view, e) {
        return onKey ? onKey(e) : false;
      },
    },
    view(editorView: EditorView) {
      const popup = el("div", "lua-autocomplete");
      popup.setAttribute("popover", "manual");
      popup.setAttribute("role", "listbox");
      popup.setAttribute("aria-label", "Lua completions");

      let items: LuaCompletionItem[] = [];
      let absFrom = 0;
      let absTo = 0;
      let idx = 0;
      let visible = false;
      /// Set once ↑/↓ was used: only then does Enter accept instead of
      /// inserting a newline.
      let navigated = false;
      /// The completion (start and typed text) Esc dismissed, so it stays
      /// closed until the word changes.
      let dismissedKey: string | null = null;
      const currentKey = () => `${absFrom}:${editorView.state.doc.textBetween(absFrom, absTo)}`;

      const hide = () => {
        if (!visible) return;
        visible = false;
        navigated = false;
        hidePopoverSafe(popup);
        popup.remove();
        items = [];
      };

      const accept = (item: LuaCompletionItem | undefined) => {
        if (!item) return;
        const tr = editorView.state.tr.insertText(item.insert, absFrom, absTo);
        hide();
        editorView.dispatch(tr.scrollIntoView());
        editorView.focus();
      };

      const highlight = () => {
        const els = popup.querySelectorAll<HTMLButtonElement>(".lua-autocomplete-item");
        els.forEach((item, i) => {
          const active = i === idx;
          item.classList.toggle("lua-autocomplete-item--hi", active);
          item.setAttribute("aria-selected", String(active));
        });
        els[idx]?.scrollIntoView({ block: "nearest" });
      };

      const move = (delta: 1 | -1) => {
        idx = (idx + delta + items.length) % items.length;
        navigated = true;
        highlight();
      };

      onKey = (e: KeyboardEvent) => {
        if (!visible || !editorView.dom.isConnected || !editorView.hasFocus()) {
          hide();
          return false;
        }
        if (e.ctrlKey || e.metaKey || e.altKey) {
          if (e.key.toLowerCase() === "k" || e.key === "Enter") hide();
          return false;
        }
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          move(e.key === "ArrowDown" ? 1 : -1);
          return true;
        }
        if (!e.shiftKey && e.key === "Tab") {
          e.preventDefault();
          accept(items[idx]);
          return true;
        }
        if (!e.shiftKey && e.key === "Enter") {
          if (navigated) {
            e.preventDefault();
            accept(items[idx]);
            return true;
          }
          hide();
          return false;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          dismissedKey = currentKey();
          hide();
          return true;
        }
        return false;
      };

      const onPointerDown = (e: PointerEvent) => {
        if ((e.target as Element | null)?.closest(".lua-autocomplete")) return;
        hide();
      };
      const onFocusOut = () => hide();
      const releaseOverlay = onOverlayOpen(() => hide());
      document.addEventListener("pointerdown", onPointerDown, true);
      editorView.dom.addEventListener("focusout", onFocusOut);

      const show = (nextItems: LuaCompletionItem[]) => {
        items = nextItems;
        idx = 0;
        navigated = false;
        popup.replaceChildren(...items.map((item) => renderItem(item, () => accept(item))));
        if (!visible) {
          (editorView.dom.parentElement ?? document.body).appendChild(popup);
          showPopoverSafe(popup);
          visible = true;
        }
        highlight();
        positionFloating(popup, () => editorView.coordsAtPos(editorView.state.selection.head), { gap: 4 });
      };

      return {
        update(view, prevState) {
          const caret = view.hasFocus() ? luaCaret(view.state) : null;
          if (!caret) {
            dismissedKey = null;
            hide();
            return;
          }
          // Only typing opens or updates it; moving the caret closes it.
          if (view.state.doc.eq(prevState.doc)) {
            hide();
            return;
          }

          const blockStart = caret.$from.start();
          const result = luaCompletionsAt(caret.$from.parent.textContent, caret.from - blockStart);
          if (!result) {
            dismissedKey = null;
            hide();
            return;
          }

          absFrom = blockStart + result.from;
          absTo = blockStart + result.to;
          if (dismissedKey === currentKey()) return;
          dismissedKey = null;
          show(result.items);
        },
        destroy() {
          hide();
          onKey = null;
          releaseOverlay();
          document.removeEventListener("pointerdown", onPointerDown, true);
          editorView.dom.removeEventListener("focusout", onFocusOut);
        },
      };
    },
  });
}
