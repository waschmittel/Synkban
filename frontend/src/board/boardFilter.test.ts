import { describe, it, expect } from "vitest";
import { createRoot, createSignal } from "solid-js";
import type { ListWithCards } from "../shared/types";
import { createBoardFilter } from "./boardFilter";

const list = (id: string, cards: { id: string; title: string; label_ids?: string[] }[]) =>
  ({ id, cards: cards.map((c) => ({ label_ids: [], ...c })) }) as unknown as ListWithCards;

function setup() {
  const [lists, setLists] = createSignal([
    list("a", [{ id: "1", title: "Buy milk", label_ids: ["shop"] }, { id: "2", title: "Call Bob" }]),
    list("b", [{ id: "3", title: "Milk the cow" }]),
  ]);
  return createRoot((dispose) => ({ f: createBoardFilter(lists), setLists, dispose }));
}

const ids = (lists: ListWithCards[]) => lists.map((l) => l.cards.map((c) => c.id));

describe("createBoardFilter", () => {
  it("passes lists through untouched while nothing filters", () => {
    const { f, dispose } = setup();
    expect(f.isFiltering()).toBe(false);
    const a = f.filteredLists()[0];
    expect(f.filterList(a)).toBe(a);
    dispose();
  });

  it("filters by text and labels, and clears", () => {
    const { f, setLists, dispose } = setup();
    f.setText("milk");
    expect(f.isFiltering()).toBe(true);
    expect(ids(f.filteredLists())).toEqual([["1"], ["3"]]);
    f.toggleLabel("shop");
    expect(ids(f.filteredLists())).toEqual([["1"], []]);
    setLists([list("a", [{ id: "4", title: "milk", label_ids: ["shop"] }])]);
    expect(ids(f.filteredLists())).toEqual([["4"]]);
    f.toggleLabel("shop");
    expect(f.labelIds()).toEqual([]);
    f.clear();
    expect(f.isFiltering()).toBe(false);
    dispose();
  });

  it("round-trips its state for the board view memory", () => {
    const { f, dispose } = setup();
    f.toggleBar();
    f.setText("x");
    f.toggleLabel("shop");
    f.setDue("overdue");
    const state = f.state();
    expect(state).toEqual({ open: true, text: "x", labelIds: ["shop"], due: "overdue" });
    f.restore(null);
    expect(f.state()).toEqual({ open: false, text: "", labelIds: [], due: null });
    f.restore(state);
    expect(f.state()).toEqual(state);
    f.closeBar();
    expect(f.barOpen()).toBe(false);
    dispose();
  });
});
