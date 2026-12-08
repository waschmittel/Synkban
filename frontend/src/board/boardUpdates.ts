import { stripImageRefs } from "../card/imageRefs";
import type { Attachment, Board, BoardDetail, Card, Label, List, ListWithCards } from "../shared/types";

// Pure: each returns a new `BoardDetail` that shares every untouched row (or
// `b` itself when nothing applies), for the board store to `reconcile` (ADR-0039).

/// Stable, like the server's sort: equal positions keep their order.
const byPosition = <T extends { position: number }>(xs: T[]) => [...xs].sort((a, b) => a.position - b.position);

function mapLists(b: BoardDetail, f: (l: ListWithCards) => ListWithCards): BoardDetail {
  let changed = false;
  const lists = b.lists.map((l) => {
    const next = f(l);
    changed ||= next !== l;
    return next;
  });
  return changed ? { ...b, lists } : b;
}

function mapCard(b: BoardDetail, id: string, f: (c: Card) => Card): BoardDetail {
  return mapLists(b, (l) =>
    l.cards.some((c) => c.id === id) ? { ...l, cards: l.cards.map((c) => (c.id === id ? f(c) : c)) } : l,
  );
}

export function withoutCard(b: BoardDetail, id: string): BoardDetail {
  return mapLists(b, (l) => (l.cards.some((c) => c.id === id) ? { ...l, cards: l.cards.filter((c) => c.id !== id) } : l));
}

/// A card as the server returned it: replaced, moved into its list at its
/// position, or gone when archived (or in a list this board lacks).
export function withCard(b: BoardDetail, card: Card): BoardDetail {
  if (card.archived || !b.lists.some((l) => l.id === card.list_id)) return withoutCard(b, card.id);
  return mapLists(b, (l) => {
    const has = l.cards.some((c) => c.id === card.id);
    if (l.id !== card.list_id) return has ? { ...l, cards: l.cards.filter((c) => c.id !== card.id) } : l;
    const cards = has ? l.cards.map((c) => (c.id === card.id ? card : c)) : [...l.cards, card];
    return { ...l, cards: byPosition(cards) };
  });
}

/// A list as the server returned it (no cards): its fields, its cards kept.
export function withList(b: BoardDetail, list: List): BoardDetail {
  if (list.board_id !== b.id) return b;
  const old = b.lists.find((l) => l.id === list.id);
  const next: ListWithCards = { ...list, cards: old?.cards ?? [] };
  return { ...b, lists: byPosition(old ? b.lists.map((l) => (l.id === list.id ? next : l)) : [...b.lists, next]) };
}

/// The server archives a deleted list's cards: they leave the board with it.
export function withoutList(b: BoardDetail, id: string): BoardDetail {
  return b.lists.some((l) => l.id === id) ? { ...b, lists: b.lists.filter((l) => l.id !== id) } : b;
}

/// Replaced, or appended (a create; the server may return an existing same-named one).
export function withLabel(b: BoardDetail, label: Label): BoardDetail {
  const has = b.labels.some((l) => l.id === label.id);
  return { ...b, labels: has ? b.labels.map((l) => (l.id === label.id ? label : l)) : [...b.labels, label] };
}

/// Cards keep the id; they render only labels the board has.
export function withoutLabel(b: BoardDetail, id: string): BoardDetail {
  return b.labels.some((l) => l.id === id) ? { ...b, labels: b.labels.filter((l) => l.id !== id) } : b;
}

/// As the server orders: listed ids first, the rest keep their order at the end.
export function withLabelOrder(b: BoardDetail, ids: string[]): BoardDetail {
  const rank = (id: string) => {
    const i = ids.indexOf(id);
    return i < 0 ? ids.length : i;
  };
  return { ...b, labels: [...b.labels].sort((x, y) => rank(x.id) - rank(y.id)) };
}

/// The board's own fields from a `PUT /api/boards/:id` response.
export function withBoard(b: BoardDetail, board: Board): BoardDetail {
  return board.id === b.id ? { ...b, title: board.title, color: board.color, mode: board.mode } : b;
}

export function withAttachment(b: BoardDetail, cardId: string, att: Attachment): BoardDetail {
  return mapCard(b, cardId, (c) => ({ ...c, attachments: [...(c.attachments ?? []).filter((a) => a.id !== att.id), att] }));
}

/// The server also drops the attachment's inline references from the description.
export function withoutAttachment(b: BoardDetail, cardId: string, attId: string): BoardDetail {
  return mapCard(b, cardId, (c) => ({
    ...c,
    description: stripImageRefs(c.description, attId),
    attachments: (c.attachments ?? []).filter((a) => a.id !== attId),
  }));
}
