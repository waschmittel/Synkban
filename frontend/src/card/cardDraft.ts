import { createEffect, onCleanup, type Accessor } from "solid-js";
import { api, onReconnect } from "../shared/api";
import type { DraftContent } from "../shared/types";

/// Debounce for writing (dirty) or dropping (clean) the draft.
export const DRAFT_DELAY_MS = 300;

interface Options {
  cardId: string;
  /// No board, no draft: a draft is reopened from its board.
  boardId?: string;
  base: Accessor<DraftContent>;
  current: Accessor<DraftContent>;
  dirty: Accessor<boolean>;
  /// The card was opened from a stored draft (so leaving clean drops it).
  restored: boolean;
}

/// Keeps the open card's unsaved edits as the crash draft while dirty, so
/// closing the app loses nothing (ADR-0024).
export function createCardDraft(o: Options): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stored = o.restored;
  let unmounted = false;

  const store = (keepalive = false) => {
    if (!o.boardId) return;
    api
      .saveDraft({ card_id: o.cardId, board_id: o.boardId, base: o.base(), draft: o.current(), saved_at: Date.now() }, keepalive)
      .then(() => {
        if (!unmounted) stored = true;
      })
      .catch(() => {});
  };
  const drop = () => {
    if (!stored) return;
    stored = false;
    api.deleteDraft(o.cardId).catch(() => {});
  };

  createEffect(() => {
    const d = o.dirty();
    o.current();
    o.base();
    clearTimeout(timer);
    timer = setTimeout(() => (d ? store() : drop()), DRAFT_DELAY_MS);
  });

  // Unloading: send the pending draft now. (No cleanup runs then, so the
  // draft survives; an in-app close below means it was saved or discarded.)
  const onPageHide = () => {
    if (!o.dirty()) return;
    clearTimeout(timer);
    store(true);
  };
  window.addEventListener("pagehide", onPageHide);
  const stopReconnect = onReconnect(() => {
    if (!unmounted && o.dirty()) store();
  });
  onCleanup(() => {
    unmounted = true;
    stopReconnect();
    window.removeEventListener("pagehide", onPageHide);
    clearTimeout(timer);
    drop();
  });
}
