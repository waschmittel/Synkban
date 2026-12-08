// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { registerBoardShortcuts, type BoardShortcutTarget } from "./boardShortcuts";
import type { CardArchive } from "./cardArchive";
import type { NotesSelection } from "./notesSelection";

function setup(open: Partial<Record<"help" | "archive" | "picker" | "card" | "header" | "notes" | "confirm", boolean>> = {}) {
  const notes = {
    active: () => !!open.notes,
    switchMode: vi.fn(),
    backToMaster: vi.fn(),
    selectCard: vi.fn(),
  } as unknown as NotesSelection;
  const t: BoardShortcutTarget = {
    notes,
    lists: () => [],
    archive: { isOpen: () => !!open.archive, close: vi.fn(), toggle: vi.fn() } as unknown as CardArchive,
    help: { isOpen: () => !!open.help, close: vi.fn(), toggle: vi.fn() },
    colorPicker: { isOpen: () => !!open.picker, close: vi.fn() },
    cardOpen: () => !!open.card,
    renamingListId: () => null,
    setRenamingListId: vi.fn(),
    header: { renaming: () => !!open.header, setRenaming: vi.fn() },
    drawer: { close: vi.fn(), toggle: vi.fn() },
    confirmOpen: () => !!open.confirm,
    toggleFilterBar: vi.fn(),
    moveList: vi.fn(),
    toggleCollapse: vi.fn(),
    cycleBoard: vi.fn(),
    goHome: vi.fn(),
  };
  dispose = registerBoardShortcuts(t);
  return t;
}

let dispose: (() => void) | undefined;
const press = (key: string, init: KeyboardEventInit = {}, target: EventTarget = document.body) => {
  const e = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(e);
  return e;
};

describe("registerBoardShortcuts", () => {
  afterEach(() => {
    dispose?.();
    document.body.innerHTML = "";
  });

  it("Esc closes the topmost layer only", () => {
    const t = setup({ help: true, archive: true, picker: true });
    press("Escape");
    expect(t.help.close).toHaveBeenCalledOnce();
    expect(t.archive.close).not.toHaveBeenCalled();
    dispose!();

    const u = setup({ archive: true, picker: true });
    press("Escape");
    expect(u.archive.close).toHaveBeenCalledOnce();
    expect(u.colorPicker.close).not.toHaveBeenCalled();
  });

  it("Esc asks an open card to close itself (its unsaved guard runs)", () => {
    setup({ card: true, header: true });
    const close = vi.fn();
    document.addEventListener("request-card-close", close);
    press("Escape");
    document.removeEventListener("request-card-close", close);
    expect(close).toHaveBeenCalledOnce();
  });

  it("Esc in Notes returns to the master; else it closes the label drawer", () => {
    const t = setup({ notes: true });
    press("Escape");
    expect(t.drawer.close).toHaveBeenCalledOnce();
    expect(t.notes.backToMaster).toHaveBeenCalledOnce();
    dispose!();

    const u = setup({ header: true });
    press("Escape");
    expect(u.header.setRenaming).toHaveBeenCalledWith(false);
    expect(u.drawer.close).not.toHaveBeenCalled();
  });

  it("cycles boards with , / j and . / k", () => {
    const t = setup();
    for (const key of [",", "j", ".", "k"]) expect(press(key).defaultPrevented).toBe(true);
    expect(vi.mocked(t.cycleBoard).mock.calls).toEqual([[-1], [-1], [1], [1]]);
    press(".", { ctrlKey: true });
    expect(t.cycleBoard).toHaveBeenCalledTimes(4);
  });

  it("maps single keys to their actions", () => {
    const t = setup({ notes: true });
    press("?");
    press("f");
    press("g");
    press("a");
    press("b");
    press("v");
    expect(t.help.toggle).toHaveBeenCalledOnce();
    expect(t.toggleFilterBar).toHaveBeenCalledOnce();
    expect(t.drawer.toggle).toHaveBeenCalledOnce();
    expect(t.archive.toggle).toHaveBeenCalledOnce();
    expect(t.goHome).toHaveBeenCalledOnce();
    expect(t.notes.switchMode).toHaveBeenCalledWith("kanban");
  });

  it("collapses the focused list in the board view only", () => {
    document.body.innerHTML = `<div class="lists-container"><div class="list" data-list-id="l1"><button class="add-trigger"></button></div></div>`;
    const trigger = document.querySelector<HTMLElement>(".add-trigger")!;
    trigger.focus();
    const t = setup();
    press("c", {}, trigger);
    expect(t.toggleCollapse).toHaveBeenCalledWith("l1", true);
    press("r", {}, trigger);
    expect(t.setRenamingListId).toHaveBeenCalledWith("l1");
    press("ArrowRight", { shiftKey: true, altKey: true }, trigger);
    expect(t.moveList).toHaveBeenCalledWith("l1", "right");
    dispose!();

    const u = setup({ notes: true });
    press("c", {}, trigger);
    expect(u.toggleCollapse).not.toHaveBeenCalled();
  });

  it("stays out of the way while typing or confirming", () => {
    document.body.innerHTML = `<input />`;
    const input = document.querySelector("input")!;
    const t = setup();
    press("f", {}, input);
    expect(t.toggleFilterBar).not.toHaveBeenCalled();
    dispose!();

    const u = setup({ confirm: true, help: true });
    press("Escape");
    press("f");
    expect(u.help.close).not.toHaveBeenCalled();
    expect(u.toggleFilterBar).not.toHaveBeenCalled();
  });
});
