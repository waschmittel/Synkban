/// The Lua snippet picker (editor menu → Insert snippet…, ADR-0028): snippets
/// in their groups, typing filters by name and description, 1–9 pick the
/// first nine shown, ↑ ↓ Enter as in every editor menu.

import type { EditorView } from "prosemirror-view";
import { el } from "../editorDom";
import { menuNav } from "../menuNav";
import { isMenuCommandKey, menuElement, menuFoot, menuIcon, menuItem, popupSlot } from "../popupMenu";
import { ICONS, svg } from "../tableIcons";
import { insertLuaSnippet, luaBlockAt } from "./luaCommands";
import { LUA_SNIPPETS, type LuaSnippet } from "./luaSnippets";

const pickerSlot = popupSlot();

/// The snippets matching `query` (every word in the label or description).
export function filterLuaSnippets(query: string): LuaSnippet[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return LUA_SNIPPETS.filter((s) => {
    const text = `${s.label} ${s.description}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

/// Opens the picker at the caret (in a Lua block), or closes it if open.
export function openLuaSnippetPicker(view: EditorView): void {
  if (pickerSlot.closeOpen()) return;
  if (!luaBlockAt(view.state)) return;

  const menu = menuElement("table-menu lua-snippet-menu", "Lua snippets");
  const filter = el("div", "lua-snippet-filter");
  const list = el("div", "lua-snippet-list");
  menu.append(filter, list, menuFoot("Type to filter · 1–9 or ↑↓ Enter · Esc"));
  const nav = menuNav(list);
  let query = "";
  let shown: LuaSnippet[] = [];

  const pick = (snippet: LuaSnippet | undefined) => {
    if (!snippet) return;
    popup.dispose();
    insertLuaSnippet(view, snippet);
  };

  const render = () => {
    shown = filterLuaSnippets(query);
    filter.textContent = query || "Type to filter";
    filter.classList.toggle("lua-snippet-filter--empty", !query);
    list.replaceChildren();
    shown.forEach((snippet, i) => {
      if (i === 0 || snippet.group !== shown[i - 1].group) list.append(el("div", "lua-snippet-group", snippet.group));
      const item = menuItem({
        label: snippet.label,
        hint: i < 9 ? String(i + 1) : "",
        icon: menuIcon(svg(ICONS.luaBlock)),
        className: "lua-snippet-item",
        onClick: () => pick(snippet),
      });
      item.querySelector(".table-menu-label")!.append(el("span", "lua-snippet-desc", snippet.description));
      list.append(item);
    });
    if (!shown.length) list.append(el("div", "lua-snippet-none", "No snippet matches"));
    nav.edge(false);
    popup?.reposition();
  };

  const popup = pickerSlot.open(view, {
    el: menu,
    onKey(e) {
      if (e.key === "Backspace" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        e.stopPropagation();
        query = query.slice(0, -1);
        return render();
      }
      if (!isMenuCommandKey(e, nav, popup.dispose)) return;
      if (/^[1-9]$/.test(e.key)) return pick(shown[Number(e.key) - 1]);
      if (e.key.length === 1) {
        query += e.key;
        render();
      }
    },
  });
  render();
}
