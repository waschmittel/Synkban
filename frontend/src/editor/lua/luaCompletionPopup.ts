/// Caret-anchored autocomplete popup for `lua_block`s (ADR-0028); the
/// candidates come from `luaCompletionsAt` in `luaSyntax.ts`, the docs pane
/// under them from `luaDocs.ts`.

import { Plugin, TextSelection, type EditorState } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { button, el, keepEditorFocus } from "../editorDom";
import { hidePopoverSafe, positionFloating, showPopoverSafe } from "../../shared/floatingPopup";
import { luaCompletionsAt, luaNameAt, type LuaCompletionItem } from "./luaSyntax";
import { luaDocFor, type LuaDoc } from "./luaDocs";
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

/// `text` with `` `code` `` spans as `<code>` (text nodes, never HTML).
function inlineCode(text: string): Node[] {
  return text
    .split("`")
    .flatMap((part, i) => (part ? [i % 2 ? el("code", undefined, part) : document.createTextNode(part)] : []));
}

/// The docs pane's content: signature, description, example.
export function renderLuaDoc(doc: LuaDoc): HTMLElement[] {
  const parts: HTMLElement[] = doc.detail ? [el("code", "lua-ac-doc-sig", doc.detail)] : [];
  const text = el("p", "lua-ac-doc-text");
  text.append(...inlineCode(doc.text));
  parts.push(text);
  if (doc.example) {
    const ex = el("p", "lua-ac-doc-example");
    ex.append(el("span", "lua-ac-doc-label", "Example"), el("code", undefined, doc.example));
    parts.push(ex);
  }
  return parts;
}

let docIds = 0;

interface Controller {
  /// Shows `items` for the text `from`–`to`; `explicit` keeps the popup in
  /// asked-for mode while typing continues.
  show(items: LuaCompletionItem[], from: number, to: number, explicit: boolean): void;
}

const controllers = new WeakMap<EditorView, Controller>();

/// The documented name at the caret (`math.floor`, `round`, `while`, …) with
/// its completion item and range in the document, or null.
export function luaDocTarget(state: EditorState): { item: LuaCompletionItem; from: number; to: number } | null {
  const caret = luaCaret(state);
  if (!caret) return null;
  const code = caret.$from.parent.textContent;
  const name = luaNameAt(code, caret.$from.parentOffset);
  if (!name) return null;
  const item = luaCompletionsAt(code, name.to, { explicit: true })?.items.find((i) => i.label === name.label);
  if (!item || !luaDocFor(item)) return null;
  const start = caret.$from.start();
  return { item, from: start + name.to - name.label.length, to: start + name.to };
}

/// Opens the completion list at the caret, whatever was typed before it
/// (Tab after a word, Accel+Shift+Space, the editor menu). False outside a
/// Lua block or when there is nothing to offer.
export function openLuaCompletions(view: EditorView): boolean {
  const caret = luaCaret(view.state);
  const ctrl = controllers.get(view);
  if (!caret || !ctrl) return false;
  const start = caret.$from.start();
  const result = luaCompletionsAt(caret.$from.parent.textContent, caret.$from.parentOffset, { explicit: true });
  if (!result) return false;
  ctrl.show(result.items, start + result.from, start + result.to, true);
  return true;
}

/// Shows the docs of the name at the caret (the popup with just that item).
export function showLuaDocs(view: EditorView): boolean {
  const target = luaDocTarget(view.state);
  const ctrl = controllers.get(view);
  if (!target || !ctrl) return false;
  ctrl.show([target.item], target.from, target.to, true);
  return true;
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
      const list = el("div", "lua-autocomplete-list");
      list.setAttribute("role", "listbox");
      list.setAttribute("aria-label", "Lua completions");
      const docPane = el("div", "lua-ac-doc");
      docPane.id = `lua-ac-doc-${++docIds}`;
      keepEditorFocus(docPane);
      popup.append(list, docPane);

      let items: LuaCompletionItem[] = [];
      let absFrom = 0;
      let absTo = 0;
      let idx = 0;
      let visible = false;
      /// Opened on request: typing on keeps the relaxed rules (no minimum).
      let explicit = false;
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
        explicit = false;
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

      const place = () =>
        positionFloating(popup, () => editorView.coordsAtPos(editorView.state.selection.head), { gap: 4 });

      /// Marks the active option and shows its docs (hidden when it has none).
      const highlight = () => {
        const doc = items[idx] ? luaDocFor(items[idx]) : null;
        docPane.replaceChildren(...(doc ? renderLuaDoc(doc) : []));
        docPane.hidden = !doc;
        const els = list.querySelectorAll<HTMLButtonElement>(".lua-autocomplete-item");
        els.forEach((item, i) => {
          const active = i === idx;
          item.classList.toggle("lua-autocomplete-item--hi", active);
          item.setAttribute("aria-selected", String(active));
          if (active && doc) item.setAttribute("aria-describedby", docPane.id);
          else item.removeAttribute("aria-describedby");
        });
        els[idx]?.scrollIntoView({ block: "nearest" });
      };

      const move = (delta: 1 | -1) => {
        idx = (idx + delta + items.length) % items.length;
        navigated = true;
        highlight();
        // The docs' height changed: keep the popup next to the caret.
        place();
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

      controllers.set(editorView, {
        show(nextItems, from, to, asked) {
          absFrom = from;
          absTo = to;
          dismissedKey = null;
          show(nextItems);
          explicit = asked;
        },
      });

      const show = (nextItems: LuaCompletionItem[]) => {
        items = nextItems;
        idx = 0;
        navigated = false;
        list.replaceChildren(...items.map((item) => renderItem(item, () => accept(item))));
        if (!visible) {
          (editorView.dom.parentElement ?? document.body).appendChild(popup);
          showPopoverSafe(popup);
          visible = true;
        }
        highlight();
        place();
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
            if (!view.state.selection.eq(prevState.selection)) hide();
            return;
          }

          const blockStart = caret.$from.start();
          const result = luaCompletionsAt(caret.$from.parent.textContent, caret.from - blockStart, { explicit });
          if (!result) {
            dismissedKey = null;
            hide();
            return;
          }

          absFrom = blockStart + result.from;
          absTo = blockStart + result.to;
          if (dismissedKey === currentKey()) return;
          dismissedKey = null;
          const keep = explicit;
          show(result.items);
          explicit = keep;
        },
        destroy() {
          hide();
          onKey = null;
          controllers.delete(editorView);
          releaseOverlay();
          document.removeEventListener("pointerdown", onPointerDown, true);
          editorView.dom.removeEventListener("focusout", onFocusOut);
        },
      };
    },
  });
}
