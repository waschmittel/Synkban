/// The description editor's menu bar: text-style and Insert dropdowns, inline
/// marks with a highlight split button, indent/outdent, undo/redo and find
/// (ADR-0016).

import { wrapIn } from "prosemirror-commands";
import { buildMenuItems } from "prosemirror-example-setup";
import { MenuItem, icons, redoItem, undoItem, type MenuElement } from "prosemirror-menu";
import type { Command, EditorState } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { canInsertAlert, openAlertPicker } from "./alerts";
import { indentSelection, outdentSelection } from "./blockEscape";
import { button, el, keepEditorFocus } from "./editorDom";
import { getSearchState, openSearch } from "./editorSearch";
import { openFloatingPopup, type FloatingPopupHandle } from "../shared/floatingPopup";
import { insertFootnote } from "./footnotes";
import {
  canHighlight,
  getLastHighlightColor,
  hasAnyHighlight,
  highlightLabel,
  openHighlightSwatchPopover,
  toggleDefaultHighlight,
} from "./highlights";
import { canInsertImage, openImagePicker, type EditorHooks } from "./imagePicker";
import { canInsertStatusIcon, openStatusIconPicker } from "./iconCodes";
import { linkTarget, openLinkEditor } from "./links";
import { toBulletList, toOrderedList } from "./lists";
import { menuNav, navKey } from "./menuNav";
import { accel, isMac, tip } from "../shared/platform";
import { markActive } from "./pmHelpers";
import { schema, TEXT_STYLES } from "./schema";
import { insertMatrix, insertTable } from "./tables";
import { ICONS, MATRIX_ICON, TABLE_ICON, svg } from "./tableIcons";

interface ToolbarDropdownItem {
  label: string;
  title?: string;
  className?: string;
  icon?: string;
  enable?: (state: EditorState) => boolean;
  active?: (state: EditorState) => boolean;
  run: Command;
}

interface ToolbarDropdownOptions {
  className: string;
  ariaLabel: string;
  title: string;
  items: readonly ToolbarDropdownItem[];
  renderTrigger: (btn: HTMLButtonElement) => void;
  updateTrigger?: (btn: HTMLButtonElement, state: EditorState) => void;
}

/// Toolbar icon wrapper (prosemirror-menu clones the node it is given).
function iconDom(markup: string): HTMLElement {
  const span = el("span");
  span.innerHTML = svg(markup, 16); // static markup from tableIcons.ts
  return span;
}

function renderIconLabel(btn: HTMLButtonElement, label: string, icon?: string) {
  if (icon) {
    btn.classList.add("insert-menu-item");
    btn.innerHTML =
      `<span class="insert-menu-icon">${svg(icon, 15)}</span>` +
      `<span class="insert-menu-label">${label}</span>`;
  } else {
    btn.textContent = label;
  }
}

/// Swallows `e` for the open dropdown.
function consume(e: KeyboardEvent) {
  e.preventDefault();
  e.stopPropagation();
}

function renderDropdownItem(item: ToolbarDropdownItem, state: EditorState, run: () => void): HTMLDivElement {
  const row = el("div", "ProseMirror-menu-dropdown-item");
  const b = button(item.className ?? "");
  renderIconLabel(b, item.label, item.icon);
  b.title = item.title ?? item.label;
  const enabled = item.enable ? item.enable(state) : true;
  const active = item.active ? item.active(state) : false;
  if (item.active) {
    b.setAttribute("role", "menuitemcheckbox");
    b.setAttribute("aria-checked", String(active));
  } else {
    b.setAttribute("role", "menuitem");
  }
  if (!enabled) b.setAttribute("aria-disabled", "true");
  b.classList.toggle("ProseMirror-menu-disabled", !enabled);
  b.classList.toggle("ProseMirror-menu-active", active);
  keepEditorFocus(b);
  b.addEventListener("click", () => {
    if (enabled) run();
  });
  row.appendChild(b);
  return row;
}

