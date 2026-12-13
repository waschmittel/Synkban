// @vitest-environment jsdom
/// DOM golden files of the description editor (ADR-0018): toolbar and its
/// dropdowns, the Accel+K menu, pickers, table bar, node views and rendered
/// content. Files live in `__snapshots__/`; after an intended change run
/// `npx vitest run -u` and review the diff.
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { TextSelection } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";

// Pin the platform before `platform.ts` evaluates `isMac`: labels are Ctrl/Shift+.
vi.hoisted(() => Object.defineProperty(navigator, "platform", { value: "Linux x86_64", configurable: true }));

import { createCardEditor, docFromDescription } from "./proseEditor";
import { closeActiveFloatingPopup } from "../shared/floatingPopup";
import { openEditorMenu } from "./editorMenu";
import { openLuaSnippetPicker } from "./lua/luaSnippetPicker";
import { openHighlightPicker, openHighlightSwatchPopover } from "./highlights";
import { openAlertPicker } from "./alerts";
import { openStatusIconPicker } from "./iconCodes";
import { hashLuaCode } from "./lua/luaRunner";

beforeAll(() => {
  // jsdom has no layout: popups are positioned against these fixed rects.
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Element.prototype.scrollIntoView = () => {};
  HTMLTableElement.prototype.getBoundingClientRect = () => new DOMRect(100, 200, 400, 120);
});

afterEach(() => {
  closeActiveFloatingPopup();
  document.body.textContent = "";
});

// --- Serialisation ---------------------------------------------------------

/// Random footnote ids (`fn-` + 8 chars from `insertFootnote`) → `fn-random-<n>`.
function normalizer() {
  const ids = new Map<string, string>();
  return (name: string, value: string) =>
    name === "data-fn-id" && /^fn-[0-9a-z]{8}$/.test(value)
      ? (ids.get(value) ?? ids.set(value, `fn-random-${ids.size + 1}`).get(value)!)
      : value;
}

const VOID = new Set(["br", "hr", "img", "input"]);

const escapeAttr = (v: string) => v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

/// One element per line, attributes sorted, text JSON-quoted so whitespace
/// shows: diffs stay reviewable and independent of attribute set order.
function pretty(node: Node, norm: ReturnType<typeof normalizer>, depth = 0): string[] {
  const pad = "  ".repeat(depth);
  if (node.nodeType === Node.TEXT_NODE) return [pad + JSON.stringify(node.textContent)];
  if (node.nodeType !== Node.ELEMENT_NODE) return [];
  const el = node as Element;
  const attrs = [...el.attributes]
    .map((a) => ({ name: a.name, value: norm(a.name, a.value) }))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((a) => (a.value === "" ? ` ${a.name}` : ` ${a.name}="${escapeAttr(a.value)}"`))
    .join("");
  const open = `${pad}<${el.localName}${attrs}>`;
  const kids = [...el.childNodes];
  if (kids.length === 0) return [VOID.has(el.localName) ? open : `${open}</${el.localName}>`];
  if (kids.length === 1 && kids[0].nodeType === Node.TEXT_NODE) {
    return [`${open}${JSON.stringify(kids[0].textContent)}</${el.localName}>`];
  }
  return [open, ...kids.flatMap((k) => pretty(k, norm, depth + 1)), `${pad}</${el.localName}>`];
}

function serialize(...nodes: (Node | null)[]): string {
  const norm = normalizer();
  return nodes.map((n) => (n ? pretty(n, norm).join("\n") : "<missing>")).join("\n\n") + "\n";
}

const golden = (name: string, ...nodes: (Node | null)[]) =>
  expect(serialize(...nodes)).toMatchFileSnapshot(`./__snapshots__/${name}.html`);

// --- Editor fixtures --------------------------------------------------------

function mount(doc: object): { view: EditorView; wrap: HTMLElement } {
  const wrap = document.createElement("div");
  wrap.className = "editor-wrapper";
  document.body.appendChild(wrap);
  const view = createCardEditor(wrap, docFromDescription(JSON.stringify(doc)), () => {}, {
    cardId: "card-1",
    attachments: () => [],
    uploadImage() {},
    onPasteImages() {},
    onImageClick() {},
    copyAttachment: async () => undefined,
  });
  return { view, wrap };
}

