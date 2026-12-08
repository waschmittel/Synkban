import type { Resource } from "solid-js";
import { api } from "../shared/api";
import { draftCard } from "../card/cardContent";
import type { BoardDetail, Card, Draft } from "../shared/types";

/// Crash safety (ADR-0024): the one draft of this board reopens its card,
/// if nobody changed the card since; otherwise it's dropped. The CardDetail
/// it opens takes it once, at mount.
export function createCrashDraft(o: {
  board: Resource<BoardDetail>;
  boardId: () => string;
  /// A card is already open: it wins over the draft (which stays stored).
  busy: () => boolean;
  /// Opens `card`; its CardDetail then calls `take`.
  open: (card: Card) => unknown;
}) {
  let pending: Draft | null = null;

  const take = (cardId: string) => {
    const d = pending?.card_id === cardId ? pending : undefined;
    if (d) pending = null;
    return d;
  };

  /// On entering board `id`.
  const reopen = async (id: string) => {
    let draft: Draft | null;
    try {
      draft = await api.getDraft();
    } catch {
      return;
    }
    const b = o.board();
    if (!draft || draft.board_id !== id || !b || b.id !== id || o.boardId() !== id) return;
    const card = draftCard(draft, b.lists.flatMap((l) => l.cards));
    if (!card) return void api.deleteDraft(draft.card_id).catch(() => {});
    if (o.busy()) return;
    pending = draft;
    await o.open(card);
  };

  return { take, reopen };
}
