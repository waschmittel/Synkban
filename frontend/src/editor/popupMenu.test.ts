// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { EditorState } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import { schema } from "./schema";
import { button, el, keepEditorFocus } from "./editorDom";
import type { AnchorRect } from "../shared/floatingPopup";
import { menuNav } from "./menuNav";
import {
  caretAnchor,
  isMenuCommandKey,
  menuElement,
  menuFoot,
  menuIcon,
  menuItem,
  menuSeparator,
  popupSlot,
} from "./popupMenu";

afterEach(() => {
  document.body.textContent = "";
});

describe("editorDom", () => {
  it("builds elements and non-submitting buttons", () => {
    expect(el("span", "a b", "x").outerHTML).toBe('<span class="a b">x</span>');
    expect(el("div").outerHTML).toBe("<div></div>");
    expect(button("btn", "Go").outerHTML).toBe('<button type="button" class="btn">Go</button>');
    expect(button("").hasAttribute("class")).toBe(false);
  });

  it("keeps mousedown from moving focus", () => {
    const b = button("x");
    keepEditorFocus(b);
    const e = new MouseEvent("mousedown", { cancelable: true });
    b.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
  });
});

describe("menu markup", () => {
  it("renders an item with icon, label and key hint", () => {
    const onClick = vi.fn();
    const item = menuItem({ label: "Delete", hint: "D", icon: menuIcon("<b></b>"), danger: true, onClick });
    expect(item.className).toBe("table-menu-item table-menu-item--danger");
    expect(item.getAttribute("role")).toBe("menuitem");
    expect(item.hasAttribute("aria-checked")).toBe(false);
    expect(item.title).toBe("Delete (D)");
    expect(item.disabled).toBe(false);
    expect([...item.children].map((c) => c.outerHTML)).toEqual([
      '<span class="table-menu-icon" aria-hidden="true"><b></b></span>',
      '<span class="table-menu-label">Delete</span>',
      "<kbd>D</kbd>",
    ]);
    item.click();
    expect(onClick).toHaveBeenCalledOnce();
  });

  it("marks checkable items and disabled ones", () => {
    const on = menuItem({ label: "A", hint: "1", icon: menuIcon(""), checked: true, className: "x", onClick() {} });
    expect(on.className).toBe("table-menu-item x table-menu-item--active");
    expect(on.getAttribute("role")).toBe("menuitemcheckbox");
    expect(on.getAttribute("aria-checked")).toBe("true");
    const off = menuItem({ label: "B", hint: "2", icon: menuIcon(""), checked: false, disabled: true, onClick() {} });
    expect(off.getAttribute("aria-checked")).toBe("false");
    expect(off.classList.contains("table-menu-item--active")).toBe(false);
    expect(off.disabled).toBe(true);
  });

  it("renders menu, separator and footer", () => {
    expect(menuElement("table-menu", "Editor").outerHTML).toBe(
      '<div class="table-menu" role="menu" aria-label="Editor"></div>',
    );
    expect(menuSeparator().outerHTML).toBe('<div class="table-menu-sep" role="separator"></div>');
    expect(menuFoot("Esc").outerHTML).toBe('<div class="table-menu-foot">Esc</div>');
  });
});

function editor() {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const view = new EditorView(host, { state: EditorState.create({ schema }) });
  return view;
}

describe("caretAnchor", () => {
  it("prefers the given point over the caret", () => {
    const anchor = caretAnchor(editor(), { x: 3, y: 4 }) as () => AnchorRect;
    expect(anchor()).toEqual({ left: 3, top: 4, bottom: 4 });
  });
});

describe("popupSlot", () => {
  it("toggles: closeOpen closes the open popup and refocuses the editor", () => {
    const view = editor();
    const focus = vi.spyOn(view, "focus");
    const slot = popupSlot();
    expect(slot.closeOpen()).toBe(false);
    const menu = menuElement("table-menu", "Test");
    slot.open(view, { el: menu, at: { x: 0, y: 0 } });
    expect(menu.isConnected).toBe(true);
    expect(menu.parentElement).toBe(view.dom.parentElement);
    expect(slot.closeOpen()).toBe(true);
    expect(menu.isConnected).toBe(false);
    expect(focus).toHaveBeenCalled();
    expect(slot.closeOpen()).toBe(false);
  });

  it("closes itself on a key once the editor is gone", () => {
    const view = editor();
    const onKey = vi.fn();
    const menu = menuElement("table-menu", "Test");
    const slot = popupSlot();
    slot.open(view, { el: menu, at: { x: 0, y: 0 }, onKey });
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
    expect(onKey).toHaveBeenCalledOnce();
    view.dom.parentElement!.remove();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
    expect(onKey).toHaveBeenCalledOnce();
    expect(slot.closeOpen()).toBe(false);
  });
});

describe("isMenuCommandKey", () => {
  const setup = () => {
    const menu = menuElement("table-menu", "Test");
    const first = menuItem({ label: "A", hint: "A", icon: menuIcon(""), onClick: vi.fn() });
    menu.append(first, menuItem({ label: "B", hint: "B", icon: menuIcon(""), onClick() {} }));
    document.body.appendChild(menu);
    Element.prototype.scrollIntoView ??= () => {};
    return { nav: menuNav(menu), first, close: vi.fn() };
  };
  const key = (k: string, init: KeyboardEventInit = {}) => new KeyboardEvent("keydown", { key: k, cancelable: true, ...init });

  it("lets chords and bare modifiers through untouched", () => {
    const { nav, close } = setup();
    for (const e of [key("s", { metaKey: true }), key("s", { ctrlKey: true }), key("Shift", { shiftKey: true })]) {
      expect(isMenuCommandKey(e, nav, close)).toBe(false);
      expect(e.defaultPrevented).toBe(false);
    }
  });

  it("swallows letters and hands them to the caller", () => {
    const { nav, close } = setup();
    const e = key("x");
    expect(isMenuCommandKey(e, nav, close)).toBe(true);
    expect(e.defaultPrevented).toBe(true);
    expect(close).not.toHaveBeenCalled();
  });

  it("closes on Escape and on Enter without a highlight; Enter runs the highlighted item", () => {
    const { nav, first, close } = setup();
    expect(isMenuCommandKey(key("Escape"), nav, close)).toBe(false);
    expect(close).toHaveBeenCalledTimes(1);
    expect(isMenuCommandKey(key("Enter"), nav, close)).toBe(false);
    expect(close).toHaveBeenCalledTimes(2);
    const onClick = vi.fn();
    first.addEventListener("click", onClick);
    expect(isMenuCommandKey(key("ArrowDown"), nav, close)).toBe(false);
    expect(first.classList.contains("table-menu-item--hi")).toBe(true);
    expect(isMenuCommandKey(key("Enter"), nav, close)).toBe(false);
    expect(onClick).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledTimes(2);
  });
});
