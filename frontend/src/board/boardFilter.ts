import { batch, createMemo, createSignal } from "solid-js";
import type { BoardFilter } from "./boardView";
import { cardMatchesFilter, type DueFilter } from "./filter";
import type { ListWithCards } from "../shared/types";

export type BoardFilterState = ReturnType<typeof createBoardFilter>;

/// The board's card filter (text, labels, due) and whether its bar is open.
export function createBoardFilter(lists: () => ListWithCards[]) {
  const [barOpen, setBarOpen] = createSignal(false);
  const [text, setText] = createSignal("");
  const [labelIds, setLabelIds] = createSignal<string[]>([]);
  const [due, setDue] = createSignal<DueFilter>(null);

  const isFiltering = () => !!text() || labelIds().length > 0 || !!due();
  /// `list` with only its matching cards; itself while nothing filters.
  const filterList = (list: ListWithCards) =>
    isFiltering()
      ? { ...list, cards: list.cards.filter((c) => cardMatchesFilter(c, text(), labelIds(), due())) }
      : list;

  return {
    barOpen,
    toggleBar: () => setBarOpen((v) => !v),
    closeBar: () => setBarOpen(false),
    text,
    setText,
    labelIds,
    toggleLabel: (id: string) =>
      setLabelIds((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id])),
    due,
    setDue,
    clear: () => {
      setText("");
      setLabelIds([]);
      setDue(null);
    },
    isFiltering,
    filterList,
    filteredLists: createMemo(() => lists().map((l) => filterList(l))),
    /// For the board view memory (ADR-0021).
    state: (): BoardFilter => ({ open: barOpen(), text: text(), labelIds: labelIds(), due: due() }),
    restore: (f: BoardFilter | null) =>
      batch(() => {
        setBarOpen(f?.open ?? false);
        setText(f?.text ?? "");
        setLabelIds(f?.labelIds ?? []);
        setDue(f?.due ?? null);
      }),
  };
}
