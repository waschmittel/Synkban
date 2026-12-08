import { createContext, useContext } from "solid-js";
import { api, reportActionError } from "../shared/api";
import { createStoreResource } from "../shared/storeResource";
import type { Attachment, BoardDetail, Card, CreateCard, UpdateBoard, UpdateCard, UpdateLabel, UpdateList } from "../shared/types";
import {
  withAttachment,
  withBoard,
  withCard,
  withLabel,
  withLabelOrder,
  withList,
  withoutAttachment,
  withoutLabel,
  withoutList,
} from "./boardUpdates";

export type BoardStore = ReturnType<typeof createBoardStore>;

/// The open board (ADR-0039): one store, reconciled by `id`. Writes put the
/// server's response in place; only writes whose effects the response
/// doesn't carry reload, and a reload reconciles too (no DOM churn).
/// Write methods throw on failure, leaving the board as it was.
export function createBoardStore(boardId: () => string) {
  const { resource: board, refetch, apply, version } = createStoreResource<BoardDetail, string>(
    boardId,
    (id) => api.getBoard(id),
    (b, id) => b.id === id,
  );

  /// Refetches and waits; a failure surfaces via the resource (`board.error`).
  const reload = async () => {
    try {
      await refetch();
    } catch {
      /* board error surfaces via resource */
    }
  };

  /// Applies `fn` only while board `id` (the one written to) is still shown.
  const onBoard = (id: string, fn: (b: BoardDetail) => BoardDetail) => apply((b) => (b.id === id ? fn(b) : b));
  const setCard = (card: Card) => (apply((b) => withCard(b, card)), card);

  return {
    board,
    /// Bumped by every update (fetch or applied write).
    version,
    reload,
    setCard,
    createCard: async (listId: string, title: string, extra?: Omit<CreateCard, "title">) =>
      setCard(await api.createCard(listId, title, extra)),
    updateCard: async (id: string, data: UpdateCard) => setCard(await api.updateCard(id, data)),
    archiveCard: async (id: string) => setCard(await api.archiveCard(id)),
    createList: async (title: string) => {
      const list = await api.createList(boardId(), title);
      apply((b) => withList(b, list));
      return list;
    },
    updateList: async (id: string, data: UpdateList) => {
      const list = await api.updateList(id, data);
      apply((b) => withList(b, list));
      return list;
    },
    deleteList: async (id: string) => {
      await api.deleteList(id);
      apply((b) => withoutList(b, id));
    },
    updateBoard: async (data: UpdateBoard) => {
      const updated = await api.updateBoard(boardId(), data);
      apply((b) => withBoard(b, updated));
      return updated;
    },
    createLabel: async (name: string) => {
      const id = boardId();
      const label = await api.createLabel(id, name);
      onBoard(id, (b) => withLabel(b, label));
      return label;
    },
    /// A merge (`merge: true` onto another label's name) relabels cards —
    /// archived ones too — server-side: that one reloads.
    updateLabel: async (labelId: string, data: UpdateLabel) => {
      const label = await api.updateLabel(labelId, data);
      if (label.id !== labelId) return void (await reload());
      apply((b) => (b.labels.some((l) => l.id === labelId) ? withLabel(b, label) : b));
    },
    deleteLabel: async (labelId: string) => {
      await api.deleteLabel(labelId);
      apply((b) => withoutLabel(b, labelId));
    },
    reorderLabels: async (ids: string[]) => {
      const id = boardId();
      await api.reorderLabels(id, ids);
      onBoard(id, (b) => withLabelOrder(b, ids));
    },
    /// Attachments are written by `CardDetail` itself (they save at once, ADR-0004).
    attachmentAdded: (cardId: string, att: Attachment) => apply((b) => withAttachment(b, cardId, att)),
    attachmentRemoved: (cardId: string, attId: string) => apply((b) => withoutAttachment(b, cardId, attId)),
  };
}

/// Runs a write; a failure is reported (ADR-0026), not thrown.
export async function reported(op: () => Promise<unknown>, failure: string) {
  try {
    await op();
  } catch (err) {
    reportActionError(err, failure);
  }
}

const BoardStoreContext = createContext<BoardStore>();
export const BoardStoreProvider = BoardStoreContext.Provider;
/// The open board's store; undefined outside a board page.
export const useBoardStore = () => useContext(BoardStoreContext);
