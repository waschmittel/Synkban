import { createSignal, type Accessor } from "solid-js";
import { isTypingIn } from "../shared/boardInput";

/// Keeps a card focused across board updates (ADR-0010). The board store
/// patches the DOM synchronously (ADR-0039), so callers focus right after a
/// write is applied; only nodes the update moved or re-created lose focus
/// (a card moved within a list or to another one, a list moved, a new card).
export interface FocusRestoration {
  /// Card the user most recently interacted with. Read by board-area click
  /// handlers that want to re-focus the last card after clicking empty space.
  lastFocused: Accessor<string | null>;
  setLastFocused: (cardId: string | null) => void;
  /// Focus `cardId` now and once more next frame (a node mounted late).
  /// Call after the update is applied. Typing wins.
  restore: (cardId: string) => void;
  /// Runs `update` (a refetch, a list move); if it took the focused card's
  /// node away (focus fell to `<body>`), focuses that card again.
  keep: (update: () => Promise<unknown> | unknown) => Promise<void>;
}

function focusCard(selector: (cardId: string) => string, cardId: string) {
  (document.querySelector(selector(cardId)) as HTMLElement | null)?.focus();
}

const focusLost = () => !document.activeElement || document.activeElement === document.body;

export function createFocusRestoration(
  selector: (cardId: string) => string = (id) => `[data-card-id="${id}"]`,
): FocusRestoration {
  const [lastFocused, setLastFocused] = createSignal<string | null>(null);

  const restore = (cardId: string) => {
    // A create/save round-trip can land long after the user moved on to typing
    // the next title. Pulling the caret out of a field mid-word is worse than
    // leaving the new card unfocused, so the typist wins.
    if (isTypingIn(document.activeElement)) return;
    // Synchronously first: deferring all of it leaves a frame on <body>, long
    // enough to swallow a fast follow-up keypress (a second Shift+Arrow lands
    // nowhere and the card doesn't move).
    focusCard(selector, cardId);
    requestAnimationFrame(() => focusCard(selector, cardId));
  };

  const keep = async (update: () => Promise<unknown> | unknown) => {
    const cardId = (document.activeElement as HTMLElement | null)?.dataset?.cardId;
    await update();
    if (cardId && focusLost()) restore(cardId);
  };

  return { lastFocused, setLastFocused, restore, keep };
}
