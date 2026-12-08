// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createRoot } from "solid-js";
import { createStoreResource } from "../shared/storeResource";

vi.mock("@solidjs/router", () => ({ useBeforeLeave: vi.fn() }));

import { api } from "../shared/api";
import { resetBoardViews } from "./boardView";
import type { CardDetailControl } from "../components/CardDetail";
import type { FocusRestoration } from "./focusRestoration";
import type { BoardDetail, Card, ListWithCards } from "../shared/types";
import { createNotesSelection } from "./notesSelection";

const list = (id: string, cards: string[]): ListWithCards =>
  ({ id, cards: cards.map((c) => ({ id: c, list_id: id, title: c })) }) as unknown as ListWithCards;
const tick = () => new Promise((r) => setTimeout(r));

async function setup(initial: ListWithCards[]) {
  let lists = initial;
  const focus = { setLastFocused: vi.fn(), restore: vi.fn() } as unknown as FocusRestoration;
  const { notes, refetch, dispose } = createRoot((dispose) => {
    // The board store (ADR-0039): reloads update the lists in place.
    const { resource: board, refetch } = createStoreResource(
      () => "b",
      async () => structuredClone({ id: "b", lists } as BoardDetail),
    );
    const all = () => (board.error ? [] : board()?.lists ?? []);
    const notes = createNotesSelection({
      boardId: () => "b",
      board,
      lists: all,
      filteredLists: all,
      focus,
      page: () => undefined,
    });
    return { notes, refetch, dispose };
  });
  await tick();
  const reload = async (next: ListWithCards[]) => {
    lists = next;
    refetch();
    await tick();
  };
  return { notes, focus, reload, dispose };
}

const card = (notes: { paneCard: () => Card | undefined }) => notes.paneCard()?.id;

/// A pane with unsaved edits whose leave guard answers `leave`.
const dirtyPane = (leave: boolean) =>
  ({ dirty: () => true, confirmLeave: vi.fn().mockResolvedValue(leave) }) as unknown as CardDetailControl;

describe("createNotesSelection", () => {
  beforeEach(() => resetBoardViews());
  afterEach(() => vi.restoreAllMocks());

  it("enters Notes on the first list's first card, Kanban selects nothing", async () => {
    const { notes, dispose } = await setup([list("l1", ["a", "b"]), list("l2", ["c"])]);
    notes.startVisit("kanban");
    expect(notes.active()).toBe(false);
    expect(notes.cardId()).toBeNull();
    notes.startVisit("notes");
    expect(notes.active()).toBe(true);
    expect([notes.listId(), card(notes)]).toEqual(["l1", "a"]);
    dispose();
  });

  it("switching tabs comes back to the card last shown there", async () => {
    const { notes, focus, dispose } = await setup([list("l1", ["a", "b"]), list("l2", ["c"])]);
    notes.startVisit("notes");
    notes.onCardFocus({ id: "b", list_id: "l1" } as Card);
    expect(card(notes)).toBe("b");
    expect(focus.setLastFocused).toHaveBeenLastCalledWith("b");
    await notes.selectList("l2");
    expect([notes.listId(), card(notes)]).toEqual(["l2", "c"]);
    await notes.selectList("l1");
    expect(card(notes)).toBe("b");
    dispose();
  });

  it("follows refetches: a moved card pulls its tab, a vanished one is replaced", async () => {
    const { notes, reload, dispose } = await setup([list("l1", ["a", "b", "c"]), list("l2", [])]);
    notes.startVisit("notes");
    notes.onCardFocus({ id: "b", list_id: "l1" } as Card);
    await reload([list("l1", ["a", "c"]), list("l2", ["b"])]);
    expect([notes.listId(), card(notes)]).toEqual(["l2", "b"]);
    await reload([list("l1", ["a", "c"]), list("l2", [])]);
    expect([notes.listId(), card(notes)]).toEqual(["l2", undefined]);
    dispose();
  });

  it("keeps a vanished card with unsaved edits, marked removed", async () => {
    const { notes, reload, dispose } = await setup([list("l1", ["a", "b"])]);
    notes.startVisit("notes");
    notes.setPane(dirtyPane(false));
    await reload([list("l1", ["b"])]);
    expect(notes.cardId()).toBe("a");
    expect(notes.removed()).toBe(true);
    // The last seen version stays on screen.
    expect(card(notes)).toBe("a");
    dispose();
  });

  it("asks before leaving a dirty pane, and stays when refused", async () => {
    const { notes, dispose } = await setup([list("l1", ["a", "b"]), list("l2", ["c"])]);
    notes.startVisit("notes");
    const pane = dirtyPane(false);
    notes.setPane(pane);
    expect(notes.paneDirty()).toBe(true);
    // Focus alone doesn't switch a dirty pane.
    notes.onCardFocus({ id: "b", list_id: "l1" } as Card);
    expect(card(notes)).toBe("a");
    await notes.selectCard({ id: "b", list_id: "l1" } as Card, false);
    await notes.selectList("l2");
    expect(pane.confirmLeave).toHaveBeenCalledTimes(2);
    expect([notes.listId(), card(notes)]).toEqual(["l1", "a"]);

    notes.setPane(dirtyPane(true));
    await notes.selectCard({ id: "b", list_id: "l1" } as Card, false);
    expect(card(notes)).toBe("b");
    dispose();
  });

  it("switches mode, stores it, and hands the shown card to Kanban", async () => {
    const update = vi.spyOn(api, "updateBoard").mockResolvedValue({} as never);
    const { notes, focus, dispose } = await setup([list("l1", ["a"])]);
    notes.startVisit("kanban");
    await notes.switchMode("kanban");
    expect(update).not.toHaveBeenCalled();
    await notes.switchMode("notes");
    expect(notes.active()).toBe(true);
    expect(update).toHaveBeenLastCalledWith("b", { mode: "notes" });
    await notes.switchMode("kanban");
    expect(notes.active()).toBe(false);
    expect(focus.restore).toHaveBeenCalledWith("a");
    dispose();
  });

  it("restores a removed card into the active list", async () => {
    const restore = vi.spyOn(api, "restoreCard").mockResolvedValue({} as Card);
    const { notes, dispose } = await setup([list("l1", []), list("l2", ["x"])]);
    expect(await notes.restorePaneCard()).toBe(false);
    notes.startVisit("notes");
    await notes.selectList("l2");
    expect(await notes.restorePaneCard()).toBe(true);
    expect(restore).toHaveBeenCalledWith("x", "l2");
    dispose();
  });
});
