// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ICON_CODES, handleIconCodeBackspace, handleIconCodeInput, iconCodeAt } from "./iconCodes";

describe("iconCodeAt", () => {
  it("maps exactly the eight codes", () => {
    expect(ICON_CODES).toEqual({
      "(/)": "✅",
      "(x)": "❌",
      "(+)": "➕",
      "(-)": "⛔",
      "(i)": "ℹ",
      "(?)": "❓",
      "(!)": "⚠",
      "(*)": "⭐",
    });
    for (const [code, icon] of Object.entries(ICON_CODES)) expect(iconCodeAt(code)).toEqual({ code, icon });
  });

  it.each([
    ["at the start", "(x)"],
    ["after a space", "done (/)"],
    ["after a tab or newline", "a\t(i)", "a\n(i)"],
    ["after an opening bracket or quote", "[(+)", "„(?)", "“(!)", "'(*)", '"(-)'],
    ["after another icon", "✅(x)"],
    ["after an inline node", "￼(i)"],
  ])("converts %s", (_, ...texts) => {
    for (const t of texts) expect(iconCodeAt(t), t).not.toBeNull();
  });

  it.each([
    ["inside a word", "f(x)", "a(-)", "x(?)", "1(+)"],
    ["after punctuation", "a.(x)", "=(-)", ":(i)", ")(x)"],
    ["other letters and cases", "(X)", "(I)", "(y)", "(n)", "(on)", "(xx)"],
    ["smileys", ":)", ":(", ":P", ":D", ";)"],
    ["a code not at the caret", "(x) ", "(x)a"],
    ["an incomplete code", "(x", "x)"],
  ])("leaves text %s", (_, ...texts) => {
    for (const t of texts) expect(iconCodeAt(t), t).toBeNull();
  });
});

describe("plain inputs", () => {
  let input: HTMLInputElement;
  let values: string[];

  beforeEach(() => {
    // jsdom has no editing commands: the fallback path (setRangeText + input event) runs.
    document.execCommand = vi.fn(() => false);
    input = document.createElement("input");
    document.body.append(input);
    values = [];
    input.addEventListener("input", (e) => {
      handleIconCodeInput(e as InputEvent);
      values.push(input.value);
    });
    input.addEventListener("keydown", (e) => handleIconCodeBackspace(e));
  });
  afterEach(() => input.remove());

  /// Types `text` at the caret, one character per input event.
  function type(text: string, inputType = "insertText") {
    for (const ch of text) {
      const at = input.selectionStart ?? input.value.length;
      input.setRangeText(ch, at, input.selectionEnd ?? at, "end");
      input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType, data: ch }));
    }
  }

  function backspace(): boolean {
    const e = new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true });
    input.dispatchEvent(e);
    return e.defaultPrevented;
  }

  it("replaces a typed code and keeps the caret after the icon", () => {
    type("Build (/) ok");
    expect(input.value).toBe("Build ✅ ok");
    expect(input.selectionStart).toBe("Build ✅ ok".length);
    expect(values).toContain("Build ✅");
  });

  it("replaces in the middle of the text", () => {
    input.value = "Build  ok";
    input.setSelectionRange(6, 6);
    type("(x)");
    expect(input.value).toBe("Build ❌ ok");
    expect(input.selectionStart).toBe(7);
  });

  it("Backspace right after a replacement restores the code, once", () => {
    type("a (x)");
    expect(input.value).toBe("a ❌");
    expect(backspace()).toBe(true);
    expect(input.value).toBe("a (x)");
    expect(input.selectionStart).toBe(5);
    // Not converted again, and a second Backspace is a normal one.
    expect(backspace()).toBe(false);
  });

  it("Backspace after typing on or moving the caret is a normal one", () => {
    type("a (x)b");
    expect(backspace()).toBe(false);
    type(" (-)");
    input.setSelectionRange(0, 0);
    expect(backspace()).toBe(false);
    expect(input.value).toBe("a ❌b ⛔");
  });

  it("ignores pastes, IME composition and a selection", () => {
    type("(x)", "insertFromPaste");
    expect(input.value).toBe("(x)");
    input.value = "";
    input.dispatchEvent(new InputEvent("input", { inputType: "insertCompositionText", isComposing: true }));
    input.value = "a (x) b";
    input.setSelectionRange(2, 5);
    input.dispatchEvent(new InputEvent("input", { inputType: "insertText", data: ")" }));
    expect(input.value).toBe("a (x) b");
  });

  it("puts the caret after a code that undo restored and selected", () => {
    input.value = "a (x) b";
    input.setSelectionRange(2, 5);
    input.dispatchEvent(new InputEvent("input", { inputType: "historyUndo" }));
    expect([input.selectionStart, input.selectionEnd]).toEqual([5, 5]);
    input.setSelectionRange(0, 3);
    input.dispatchEvent(new InputEvent("input", { inputType: "historyUndo" }));
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 3]);
  });

  it("uses the editing command when the browser has it", () => {
    const exec = vi.fn((_: string, __: boolean, text: string) => {
      input.setRangeText(text, input.selectionStart!, input.selectionEnd!, "end");
      return true;
    });
    document.execCommand = exec as typeof document.execCommand;
    type("(i)");
    expect(exec).toHaveBeenCalledWith("insertText", false, "ℹ");
    expect(input.value).toBe("ℹ");
  });
});