/// Top-layer (`popover="manual"`) toolbar dropdown: stays inside `.editor-wrapper`
/// so it remains interactive inside `<dialog>.showModal()`, never clips against
/// `.editor-wrapper` or `.modal-body`, and supports `menuNav` + `dialogKeys`.
function createToolbarDropdown(opts: ToolbarDropdownOptions) {
  return {
    render(view: EditorView) {
      const wrap = el("div", "ProseMirror-menu-dropdown-wrap");

      const btn = button(`ProseMirror-menu-dropdown ${opts.className}`);
      btn.title = opts.title;
      btn.setAttribute("aria-haspopup", "menu");
      btn.setAttribute("aria-expanded", "false");
      opts.renderTrigger(btn);
      wrap.appendChild(btn);

      let popup: FloatingPopupHandle | null = null;
      const closeAndFocus = () => {
        popup?.dispose();
        view.focus();
      };

      const open = () => {
        if (btn.disabled) return;
        const menu = el("div", `ProseMirror-menu-dropdown-menu ${opts.className}`);
        menu.setAttribute("role", "menu");
        menu.setAttribute("aria-label", opts.ariaLabel);
        // Also covers presses on disabled items (disabled buttons don't fire
        // mousedown on themselves).
        keepEditorFocus(menu);

        for (const item of opts.items) {
          menu.appendChild(
            renderDropdownItem(item, view.state, () => {
              popup?.dispose();
              item.run(view.state, view.dispatch, view);
              view.focus();
            }),
          );
        }

        const nav = menuNav(
          menu,
          '.ProseMirror-menu-dropdown-item button:not(:disabled):not([aria-disabled="true"])',
        );
        btn.setAttribute("aria-expanded", "true");
        popup = openFloatingPopup({
          el: menu,
          container: wrap,
          anchor: btn,
          gap: 4,
          ignoreOutside: (t) => !!t && btn.contains(t),
          onKey(e) {
            if (!view.dom.isConnected) {
              popup?.dispose();
              return;
            }
            if (e.ctrlKey || e.metaKey || e.altKey) return;
            if (e.key === "Escape") {
              consume(e);
              closeAndFocus();
            } else if (e.key === "Enter") {
              consume(e);
              if (!nav.activate()) closeAndFocus();
            } else if (navKey(nav, e)) {
              consume(e);
            }
          },
          onClose() {
            btn.setAttribute("aria-expanded", "false");
            popup = null;
          },
        });
      };

      keepEditorFocus(btn);
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        if (popup) closeAndFocus();
        else open();
      });

      const update = (state: EditorState) => {
        opts.updateTrigger?.(btn, state);
        if (btn.disabled && popup) popup.dispose();
        return true;
      };
      update(view.state);
      return { dom: wrap, update };
    },
  };
}

/// Highlight split button: the left half toggles the last used color, the
/// chevron opens the swatch popover.
const highlightSplitItem = {
  render(view: EditorView) {
    const wrap = el("div", "highlight-split-btn");

    const actionBtn = button("ProseMirror-icon highlight-split-action");
    actionBtn.setAttribute("aria-label", "Highlight");
    actionBtn.innerHTML =
      `<span class="highlight-trigger-stack">` +
      `${svg(ICONS.highlight, 15)}` +
      `<span class="highlight-trigger-bar" aria-hidden="true"></span>` +
      `</span>`;
    const bar = actionBtn.querySelector<HTMLElement>(".highlight-trigger-bar")!;

    const chevronBtn = button("ProseMirror-icon highlight-split-chevron");
    chevronBtn.title = "Choose highlight color";
    chevronBtn.setAttribute("aria-label", "Choose highlight color");
    chevronBtn.setAttribute("aria-haspopup", "menu");
    chevronBtn.innerHTML = svg('<path d="m6 9 6 6 6-6"/>', 11);

    keepEditorFocus(actionBtn);
    actionBtn.addEventListener("click", (e) => {
      e.preventDefault();
      toggleDefaultHighlight(view.state, view.dispatch, view);
      view.focus();
    });

    keepEditorFocus(chevronBtn);
    chevronBtn.addEventListener("click", (e) => {
      e.preventDefault();
      const r = wrap.getBoundingClientRect();
      openHighlightSwatchPopover(view, { at: { x: r.left, y: r.bottom } });
    });

    wrap.append(actionBtn, chevronBtn);

    const update = (state: EditorState) => {
      const enabled = canHighlight(state);
      const active = hasAnyHighlight(state);
      const last = getLastHighlightColor();
      bar.dataset.highlight = last;
      for (const b of [actionBtn, chevronBtn]) {
        b.disabled = !enabled;
        b.classList.toggle("ProseMirror-menu-disabled", !enabled);
      }
      actionBtn.classList.toggle("ProseMirror-menu-active", active);
      actionBtn.title = active ? "Remove highlight" : `Highlight (${highlightLabel(last)})`;
      return true;
    };
    update(view.state);
    return { dom: wrap, update };
  },
};

