import { isInUiOverlay, isTypingIn } from "../shared/boardInput";
import { focusAdjacentList, focusListEntry, resetPreferredRow } from "./listFocus";
import { adjacentList } from "./notesView";
import { registerShortcuts, type ShortcutDef } from "../shared/shortcutRouter";
import type { ListWithCards } from "../shared/types";
import type { CardArchive } from "./cardArchive";
import type { NotesSelection } from "./notesSelection";

/// What the board's keyboard shortcuts act on.
export interface BoardShortcutTarget {
  notes: NotesSelection;
  lists: () => ListWithCards[];
  archive: CardArchive;
  help: { isOpen: () => boolean; close: () => void; toggle: () => void };
  colorPicker: { isOpen: () => boolean; close: () => void };
  /// The card dialog (Kanban): open, and asked to close through its unsaved guard.
  card: { isOpen: () => boolean; requestClose: () => void };
  renamingListId: () => string | null;
  setRenamingListId: (id: string | null) => void;
  header: { renaming: () => boolean; setRenaming: (v: boolean) => void };
  drawer: { close: () => void; toggle: () => void };
  confirmOpen: () => boolean;
  toggleFilterBar: () => void;
  moveList: (listId: string, direction: "left" | "right") => void;
  toggleCollapse: (listId: string, collapsed: boolean) => void;
  cycleBoard: (dir: 1 | -1) => void;
  goHome: () => void;
}

/// An already-open form has no trigger to click (and may have lost focus
/// without closing), so the shortcut re-focuses its input instead.
function openOrFocusAdd(scope: Element | null | undefined) {
  const input = scope?.querySelector<HTMLElement>(".add-form input");
  if (input) {
    input.focus();
    return;
  }
  scope?.querySelector<HTMLElement>(".add-trigger")?.click();
}

const addList = () => openOrFocusAdd(document.querySelector(".add-list-wrapper"));

/// Into the list holding the focus, else the one with an open form, else the first.
const addCard = () =>
  openOrFocusAdd(
    document.activeElement?.closest(".list:not(.list--collapsed)") ??
      document.querySelector(".list:has(.add-form)") ??
      document.querySelector(".list:not(.list--collapsed)"),
  );

const focusedList = () => (document.activeElement as HTMLElement | null)?.closest?.(".list") as HTMLElement | null;

/// Plain arrows off a card (cards handle their own): into the lists, or along add triggers.
function navigateArrow(e: KeyboardEvent, t: BoardShortcutTarget) {
  const focused = document.activeElement as HTMLElement | null;
  const isCard = focused?.classList.contains("card");
  const isCardListTrigger =
    focused?.classList.contains("add-trigger") && !!focused.closest(".list") && !focused.closest(".add-list-wrapper");

  if (t.notes.active() && !isCard) {
    // One list on screen: the arrows start from the selected card, and
    // ←/→ on the add trigger switch tabs like they do on a card.
    e.preventDefault();
    if (isCardListTrigger && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
      const adj = adjacentList(t.lists(), t.notes.listId(), e.key === "ArrowLeft" ? -1 : 1);
      if (adj) t.notes.selectList(adj.id, true);
      return;
    }
    if (isCardListTrigger && e.key === "ArrowUp") {
      const cards = document.querySelectorAll<HTMLElement>(".notes-master .card");
      return cards[cards.length - 1]?.focus();
    }
    if (!isCardListTrigger) t.notes.focusMaster(t.notes.cardId());
  } else if (!isCard && !isCardListTrigger) {
    e.preventDefault();
    const lists = document.querySelectorAll(".list");
    if (e.key === "ArrowDown" || e.key === "ArrowRight") focusListEntry(lists[0]);
    else focusListEntry(lists[lists.length - 1], true);
  } else if (isCardListTrigger) {
    const currentList = focused!.closest(".list") as HTMLElement;
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      const adj = (e.key === "ArrowLeft"
        ? currentList.previousElementSibling
        : currentList.nextElementSibling) as HTMLElement | null;
      if (adj?.classList.contains("list")) focusAdjacentList(adj, null, e.key === "ArrowLeft");
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      resetPreferredRow();
      const cards = currentList.querySelectorAll<HTMLElement>(".card");
      cards[cards.length - 1]?.focus();
    }
  }
}

/// A handler that claims the key (`preventDefault`) and runs `fn`.
const claim = (fn: () => unknown) => (e: KeyboardEvent) => {
  e.preventDefault();
  fn();
};