/// Caret into the text `text` (offset `at` into it), optionally selecting `len` chars.
function caretAt(view: EditorView, text: string, at = 0, len = 0) {
  let pos = -1;
  view.state.doc.descendants((n, p) => {
    if (pos < 0 && n.isText && n.text!.includes(text)) pos = p + n.text!.indexOf(text) + at;
    return pos < 0;
  });
  if (pos < 0) throw new Error(`no text ${text}`);
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos, pos + len)));
}

const $ = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel);

const t = (text: string, marks?: object[]) => (marks ? { type: "text", text, marks } : { type: "text", text });
const p = (...content: object[]) => ({ type: "paragraph", content });
const doc = (...content: object[]) => ({ type: "doc", content });
const li = (...content: object[]) => ({ type: "list_item", content });
const cell = (type: string, text: string, attrs: object = {}) => ({
  type,
  attrs,
  content: [text ? p(t(text)) : { type: "paragraph" }],
});
const row = (...cells: object[]) => ({ type: "table_row", content: cells });
const table = (matrix: boolean, ...rows: object[]) => ({ type: "table", attrs: { matrix }, content: rows });
const link = (href: string) => ({ type: "link", attrs: { href, title: null } });
const hl = (color: string) => ({ type: "highlight", attrs: { color } });
const fnRef = (id: string) => ({ type: "footnote_ref", attrs: { id } });
const fnDef = (id: string, text: string) => ({
  type: "footnote_def",
  attrs: { id },
  content: [{ type: "footnote_paragraph", content: text ? [t(text)] : [] }],
});
const lua = (code: string, attrs: object = {}) => ({
  type: "lua_block",
  attrs: { output: null, error: null, ran_hash: null, ...attrs },
  content: code ? [t(code)] : [],
});

const PLAIN_TABLE = table(
  false,
  row(cell("table_header", "Name"), cell("table_header", "Qty", { align: "right" })),
  row(cell("table_cell", "Apple"), cell("table_cell", "3", { align: "right" })),
  row(cell("table_cell", ""), cell("table_cell", "")),
);

const MATRIX = table(
  true,
  row(cell("table_cell", ""), cell("table_header", "Mon"), cell("table_header", "Tue")),
  row(cell("table_header", "Ann"), cell("table_cell", "x", { align: "center" }), cell("table_cell", "")),
  row(cell("table_header", "Bob"), cell("table_cell", "y"), cell("table_cell", "z")),
);

const RICH = doc(
  { type: "heading", attrs: { level: 1 }, content: [t("Heading 1")] },
  { type: "heading", attrs: { level: 2 }, content: [t("Heading 2")] },
  { type: "heading", attrs: { level: 3 }, content: [t("Heading 3")] },
  p(
    t("bold", [{ type: "strong" }]),
    t(" "),
    t("italic", [{ type: "em" }]),
    t(" "),
    t("code", [{ type: "code" }]),
    t(" "),
    t("link", [link("https://example.com/?a=1&b=2")]),
    t(" "),
    t("all", [{ type: "strong" }, { type: "em" }, hl("green"), link("mailto:a@example.com")]),
    { type: "hard_break" },
    t("<script>alert('x')</script> & \"quotes\""),
  ),
  p(...["yellow", "orange", "red", "pink", "purple", "blue", "green", "gray"].flatMap((c) => [t(c, [hl(c)]), t(" ")])),
  {
    type: "bullet_list",
    content: [
      li(p(t("one"))),
      li(p(t("two")), { type: "bullet_list", content: [li(p(t("two.a")), { type: "ordered_list", attrs: { order: 1 }, content: [li(p(t("deep")))] })] }),
    ],
  },
  { type: "ordered_list", attrs: { order: 3 }, content: [li(p(t("three"))), li(p(t("four")))] },
  { type: "blockquote", content: [p(t("Quoted")), { type: "blockquote", content: [p(t("Nested"))] }] },
  ...["note", "tip", "important", "warning", "caution"].map((kind) => ({
    type: "alert",
    attrs: { kind },
    content: [p(t(`${kind} body`))],
  })),
  { type: "code_block", content: [t('fn main() {\n\tprintln!("<&>");\n}')] },
  p(
    t("Images: "),
    { type: "image", attrs: { att: "att-1", alt: "Screenshot" } },
    { type: "image", attrs: { att: "att-2", alt: "" } },
  ),
  PLAIN_TABLE,
  MATRIX,
  p(t("مرحبا بالعالم · שלום · 😀 中文")),
);

