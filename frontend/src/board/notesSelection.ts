import { batch, createEffect, createMemo, createSignal, onCleanup, untrack, type Resource } from "solid-js";
import { useBeforeLeave } from "@solidjs/router";
import { api, reportActionError } from "../shared/api";
import type { BoardDetail, BoardMode, Card, ListWithCards } from "../shared/types";
import type { CardDetailControl } from "../components/CardDetail";
import type { FocusRestoration } from "./focusRestoration";
import { listOfCard, pickCard, resolveSelection } from "./notesView";
import { lastFocusedCard, notesCardFor, rememberNotesCard } from "./boardView";

export type NotesSelection = ReturnType<typeof createNotesSelection>;

/// The board's mode and, in Notes mode (ADR-0022), the active tab, the card
/// the pane shows and the guards around the pane's unsaved edits.
export function createNotesSelection(o: {
  boardId: () => string;
  board: Resource<BoardDetail>;
  /// All lists, and the same filtered (what the master shows).
  lists: () => ListWithCards[];
  filteredLists: () => ListWithCards[];
  focus: FocusRestoration;
  /// Focused when the master has nothing focusable.
  page: () => HTMLElement | undefined;
}) {
  // Applied from board.json once per visit (not on polls, so a toggle on
  // another device can't flip the screen mid-edit); toggling writes it back.
  const [mode, setMode] = createSignal<BoardMode>("kanban");
  const active = () => mode() === "notes";
  const [listId, setListId] = createSignal<string | null>(null);
  const [cardId, setCardId] = createSignal<string | null>(null);
  const [removed, setRemoved] = createSignal(false);
  let index = 0; // of the selected card, picks a replacement when it vanishes
  let lastPaneCard: Card | undefined;
  let pane: CardDetailControl | undefined;

  const paneCard = createMemo(() => {
    const id = cardId();
    if (!id) return undefined;
    const card = o.lists().flatMap((l) => l.cards).find((c) => c.id === id);
    if (card) lastPaneCard = card;
    return card ?? (lastPaneCard?.id === id ? lastPaneCard : undefined);
  });
  const paneDirty = () => active() && !!paneCard() && !!pane?.dirty();
  /// True when leaving the pane's card is fine (clean, saved or discarded).
  const confirmLeave = async () => !paneDirty() || (await pane!.confirmLeave());

  const focusMaster = (id: string | null) => {
    const q = (sel: string) => document.querySelector<HTMLElement>(`.notes-master ${sel}`);
    ((id && q(`.card[data-card-id="${id}"]`)) || q(".card") || q(".add-trigger") || o.page())?.focus();
  };

  const select = (nextListId: string | null, nextCardId: string | null) => {
    batch(() => {
      setListId(nextListId);
      setCardId(nextCardId);
      setRemoved(false);
    });
    const list = o.lists().find((l) => l.id === nextListId);
    index = Math.max(0, list?.cards.findIndex((c) => c.id === nextCardId) ?? 0);
    if (nextListId) rememberNotesCard(o.boardId(), nextListId, nextCardId);
    if (nextCardId) o.focus.setLastFocused(nextCardId);
  };

  /// Entering Notes: the card focused on the board (either mode) wins, then
  /// the first list with its last shown card.
  const enter = () => {
    const lists = o.lists();
    const focused = lastFocusedCard(o.boardId());
    const holder = listOfCard(lists, focused);
    const list = holder ?? lists[0];
    select(list?.id ?? null, holder ? focused : pickCard(list, list && notesCardFor(o.boardId(), list.id)));
  };

  /// A new visit: the board's stored mode, nothing selected yet.
  const startVisit = (stored: BoardMode) => {
    batch(() => {
      setMode(stored);
      setCardId(null);
      setListId(null);
      setRemoved(false);
    });
    if (active()) enter();
  };

  const switchMode = async (next: BoardMode) => {
    const b = o.board();
    if (!b || next === mode() || !(await confirmLeave())) return;
    const shown = cardId();
    setMode(next);
    if (next === "notes") {
      enter();
      requestAnimationFrame(() => focusMaster(cardId()));
    } else if (shown) o.focus.restore(shown);
    api.updateBoard(b.id, { mode: next }).catch((err) => reportActionError(err, "Could not save view mode"));
  };

  /// Enter (`focusDescription`) goes on to the description; a click keeps the
  /// focus on the card, so the arrows go on working.
  const selectCard = async (card: Card, focusDescription: boolean) => {
    if (card.id !== cardId()) {
      if (!(await confirmLeave())) return focusMaster(cardId());
      select(card.list_id, card.id);
    }
    // Synchronously: keys typed right after Enter must land in the editor.
    // (The pane for a new card mounts within `select`.)
    if (focusDescription) pane?.focusDescription();
    else focusMaster(card.id);
  };

  /// Clean pane: focusing a card (arrows, Tab) shows it. Dirty: focus just
  /// moves; Enter/click asks first.
  const onCardFocus = (card: Card) => {
    if (card.id !== cardId() && !paneDirty()) select(card.list_id, card.id);
  };

  const selectList = async (id: string, focusCard = false) => {
    if (id !== listId()) {
      const list = o.filteredLists().find((l) => l.id === id);
      const next = pickCard(list, notesCardFor(o.boardId(), id));
      if (next !== cardId() && !(await confirmLeave())) return focusMaster(cardId());
      select(id, next);
    }
    // Synchronously (Solid has patched the DOM): a fast next key must find the
    // focus on the new list, not on <body>. The rAF covers a late mount (and
    // leaves alone a focus the user has moved on meanwhile).
    if (focusCard) {
      focusMaster(cardId());
      requestAnimationFrame(() => document.activeElement === document.body && focusMaster(cardId()));
    }
  };

  /// Crash draft (ADR-0024): shows `card` in a freshly mounted pane, which
  /// reads the draft at mount.
  const reopen = async (card: Card) => {
    // Already shown (remembered card): remount the pane to start from the draft.
    if (cardId() === card.id) {
      select(card.list_id, null);
      await Promise.resolve();
    }
    select(card.list_id, card.id);
    focusMaster(card.id);
  };

  /// Back to the selected card, through the pane's guard when it shows one.
  const backToMaster = () => {
    if (paneCard() && pane) pane.leave();
    else focusMaster(cardId());
  };

  /// Brings back a card archived elsewhere, into the active list.
  const restorePaneCard = async () => {
    const id = cardId();
    if (!id) return false;
    try {
      await api.restoreCard(id, listId() ?? undefined);
      return true;
    } catch (err) {
      reportActionError(err, "Restore failed");
      return false;
    }
  };

  // Keep the selection valid across updates (moves, archives, deletions,
  // other devices): see `resolveSelection`. The board is a store updated in
  // place (ADR-0039), so track what the selection depends on — which cards
  // are in which list, in what order — not just the board object.
  createEffect(() => {
    if (!active() || o.board.error) return;
    const b = o.board();
    if (!b || b.id !== o.boardId()) return;
    for (const l of b.lists) {
      void l.id;
      for (const c of l.cards) void c.id;
    }
    untrack(() => {
      const sel = resolveSelection(b.lists, { listId: listId(), cardId: cardId(), index }, paneDirty());
      if (sel.removed) setRemoved(true);
      else if (sel.listId !== listId() || sel.cardId !== cardId() || removed()) select(sel.listId, sel.cardId);
      else index = Math.max(0, b.lists.find((l) => l.id === sel.listId)?.cards.findIndex((c) => c.id === sel.cardId) ?? 0);
    });
  });

  // Unsaved pane edits survive neither navigation (dock, `,`/`.`, `b`) nor
  // closing the window without asking.
  useBeforeLeave((e) => {
    if (e.defaultPrevented || !paneDirty()) return;
    e.preventDefault();
    pane!.confirmLeave().then((ok) => ok && e.retry(true));
  });
  const onBeforeUnload = (e: BeforeUnloadEvent) => {
    if (paneDirty()) e.preventDefault();
  };
  window.addEventListener("beforeunload", onBeforeUnload);
  onCleanup(() => window.removeEventListener("beforeunload", onBeforeUnload));

  return {
    active,
    listId,
    cardId,
    removed,
    paneCard,
    paneDirty,
    confirmLeave,
    setPane: (c: CardDetailControl) => (pane = c),
    focusMaster,
    startVisit,
    switchMode,
    selectCard,
    onCardFocus,
    selectList,
    reopen,
    backToMaster,
    restorePaneCard,
  };
}
