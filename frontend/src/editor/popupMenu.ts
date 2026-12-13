/// The single-key popup menus beside the caret (editor menu, alert and
/// highlight pickers): shared `.table-menu` markup, one-open-at-a-time
/// toggling, and keyboard ownership while open.

import type { EditorView } from "prosemirror-view";
import { openFloatingPopup, type AnchorTarget, type FloatingPopupHandle } from "../shared/floatingPopup";
import { navKey, type menuNav } from "./menuNav";
import { tip } from "../shared/platform";
import { button, el, keepEditorFocus } from "./editorDom";

type MenuNav = ReturnType<typeof menuNav>;

/// A viewport point (the pointer of a right-click or a trigger button).
export interface PopupPoint {
  x: number;
  y: number;
}

export function menuElement(className: string, ariaLabel: string): HTMLDivElement {
  const menu = el("div", className);
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", ariaLabel);
  return menu;
}

export interface MenuItemSpec {
  label: string;
  /// The item's key, shown in its `<kbd>` and tooltip.
  hint: string;
  /// The shortcut that does the same without the menu (e.g. "⌘Enter"),
  /// shown before the key.
  chord?: string;
  icon: HTMLElement;
  /// Check state (`menuitemcheckbox`); omitted for a plain `menuitem`.
  checked?: boolean;
  danger?: boolean;
  disabled?: boolean;
  /// Extra classes after `table-menu-item`.
  className?: string;
  onClick: () => void;
}

export function menuItem(spec: MenuItemSpec): HTMLButtonElement {
  const classes = ["table-menu-item", spec.className, spec.danger && "table-menu-item--danger"];
  const btn = button(classes.filter(Boolean).join(" "));
  if (spec.checked === undefined) {
    btn.setAttribute("role", "menuitem");
  } else {
    btn.setAttribute("role", "menuitemcheckbox");
    btn.setAttribute("aria-checked", String(spec.checked));
    btn.classList.toggle("table-menu-item--active", spec.checked);
  }
  btn.title = tip(spec.label, spec.chord ? `${spec.hint} · ${spec.chord}` : spec.hint);
  btn.disabled = !!spec.disabled;
  // Also on touch, where losing focus would dismiss the on-screen keyboard.
  keepEditorFocus(btn);
  btn.addEventListener("click", spec.onClick);
  // The shortcut before the key, so menu keys stay in one column.
  btn.append(spec.icon, el("span", "table-menu-label", spec.label));
  if (spec.chord) btn.append(el("kbd", "table-menu-chord", spec.chord));
  btn.append(el("kbd", undefined, spec.hint));
  return btn;
}

/// The decorative icon slot of a menu item. `markup` is static SVG.
export function menuIcon(markup: string, className = "table-menu-icon"): HTMLSpanElement {
  const icon = el("span", className);
  icon.setAttribute("aria-hidden", "true");
  icon.innerHTML = markup;
  return icon;
}

export function menuSeparator(): HTMLDivElement {
  const sep = el("div", "table-menu-sep");
  sep.setAttribute("role", "separator");
  return sep;
}

export function menuFoot(text: string): HTMLDivElement {
  return el("div", "table-menu-foot", text);
}

/// Anchors at `at` when given, else at the caret.
export function caretAnchor(view: EditorView, at?: PopupPoint): AnchorTarget {
  return () =>
    at ? { left: at.x, top: at.y, bottom: at.y } : view.coordsAtPos(view.state.selection.head);
}

export interface SlotPopupOptions {
  el: HTMLElement;
  at?: PopupPoint;
  ignoreOutside?: (target: Element | null) => boolean;
  onKey?: (e: KeyboardEvent) => void;
}

/// At most one popup per slot, so its trigger toggles it: `closeOpen` closes
/// the open one. `open` shows a popup beside the caret that closes itself once
/// the editor is gone and hands focus back to the editor when it closes.
export function popupSlot() {
  let close: (() => void) | null = null;
  return {
    /// Closes the open popup; true when there was one.
    closeOpen(): boolean {
      if (!close) return false;
      close();
      return true;
    },
    open(view: EditorView, opts: SlotPopupOptions): FloatingPopupHandle {
      let popup: FloatingPopupHandle | null = null;
      const dispose = () => popup?.dispose();
      close = dispose;
      const onKey = opts.onKey;
      popup = openFloatingPopup({
        el: opts.el,
        container: view.dom.parentElement ?? document.body,
        anchor: caretAnchor(view, opts.at),
        ignoreOutside: opts.ignoreOutside,
        onKey: onKey && ((e) => (view.dom.isConnected ? onKey(e) : dispose())),
        onClose() {
          popup = null;
          if (close === dispose) close = null;
          view.focus();
        },
      });
      return { reposition: () => popup?.reposition(), dispose };
    },
  };
}

const BARE_MODIFIERS = ["Shift", "Control", "Alt", "Meta", "CapsLock"];

/// Keyboard ownership of an open single-key menu. Chords (save, …) and bare
/// modifier presses (the Shift of Shift+arrow) pass through; every other key
/// is swallowed so typed letters can't reach the document. Esc closes, Enter
/// runs the highlighted item (else closes), ↑ ↓ Home End move the highlight.
/// True when the key is left for the caller to match against its items.
export function isMenuCommandKey(e: KeyboardEvent, nav: MenuNav, close: () => void): boolean {
  if (e.ctrlKey || e.metaKey || e.altKey || BARE_MODIFIERS.includes(e.key)) return false;
  e.preventDefault();
  e.stopPropagation();
  switch (e.key) {
    case "Escape":
      close();
      return false;
    case "Enter":
      if (!nav.activate()) close();
      return false;
    default:
      return !navKey(nav, e);
  }
}