const typeDropdown = createToolbarDropdown({
  className: "type-dropdown",
  ariaLabel: "Text style",
  title: "Text style",
  items: TEXT_STYLES.map((t) => ({
    label: t.label,
    title: t.label,
    icon: t.icon,
    enable: (state) => t.command(state) || t.active(state),
    active: (state) => t.active(state),
    run: (state, dispatch, view) => t.command(state, dispatch, view),
  })),
  renderTrigger(btn) {
    renderIconLabel(btn, "Text style", ICONS.paragraph);
  },
  updateTrigger(btn, state) {
    const current = TEXT_STYLES.find((t) => t.active(state));
    renderIconLabel(btn, current?.label ?? "Text style", current?.icon ?? ICONS.paragraph);
    const changeable = TEXT_STYLES.some((t) => t.command(state));
    btn.disabled = !changeable;
    btn.title = changeable ? "Text style" : "Text style can't be changed here";
  },
});

/// An Insert item running `command`, enabled when it is possible.
function commandItem(label: string, title: string, icon: string, className: string, command: Command): ToolbarDropdownItem {
  return { label, title, icon, className, enable: (state) => command(state), run: command };
}

/// An Insert item opening a picker once the dropdown has closed (it
/// re-focuses the editor).
function pickerItem(
  label: string,
  title: string,
  icon: string,
  className: string,
  enable: (state: EditorState) => boolean,
  open: (view: EditorView) => void,
): ToolbarDropdownItem {
  return {
    label,
    title,
    icon,
    className,
    enable,
    run(_state, _dispatch, view) {
      if (view) setTimeout(() => open(view), 0);
      return true;
    },
  };
}

const insertDropdown = createToolbarDropdown({
  className: "insert-dropdown",
  ariaLabel: "Insert",
  title: "Insert",
  renderTrigger(btn) {
    btn.setAttribute("aria-label", "Insert");
    btn.innerHTML = `<span class="insert-trigger-icon" aria-hidden="true">${svg(ICONS.plus, 14)}</span>`;
  },
  items: [
    commandItem("Footnote", "Insert footnote", ICONS.footnote, "insert-footnote-btn", insertFootnote),
    pickerItem("Image", "Insert image", ICONS.image, "image-menu-trigger", canInsertImage, openImagePicker),
    pickerItem("Status icon", "Insert status icon", ICONS.statusIcon, "insert-status-icon-btn", canInsertStatusIcon, openStatusIconPicker),
    commandItem("Table", "Insert table", TABLE_ICON, "insert-table-btn", insertTable),
    commandItem("Matrix", "Insert matrix", MATRIX_ICON, "insert-matrix-btn", insertMatrix),
    commandItem("Bullet list", "Bullet list", ICONS.bulletList, "insert-bullet-list-btn", toBulletList),
    commandItem("Ordered list", "Ordered list", ICONS.orderedList, "insert-ordered-list-btn", toOrderedList),
    commandItem("Blockquote", "Blockquote", ICONS.blockquote, "insert-blockquote-btn", wrapIn(schema.nodes.blockquote)),
    pickerItem("Alert", "Insert or change alert", ICONS.alert, "insert-alert-btn", canInsertAlert, openAlertPicker),
  ],
});

function iconItem(title: string, icon: string, className: string, command: Command): MenuItem {
  return new MenuItem({
    title,
    icon: { dom: iconDom(icon) },
    class: className,
    enable: (state) => command(state),
    run: command,
  });
}

const linkType = schema.marks.link;

/// The menu bar groups, left to right.
export function toolbarContent(hooks: Pick<EditorHooks, "onOpenSearch">): MenuElement[][] {
  const items = buildMenuItems(schema);
  const linkItem = new MenuItem({
    title: "Add or edit link",
    icon: icons.link,
    active: (state) => markActive(state, linkType),
    enable: (state) => !!linkTarget(state, linkType),
    run: (_state, _dispatch, view) => openLinkEditor(view, linkType),
  });
  const searchItem = new MenuItem({
    title: tip("Find in description", accel("F")),
    icon: { dom: iconDom(ICONS.search) },
    class: "editor-find-btn",
    active: (state) => getSearchState(state).open,
    run(_state, _dispatch, view) {
      if (hooks.onOpenSearch) hooks.onOpenSearch();
      else openSearch(view);
      return true;
    },
  });
  const inlineItems = [items.toggleStrong, items.toggleEm, items.toggleCode, highlightSplitItem, linkItem];
  return [
    [typeDropdown],
    inlineItems.filter(Boolean) as MenuElement[],
    [
      insertDropdown,
      iconItem(tip("Indent", "Tab"), ICONS.indent, "editor-indent-btn", indentSelection),
      iconItem(tip("Outdent", isMac ? "⇧Tab" : "Shift+Tab"), ICONS.outdent, "editor-outdent-btn", outdentSelection),
    ],
    [undoItem, redoItem],
    [searchItem],
  ];
}
