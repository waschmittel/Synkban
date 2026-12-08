import { createSignal } from "solid-js";
import { api, errorMessage, reportActionError } from "../shared/api";
import type { Card, ListWithCards } from "../shared/types";

export type CardArchive = ReturnType<typeof createCardArchive>;

/// The panel of a board's archived cards (ADR-0006): load, restore, delete.
export function createCardArchive(o: {
  boardId: () => string;
  lists: () => ListWithCards[];
  onRestored: () => void;
}) {
  const [isOpen, setOpen] = createSignal(false);
  const [cards, setCards] = createSignal<Card[]>([]);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const drop = (cardId: string) => setCards((prev) => prev.filter((c) => c.id !== cardId));

  const open = async () => {
    setError(null);
    setLoading(true);
    setOpen(true);
    try {
      setCards(await api.getArchivedCards(o.boardId()));
    } catch (err) {
      setError(errorMessage(err, "Could not load archived cards."));
    } finally {
      setLoading(false);
    }
  };
  const close = () => setOpen(false);

  const restore = async (cardId: string) => {
    const card = cards().find((c) => c.id === cardId);
    const lists = o.lists();
    // Only orphaned cards (original list gone) need a target list;
    // sending list_id for in-place cards would move them.
    const orphaned = !lists.some((l) => l.id === card?.list_id);
    if (orphaned && lists.length === 0) {
      const msg = "Cannot restore: this board has no lists. Create a list first.";
      setError(msg);
      reportActionError(new Error(msg));
      return;
    }
    try {
      setError(null);
      await api.restoreCard(cardId, orphaned ? lists[0].id : undefined);
    } catch (err) {
      setError(`Restore failed: ${errorMessage(err)}`);
      reportActionError(err, "Restore failed");
      return;
    }
    drop(cardId);
    o.onRestored();
  };

  const remove = async (cardId: string) => {
    try {
      setError(null);
      await api.deleteCard(cardId);
      drop(cardId);
    } catch (err) {
      setError(`Delete failed: ${errorMessage(err)}`);
      reportActionError(err, "Delete failed");
    }
  };

  return {
    isOpen,
    cards,
    loading,
    error,
    open,
    close,
    toggle: () => (isOpen() ? close() : open()),
    restore,
    remove,
  };
}