// --- Toolbar ----------------------------------------------------------------

describe("editor DOM goldens", () => {
  it("toolbar", async () => {
    const { view } = mount(doc(p(t("plain"))));
    caretAt(view, "plain", 1);
    await golden("toolbar", $(".ProseMirror-menubar"));
  });

  it("toolbar in a table cell (style fixed, inserts limited)", async () => {
    const { view } = mount(doc(PLAIN_TABLE));
    caretAt(view, "Apple", 1);
    await golden("toolbar-table-cell", $(".ProseMirror-menubar"));
  });

  it("text-style dropdown open", async () => {
    const { view } = mount(doc({ type: "heading", attrs: { level: 2 }, content: [t("Title")] }));
    caretAt(view, "Title", 1);
    $<HTMLButtonElement>("button.type-dropdown")!.click();
    await golden("dropdown-text-style", $("button.type-dropdown"), $(".ProseMirror-menu-dropdown-menu.type-dropdown"));
  });

  it("Insert dropdown open", async () => {
    const { view } = mount(doc(p(t("plain"))));
    caretAt(view, "plain", 1);
    $<HTMLButtonElement>("button.insert-dropdown")!.click();
    await golden("dropdown-insert", $(".ProseMirror-menu-dropdown-menu.insert-dropdown"));
  });

  it("Insert dropdown open in a code block (most inserts disabled)", async () => {
    const { view } = mount(doc({ type: "code_block", content: [t("x = 1")] }));
    caretAt(view, "x = 1", 1);
    $<HTMLButtonElement>("button.insert-dropdown")!.click();
    await golden("dropdown-insert-code-block", $(".ProseMirror-menu-dropdown-menu.insert-dropdown"));
  });

  // --- Accel+K menu per context ---------------------------------------------

  const menuCases: [string, object, string, number, number][] = [
    ["paragraph", doc(p(t("some text"))), "some text", 0, 4],
    ["link", doc(p(t("a "), t("linked", [link("https://example.com")]))), "linked", 2, 0],
    ["list", doc({ type: "bullet_list", content: [li(p(t("item")))] }), "item", 1, 0],
    ["alert", doc({ type: "alert", attrs: { kind: "tip" }, content: [p(t("tip text"))] }), "tip text", 1, 0],
    ["table", doc(PLAIN_TABLE), "Apple", 1, 0],
    ["matrix", doc(MATRIX), "x", 0, 0],
    ["footnote-def", doc(p(t("ref"), fnRef("a")), { type: "footnote_list", content: [fnDef("a", "the note")] }), "the note", 1, 0],
    ["lua", doc(lua("x = 1\nmath.floor(x)")), "floor", 2, 0],
    [
      "lua-error",
      doc(lua("y = 1\nx + y", { output: "", error: "Line 2: attempt to perform arithmetic on a nil value (global 'x')", values: [{ line: 1, value: "1" }] })),
      "y = 1",
      5,
      0,
    ],
  ];
  for (const [name, d, text, at, len] of menuCases) {
    it(`Accel+K menu: ${name}`, async () => {
      const { view } = mount(d);
      caretAt(view, text, at, len);
      openEditorMenu(view);
      await golden(`editor-menu-${name}`, $(".table-menu"));
    });
  }

  // --- Pickers ----------------------------------------------------------------

  it("Lua snippet picker (Accel+K → S), unfiltered and filtered", async () => {
    const { view } = mount(doc(lua("")));
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)));
    openLuaSnippetPicker(view);
    await golden("lua-snippet-picker", $(".lua-snippet-menu"));
    for (const key of "bill") document.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    await golden("lua-snippet-picker-filtered", $(".lua-snippet-menu"));
  });

  it("highlight picker (Accel+K → G) and swatch popover on blue text", async () => {
    const { view } = mount(doc(p(t("plain "), t("blue", [hl("blue")]))));
    caretAt(view, "blue", 0, 4);
    openHighlightPicker(view);
    await golden("highlight-picker", $(".highlight-menu"));
    closeActiveFloatingPopup();
    openHighlightSwatchPopover(view);
    await golden("highlight-swatches", $(".highlight-swatch-popover"));
  });

  it("highlight swatches without a highlight (clear disabled)", async () => {
    const { view } = mount(doc(p(t("plain"))));
    caretAt(view, "plain", 0, 5);
    openHighlightSwatchPopover(view);
    await golden("highlight-swatches-none", $(".highlight-swatch-popover"));
  });

  it("alert picker: insert and change", async () => {
    const { view } = mount(doc(p(t("plain")), { type: "alert", attrs: { kind: "warning" }, content: [p(t("careful"))] }));
    caretAt(view, "plain", 1);
    openAlertPicker(view);
    await golden("alert-picker-insert", $(".alert-menu"));
    closeActiveFloatingPopup();
    caretAt(view, "careful", 1);
    openAlertPicker(view);
    await golden("alert-picker-change", $(".alert-menu"));
  });

  it("status icon picker (Insert → Status icon, Accel+K → O)", async () => {
    const { view } = mount(doc(p(t("plain"))));
    caretAt(view, "plain", 0, 5);
    openStatusIconPicker(view);
    await golden("status-icon-picker", $(".status-icon-menu"));
  });

  // --- Table bar and edge tabs -----------------------------------------------

  for (const [name, tbl, text] of [
    ["table", PLAIN_TABLE, "Apple"],
    ["matrix", MATRIX, "x"],
  ] as const) {
    it(`table bar and edge tabs: ${name}`, async () => {
      const { view } = mount(doc(p(t("before")), tbl));
      view.hasFocus = () => true;
      caretAt(view, text, 1);
      await golden(
        `table-bar-${name}`,
        $(".table-bar"),
        $(".table-edge-add--row"),
        $(".table-edge-add--col"),
        view.dom.querySelector(".tableWrapper") ?? view.dom.querySelector("table"),
      );
    });
  }

  // --- Node views and content -------------------------------------------------

  it("Lua block node views", async () => {
    const code = "local x = 1 -- one\nreturn x + 1";
    const h = hashLuaCode(code);
    const { view } = mount(
      doc(
        lua(code),
        lua(code, { output: "2", ran_hash: h }),
        lua(code, { output: "old", ran_hash: "deadbeef" }),
        lua(code, { error: "boom\nstack traceback", ran_hash: h }),
        lua(code, { output: "partial", error: "failed", ran_hash: h }),
        lua(code, { output: "", ran_hash: h }),
        lua('print("<b>" .. [[long]])', {}),
        lua(""),
      ),
    );
    await golden("lua-blocks", view.dom);
  });

  it("Lua block calculator values, error line and hint", async () => {
    const calc = "price = 20\nprice * 3\n\nprice / 0";
    const typo = "price = 20\ntotal = pricee * 2";
    const { view } = mount(
      doc(
        lua(calc, {
          output: "",
          ran_hash: hashLuaCode(calc),
          values: [{ line: 2, value: "60" }, { line: 4, value: "inf" }, { line: 9, value: "past the code" }],
        }),
        lua(calc + " ", { output: "", ran_hash: hashLuaCode(calc), values: [{ line: 2, value: "60" }] }),
        lua(typo, {
          error: "Line 2: attempt to perform arithmetic on a nil value (global 'pricee')",
          ran_hash: hashLuaCode(typo),
        }),
      ),
    );
    await golden("lua-calculator", view.dom);
  });

  it("footnotes: numbering by first reference, repeated refs, orphan defs", async () => {
    const { view } = mount(
      doc(
        p(t("A"), fnRef("a"), t(" B"), fnRef("b"), t(" A again"), fnRef("a")),
        { type: "bullet_list", content: [li(p(t("in a list"), fnRef("c")))] },
        { type: "footnote_list", content: [fnDef("a", "Note A"), fnDef("b", "Note B <&>"), fnDef("c", "Note C"), fnDef("orphan", "Unreferenced")] },
      ),
    );
    await golden("footnotes", view.dom);
  });

  it("footnote inserted from the Insert dropdown (random id normalised)", async () => {
    const { view } = mount(doc(p(t("Hello world"))));
    caretAt(view, "Hello", 5);
    $<HTMLButtonElement>("button.insert-dropdown")!.click();
    $<HTMLButtonElement>(".insert-footnote-btn")!.click();
    await golden("footnote-inserted", view.dom);
  });

  it("rich document content", async () => {
    const { view } = mount(RICH);
    // att-2 has neither thumbnail nor original: shown as missing.
    const missing = view.dom.querySelectorAll("img.editor-image")[1];
    missing.dispatchEvent(new Event("error"));
    missing.dispatchEvent(new Event("error"));
    await golden("rich-content", view.dom);
  });
});
