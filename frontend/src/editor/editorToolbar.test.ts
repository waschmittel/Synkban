// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { TextSelection } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import type { Node as PmNode } from "prosemirror-model";
import { createCardEditor, schema } from "./proseEditor";
import { closeActiveFloatingPopup } from "../shared/floatingPopup";

beforeAll(() => {
  // jsdom has no layout; popups position themselves against these.
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Element.prototype.scrollIntoView = () => {};
});

afterEach(() => {
  closeActiveFloatingPopup();
  document.body.textContent = "";
});

const p = (text = "") => schema.node("paragraph", null, text ? [schema.text(text)] : []);

function mount(doc: PmNode, onOpenSearch?: () => void): { view: EditorView; wrap: HTMLElement } {
  const wrap = document.createElement("div");
  wrap.className = "editor-wrapper";
  document.body.appendChild(wrap);
  const view = createCardEditor(wrap, doc, () => {}, {
    cardId: "c",
    attachments: () => [],
    uploadImage() {},
    onPasteImages() {},
    onImageClick() {},
    copyAttachment: async () => undefined,
    onOpenSearch,
  });
  return { view, wrap };
}

const select = (view: EditorView, from: number, to = from) =>
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from, to)));

const dropdownItems = () =>
  [...document.querySelectorAll<HTMLButtonElement>(".ProseMirror-menu-dropdown-menu button")];

describe("editor toolbar", () => {
  it("lays out style, inline, insert/indent, history and find groups", () => {
    const { wrap } = mount(schema.node("doc", null, [p("x")]));
    const groups: string[][] = [[]];
    for (const child of wrap.querySelector(".ProseMirror-menubar")!.children) {
      if (child.classList.contains("ProseMirror-menuseparator")) groups.push([]);
      else groups[groups.length - 1].push(child.querySelector("[title], [aria-label]")!.getAttribute("title")!);
    }
    expect(groups).toEqual([
      ["Text style"],
      ["Toggle strong style", "Toggle emphasis", "Toggle code font", "Highlight (Yellow)", "Add or edit link"],
      ["Insert", expect.stringMatching(/^Indent/), expect.stringMatching(/^Outdent/)],
      ["Undo last change", "Redo last undone change"],
      [expect.stringMatching(/^Find in description/)],
    ]);
  });

  it("shows the current text style and switches it from the dropdown", () => {
    const { view, wrap } = mount(schema.node("doc", null, [p("x")]));
    const trigger = wrap.querySelector<HTMLButtonElement>("button.type-dropdown")!;
    expect(trigger.textContent).toBe("Plain text");
    trigger.click();
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    const items = dropdownItems();
    expect(items.map((b) => b.textContent)).toEqual([
      "Heading 1", "Heading 2", "Heading 3", "Plain text", "Code block", "Lua block",
    ]);
    expect(items[3].getAttribute("aria-checked")).toBe("true");
    items[1].click();
    expect(view.state.doc.firstChild!.type.name).toBe("heading");
    expect(trigger.textContent).toBe("Heading 2");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  });

  it("disables the style dropdown where the style is fixed (table cells)", () => {
    const { view, wrap } = mount(schema.node("doc", null, [p()]));
    wrap.querySelector<HTMLButtonElement>("button.insert-dropdown")!.click();
    dropdownItems().find((b) => b.classList.contains("insert-table-btn"))!.click();
    expect(view.state.doc.firstChild!.type.name).toBe("table");
    const trigger = wrap.querySelector<HTMLButtonElement>("button.type-dropdown")!;
    expect(trigger.disabled).toBe(true);
    expect(trigger.title).toBe("Text style can't be changed here");
  });

  it("lists the inserts with what is possible here", () => {
    const { view, wrap } = mount(schema.node("doc", null, [schema.node("code_block", null, [schema.text("x")])]));
    select(view, 1);
    wrap.querySelector<HTMLButtonElement>("button.insert-dropdown")!.click();
    const items = dropdownItems();
    expect(items.map((b) => b.textContent)).toEqual([
      "Footnote", "Image", "Status icon", "Table", "Matrix", "Bullet list", "Ordered list", "Blockquote", "Alert",
    ]);
    const disabled = items.filter((b) => b.getAttribute("aria-disabled") === "true").map((b) => b.textContent);
    // In code, icon codes stay text: no Status icon either.
    expect(disabled).toEqual(["Footnote", "Image", "Status icon", "Bullet list", "Ordered list"]);
    // A disabled item does nothing and keeps the dropdown open.
    items[0].click();
    expect(dropdownItems()).toHaveLength(9);
  });

  it("wraps the selection into a list from the Insert dropdown", () => {
    const { view, wrap } = mount(schema.node("doc", null, [p("a")]));
    select(view, 1);
    wrap.querySelector<HTMLButtonElement>("button.insert-dropdown")!.click();
    dropdownItems().find((b) => b.classList.contains("insert-bullet-list-btn"))!.click();
    expect(view.state.doc.firstChild!.type.name).toBe("bullet_list");
    expect(wrap.querySelector<HTMLButtonElement>(".editor-outdent-btn")!.classList).not.toContain("ProseMirror-menu-disabled");
  });

  it("toggles the last highlight color from the split button", () => {
    const { view, wrap } = mount(schema.node("doc", null, [p("abc")]));
    select(view, 1, 3);
    const action = wrap.querySelector<HTMLButtonElement>(".highlight-split-action")!;
    action.click();
    expect(view.state.doc.rangeHasMark(1, 3, schema.marks.highlight)).toBe(true);
    expect(action.title).toBe("Remove highlight");
    action.click();
    expect(view.state.doc.rangeHasMark(1, 3, schema.marks.highlight)).toBe(false);
  });

  it("routes Find to the card's search bar when it has one", () => {
    const onOpenSearch = vi.fn();
    const { wrap } = mount(schema.node("doc", null, [p("x")]), onOpenSearch);
    wrap.querySelector<HTMLElement>(".editor-find-btn")!.click();
    expect(onOpenSearch).toHaveBeenCalledOnce();
  });
});
