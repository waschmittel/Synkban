// @vitest-environment jsdom
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Mark, Node as PmNode } from "prosemirror-model";
import { EditorState, TextSelection } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import { blockEscapeKeymap } from "./blockEscape";
import { canInsertStatusIcon, iconCodeInputRules, insertStatusIcon, openStatusIconPicker } from "./iconCodes";
import { schema } from "./proseEditor";

const p = (...content: PmNode[]) => schema.node("paragraph", null, content);

function editor(...blocks: PmNode[]) {
  const state = EditorState.create({
    doc: schema.node("doc", null, blocks.length ? blocks : [p()]),
    plugins: [iconCodeInputRules(schema), blockEscapeKeymap],
  });
  const host = document.createElement("div");
  document.body.append(host);
  const view = new EditorView(host, { state });
  view.dispatch(view.state.tr.setSelection(TextSelection.atEnd(view.state.doc)));
  return view;
}

/// Types like the browser: each character goes through `handleTextInput`
/// (the input rules) or is inserted plainly.
function type(view: EditorView, text: string, marks?: readonly Mark[]) {
  for (const ch of text) {
    const { from, to } = view.state.selection;
    const handled = view.someProp("handleTextInput", (f) =>
      f(view, from, to, ch, () => view.state.tr.insertText(ch, from, to)),
    );
    if (!handled) {
      const tr = view.state.tr.insertText(ch, from, to);
      if (marks) tr.addMark(from, from + ch.length, marks[0]);
      view.dispatch(tr);
    }
  }
}

function backspace(view: EditorView): boolean {
  return !!view.someProp("handleKeyDown", (f) => f(view, new KeyboardEvent("keydown", { key: "Backspace" })));
}

describe("icon code input rule", () => {
  it("turns each code into its icon as the `)` is typed", () => {
    const view = editor();
    type(view, "(/) (x) (+) (-) (i) (?) (!) (*)");
    expect(view.state.doc.textContent).toBe("✅ ❌ ➕ ⛔ ℹ ❓ ⚠ ⭐");
  });

  it("keeps the surrounding marks", () => {
    const strong = schema.marks.strong.create();
    const view = editor(p(schema.text("bold ", [strong])));
    type(view, "(/)");
    const last = view.state.doc.firstChild!.lastChild!;
    expect(last.text).toBe("bold ✅");
    expect(strong.isInSet(last.marks)).toBeTruthy();
  });

  it("only at the start of a word", () => {
    const view = editor();
    type(view, "f(x) a(-) (i)");
    expect(view.state.doc.textContent).toBe("f(x) a(-) ℹ");
  });

  it("converts after a hard break", () => {
    const view = editor(p(schema.text("a"), schema.nodes.hard_break.create()));
    type(view, "(?)");
    expect(view.state.doc.textContent).toBe("a❓");
  });

  it("not in code blocks, Lua blocks or inline code", () => {
    for (const block of ["code_block", "lua_block"]) {
      const view = editor(schema.node(block));
      type(view, "(x)");
      expect(view.state.doc.textContent, block).toBe("(x)");
    }
    const code = schema.marks.code.create();
    const view = editor(p(schema.text("let ", [code])));
    view.dispatch(view.state.tr.setStoredMarks([code]));
    type(view, "(x)", [code]);
    expect(view.state.doc.textContent).toBe("let (x)");
  });

  it("Backspace right after it restores the code; the next one deletes", () => {
    const view = editor();
    type(view, "a (x)");
    expect(view.state.doc.textContent).toBe("a ❌");
    expect(backspace(view)).toBe(true);
    expect(view.state.doc.textContent).toBe("a (x)");
    expect(backspace(view)).toBe(false);
  });
});

describe("Status icon insert and picker", () => {
  // jsdom lays nothing out; the menu scrolls its highlighted item into view.
  beforeAll(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });
  const key = (k: string) => document.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));

  it("inserts over the selection, keeping marks; not in code", () => {
    const em = schema.marks.em.create();
    const view = editor(p(schema.text("see this", [em])));
    const end = view.state.doc.content.size - 1;
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, end - 4, end)));
    expect(insertStatusIcon("⭐")(view.state, view.dispatch)).toBe(true);
    const text = view.state.doc.firstChild!.firstChild!;
    expect(text.text).toBe("see ⭐");
    expect(em.isInSet(text.marks)).toBeTruthy();

    for (const block of ["code_block", "lua_block"]) {
      expect(canInsertStatusIcon(editor(schema.node(block)).state), block).toBe(false);
    }
    const code = schema.marks.code.create();
    const inCode = editor(p(schema.text("x", [code])));
    expect(canInsertStatusIcon(inCode.state)).toBe(false);
    expect(insertStatusIcon("✅")(inCode.state, inCode.dispatch)).toBe(false);
  });

  it("lists the eight icons with name, code and key 1–8, and inserts by key", () => {
    const view = editor(p(schema.text("Build ")));
    openStatusIconPicker(view, { at: { x: 0, y: 0 } });
    const items = [...document.querySelectorAll(".status-icon-menu .table-menu-item")];
    expect(items.map((i) => i.textContent)).toEqual([
      "✅Done(/)1",
      "❌Failed(x)2",
      "➕Added(+)3",
      "⛔Blocked(-)4",
      "ℹInfo(i)5",
      "❓Question(?)6",
      "⚠Warning(!)7",
      "⭐Star(*)8",
    ]);
    key("9");
    expect(document.querySelector(".status-icon-menu")).not.toBeNull();
    key("1");
    expect(view.state.doc.textContent).toBe("Build ✅");
    expect(document.querySelector(".status-icon-menu")).toBeNull();
  });

  it("toggles closed, and doesn't open in code", () => {
    const view = editor();
    openStatusIconPicker(view);
    openStatusIconPicker(view);
    expect(document.querySelector(".status-icon-menu")).toBeNull();
    openStatusIconPicker(editor(schema.node("code_block")));
    expect(document.querySelector(".status-icon-menu")).toBeNull();
  });
});