/// Installs the board's document-level shortcuts (ADR-0008); returns their disposer.
export function registerBoardShortcuts(t: BoardShortcutTarget): () => void {
  const { notes } = t;
  const noMods = { ctrl: false, meta: false, alt: false } as const;

  // ESC handlers are ordered: first matching `canFire` wins. Stack matches
  // the visual layering — help overlay above archive, above color picker, etc.
  const escDefs: ShortcutDef[] = [
    { key: "Escape", canFire: t.help.isOpen, handler: t.help.close },
    { key: "Escape", canFire: t.archive.isOpen, handler: t.archive.close },
    { key: "Escape", canFire: t.colorPicker.isOpen, handler: t.colorPicker.close },
    // Fires when focus is outside the modal (e.g. on <body> after a dialog
    // closed). Ask CardDetail to close so its unsaved-changes guard runs —
    // closing directly here would discard dirty state without confirmation.
    { key: "Escape", canFire: t.card.isOpen, handler: t.card.requestClose },
    { key: "Escape", canFire: () => !!t.renamingListId(), handler: () => t.setRenamingListId(null) },
    { key: "Escape", canFire: t.header.renaming, handler: () => t.header.setRenaming(false) },
    // Notes: Esc from anywhere (pane background, title bar, …) brings the
    // keyboard back to the selected card — via the pane's guard, as Esc
    // inside it does. Already on a card: stay there.
    {
      key: "Escape",
      canFire: notes.active,
      handler: () => {
        t.drawer.close();
        if (document.activeElement?.closest(".notes-master .card")) return;
        notes.backToMaster();
      },
    },
    { key: "Escape", handler: () => t.drawer.close() },
  ];

  const arrowDefs: ShortcutDef[] = (["ArrowLeft", "ArrowRight"] as const).map((key) => ({
    // Shift+Alt+Left/Right: reorder list from focused add-trigger.
    // Card.tsx handles the same shortcut for focused cards (with stopPropagation).
    key, shift: true, alt: true,
    handler: (e) => {
      const list = focusedList();
      if (list) {
        e.preventDefault();
        t.moveList(list.dataset.listId!, key === "ArrowLeft" ? "left" : "right");
      }
    },
  }));

  const navDefs: ShortcutDef[] = (["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"] as const).map(
    (key) => ({ key, shift: false, alt: false, ctrl: false, meta: false, handler: (e) => navigateArrow(e, t) }),
  );

  // ',' / 'j' (prev) and '.' / 'k' (next): cycle boards in Home order (wraps).
  const cycleDefs: ShortcutDef[] = ([",", "j", ".", "k"] as const).map((key) => ({
    key, ctrl: false, shift: false, alt: false, meta: false,
    handler: claim(() => t.cycleBoard(key === "," || key === "j" ? -1 : 1)),
  }));

  return registerShortcuts(
    [
      ...escDefs,
      ...arrowDefs,
      { key: "?", ...noMods, handler: claim(t.help.toggle) },
      { key: "f", ...noMods, handler: claim(t.toggleFilterBar) },
      { key: "g", ...noMods, handler: claim(t.drawer.toggle) },
      { key: "l", ...noMods, handler: claim(addList) },
      { key: "n", ...noMods, handler: claim(addCard) },
      {
        // Collapse / expand the list holding the focus (board view only).
        key: "c", ...noMods,
        canFire: () => !notes.active(),
        handler: (e) => {
          const list = document.activeElement?.closest<HTMLElement>(".lists-container .list");
          if (!list) return;
          e.preventDefault();
          t.toggleCollapse(list.dataset.listId!, !list.classList.contains("list--collapsed"));
        },
      },
      {
        key: "e", ...noMods,
        canFire: () => !!(document.activeElement?.classList.contains("card")),
        handler: (e) => {
          e.preventDefault();
          const el = document.activeElement as HTMLElement;
          const card = notes.active() && t.lists().flatMap((l) => l.cards).find((c) => c.id === el.dataset.cardId);
          if (card) notes.selectCard(card, true);
          else el.click();
        },
      },
      {
        key: "r", ...noMods,
        handler: (e) => {
          const list = focusedList();
          if (list) {
            e.preventDefault();
            t.setRenamingListId(list.dataset.listId ?? null);
          }
        },
      },
      { key: "a", ...noMods, handler: claim(t.archive.toggle) },
      { key: "Backspace", ...noMods, handler: (e) => e.preventDefault() },
      { key: "b", ...noMods, handler: claim(t.goHome) },
      { key: "v", ...noMods, handler: claim(() => notes.switchMode(notes.active() ? "kanban" : "notes")) },
      ...cycleDefs,
      ...navDefs,
    ],
    // Confirm dialogs swallow ALL shortcuts as a global guard.
    { baseCanFire: (e) => !isTypingIn(e.target) && !isInUiOverlay(e.target) && !t.confirmOpen() },
  );
}
