import { createResource, createSignal, createEffect, For, Show, onMount, onCleanup } from "solid-js";
import { useParams, useNavigate } from "@solidjs/router";
import { api, clearActionError, reportActionError } from "../shared/api";
import type { BoardDetail, Card as CardType, ChecklistItem } from "../shared/types";
import List from "../components/List";
import AddForm from "../components/AddForm";
import CardDetail from "../components/CardDetail";
import NotesView from "../components/NotesView";
import type { SideKey } from "../components/Card";
import ShortcutHelp, { helpContextOf, type HelpContext } from "../components/ShortcutHelp";
import LabelDrawer from "../components/LabelDrawer";
import ArchivePanel from "../components/ArchivePanel";
import NetworkBanner from "../components/NetworkBanner";
import WarningBanner from "../components/WarningBanner";
import { renderTitle } from "../components/Card";
import FilterBar from "../components/FilterBar";
import { BoardToolControls, BoardViewControls } from "../components/BoardHeaderControls";
import BoardLoadError from "../components/BoardLoadError";
import BoardDock from "../components/BoardDock";
import { createConfirm } from "../shared/confirm";
import { useBoardHeader } from "../BoardHeaderContext";
import { useLabelDrawer } from "../LabelDrawerContext";
import { crossListInsertPosition, listDropPosition, moveToBottom } from "../board/positions";
import { adjacentList } from "../board/notesView";
import { parseQuickAdd } from "../board/quickAdd";
import { isHorizontalNavigation, resetPreferredRow } from "../board/listFocus";
import { recordLastBoard } from "../shared/settings";
import { createFocusRestoration } from "../board/focusRestoration";
import {
  trackBoardView,
  restoreBoardView,
  restoreBoardScroll,
  recordBoardFilter,
  rememberedFilter,
  forgetBoardViews,
} from "../board/boardView";
import { startChangePoller } from "../shared/changePoller";
import { DEFAULT_BOARD_COLOR } from "../shared/colorContrast";
import { keepOnNetworkError } from "../shared/networkTolerant";
import { createBoardCycling } from "../board/boardCycling";
import { createBoardFilter } from "../board/boardFilter";
import { createCardArchive } from "../board/cardArchive";
import { createNotesSelection } from "../board/notesSelection";
import { createCrashDraft } from "../board/crashDraft";
import { createLabelActions } from "../board/labelActions";
import { boardWrites } from "../board/boardWrites";
import { registerBoardShortcuts } from "../board/boardShortcuts";
import { listDrop, onListDragOver } from "../board/listDrag";
import { neighborCardId } from "../board/neighborCard";

const paintBoardColor = (color: string) => document.documentElement.style.setProperty("--board-color", color);

type SaveCard = (
  id: string,
  title: string,
  description: string,
  labelIds: string[],
  dueDate: string | null,
  checklist: ChecklistItem[],
) => Promise<void>;

export default function BoardPage() {
  const params = useParams<{ id: string }>();
  const navigate = useNavigate();
  const header = useBoardHeader();
  const drawer = useLabelDrawer();
  let pageEl!: HTMLDivElement;

  const [board, { refetch }] = createResource<BoardDetail, string>(
    () => params.id,
    keepOnNetworkError((id) => api.getBoard(id), (b, id) => b.id === id),
  );
  const allLists = () => (board.error ? [] : board()?.lists ?? []);
  const { write, reload } = boardWrites(refetch);
  const focus = createFocusRestoration(board);
  const confirm = createConfirm();
  const boards = createBoardCycling(() => params.id, (id) => navigate(`/board/${id}`));

  const [selectedCard, setSelectedCard] = createSignal<CardType | null>(null);
  const [warnings, setWarnings] = createSignal<string[]>([]);
  const refreshWarnings = () =>
    api.getWarnings().then((r) => setWarnings(r.warnings)).catch(() => {});
  const [showHelp, setShowHelp] = createSignal(false);
  const [helpContext, setHelpContext] = createSignal<HelpContext>("board");
  const toggleHelp = () => {
    if (!showHelp()) setHelpContext(helpContextOf(document.activeElement, notes.active()));
    setShowHelp((v) => !v);
  };
  const [showColorPicker, setShowColorPicker] = createSignal(false);
  const [renamingListId, setRenamingListId] = createSignal<string | null>(null);

  const filter = createBoardFilter(allLists);
  const archive = createCardArchive({
    boardId: () => params.id,
    lists: () => board()?.lists ?? [],
    onRestored: () => refetch(),
  });
  const notes = createNotesSelection({
    boardId: () => params.id,
    board,
    lists: allLists,
    filteredLists: filter.filteredLists,
    focus,
    page: () => pageEl,
  });
  const labels = createLabelActions({
    boardId: () => params.id,
    labels: () => board()?.labels ?? [],
    lists: allLists,
    refetch,
    confirm,
  });

  const retryBoard = () => {
    clearActionError();
    focus.capturePending();
    refetch();
    boards.refetch();
    refreshWarnings();
  };

  createEffect(() => {
    // Reading an errored resource throws; bail out before touching board().
    paintBoardColor((board.error ? undefined : board()?.color) ?? DEFAULT_BOARD_COLOR);
  });

  createEffect(() => {
    const b = board.error ? undefined : board();
    header.setTitle(b && b.id === params.id ? b.title : "");
  });

  // Remember each board's active card and scroll offsets while switching
  // boards (ADR-0021). `shownId` is the board whose DOM is rendered: the
  // resource keeps the old board on screen until the new one has loaded.
  const shownId = () => (board.error ? undefined : board()?.id);
  // `restoredFor` is the board the view signals (filter) currently belong to.
  let restoredFor: string | undefined;
  let restoring = false;
  const drafts = createCrashDraft({
    board,
    boardId: () => params.id,
    busy: () => !!selectedCard() || notes.paneDirty(),
    open: (card) => (notes.active() ? notes.reopen(card) : openCard(card)),
  });
  createEffect(() => {
    const id = shownId();
    if (!id || id !== params.id) return;
    if (id === restoredFor) {
      // Refetch (card dialog closed, poll): new list nodes start scrolled to top.
      restoreBoardScroll(pageEl, id);
      return;
    }
    restoredFor = id;
    const b = board();
    notes.startVisit(b?.mode ?? "kanban");
    drafts.reopen(id);
    const f = rememberedFilter(id, b?.labels.map((l) => l.id) ?? []);
    restoring = true;
    filter.restore(f);
    // After the filtered lists have rendered, so offsets aren't clamped.
    queueMicrotask(() => {
      restoring = false;
      if (shownId() === id && params.id === id) restoreBoardView(pageEl, id);
    });
  });
  createEffect(() => {
    const f = filter.state();
    if (restoredFor) recordBoardFilter(restoredFor, f);
  });
  // Forget views of boards that are gone.
  createEffect(() => {
    const list = boards.all.error ? undefined : boards.all();
    if (list) forgetBoardViews(list.map((b) => b.id));
  });

  // Remember the last board that actually loaded, for the "open last used
  // board on startup" preference. Stale ids (deleted/archived boards) are
  // filtered out server-side by GET /api/settings, so no clearing here.
  createEffect(() => {
    if (board.error) return;
    if (board()) recordLastBoard(params.id);
  });

  onMount(() => {
    clearActionError();
    const stopTracking = trackBoardView(pageEl, shownId);
    header.setIsOnBoard(true);
    const loadedBoard = () => (board.error ? undefined : board());
    header.setControls({
      left: () => (
        <Show when={loadedBoard()}>
          <BoardViewControls
            notes={notes.active()}
            filterActive={filter.barOpen() || filter.isFiltering()}
            onSwitchMode={notes.switchMode}
            onToggleFilter={filter.toggleBar}
          />
        </Show>
      ),
      right: () => (
        <Show when={loadedBoard()}>
          {(b) => (
            <BoardToolControls
              color={b().color}
              colorPickerOpen={showColorPicker()}
              onOpenArchive={archive.open}
              onToggleColorPicker={() => setShowColorPicker((v) => !v)}
              onSelectColor={setBoardColor}
              onPreviewColor={paintBoardColor}
            />
          )}
        </Show>
      ),
    });
    refreshWarnings();

    // Watch only this board's mtime so quiet boards don't trigger refetch when
    // another board changes. Falls back to the global mtime if the server
    // doesn't (yet) provide the per-board map.
    const stopPoller = startChangePoller({
      select: (r) => r.boards?.[params.id] ?? r.mtime,
      onChange: () => {
        focus.capturePending();
        refetch();
        if (boards.all.error || !boards.all()) boards.refetch();
        refreshWarnings();
      },
    });

    const disposeShortcuts = registerBoardShortcuts({
      notes,
      lists: allLists,
      archive,
      help: { isOpen: showHelp, close: () => setShowHelp(false), toggle: toggleHelp },
      colorPicker: { isOpen: showColorPicker, close: () => setShowColorPicker(false) },
      cardOpen: () => !!selectedCard(),
      renamingListId,
      setRenamingListId,
      header,
      drawer,
      confirmOpen: confirm.isOpen,
      toggleFilterBar: filter.toggleBar,
      moveList: moveListByKey,
      toggleCollapse,
      cycleBoard: boards.cycle,
      goHome: () => navigate("/"),
    });

    const handleToggleShortcuts = () => toggleHelp();
    const handleCommitRename = () => commitRename();
    const handleDocClick = (e: MouseEvent) => {
      if (showColorPicker() && !(e.target as HTMLElement | null)?.closest(".board-color-area")) {
        setShowColorPicker(false);
      }
    };
    const handleFocusIn = () => {
      if (!isHorizontalNavigation()) resetPreferredRow();
    };

    document.addEventListener("toggle-shortcuts", handleToggleShortcuts as EventListener);
    document.addEventListener("commit-board-rename", handleCommitRename as EventListener);
    document.addEventListener("click", handleDocClick);
    document.addEventListener("focusin", handleFocusIn);

    onCleanup(() => {
      header.setIsOnBoard(false);
      header.setTitle("");
      header.setRenaming(false);
      header.setControls(null);
      drawer.close();
      stopPoller();
      stopTracking();
      disposeShortcuts();
      document.removeEventListener("toggle-shortcuts", handleToggleShortcuts as EventListener);
      document.removeEventListener("commit-board-rename", handleCommitRename as EventListener);
      document.removeEventListener("click", handleDocClick);
      document.removeEventListener("focusin", handleFocusIn);
      resetPreferredRow();
      paintBoardColor(DEFAULT_BOARD_COLOR);
    });
  });

  const commitRename = async () => {
    if (!header.renaming()) return;
    const name = header.renameValue().trim();
    const b = board();
    header.setRenaming(false);
    if (name && b && name !== b.title) {
      try {
        await api.updateBoard(b.id, { title: name });
        refetch();
        boards.refetch();
      } catch (err) {
        reportActionError(err, "Could not rename board");
      }
    }
  };

  const setBoardColor = async (color: string | null) => {
    const b = board();
    if (!b) return;
    try {
      await api.updateBoard(b.id, { color });
      refetch();
      boards.refetch();
      setShowColorPicker(false);
    } catch (err) {
      paintBoardColor(b.color ?? DEFAULT_BOARD_COLOR);
      reportActionError(err, "Could not change board color");
    }
  };

  const addList = async (title: string) => {
    try {
      const list = await api.createList(params.id, title);
      await reload();
      if (notes.active()) notes.selectList(list.id);
    } catch (err) {
      reportActionError(err, "Could not add list");
      throw err;
    }
  };

  /// `refocus` (Notes, Enter in the tab): the keyboard goes back to the selected
  /// card, and stays there across the refetch.
  const renameList = async (listId: string, title: string, refocus = false) => {
    setRenamingListId(null);
    if (refocus) requestAnimationFrame(() => notes.focusMaster(notes.cardId()));
    const list = board()?.lists.find((l) => l.id === listId);
    const trimmed = title.trim();
    if (!list || !trimmed || trimmed === list.title) return;
    try {
      await api.updateList(listId, { title: trimmed });
      const cardId = notes.cardId();
      if (refocus && cardId && document.activeElement?.closest(".notes-master")) focus.preserve(cardId);
      refetch();
    } catch (err) {
      reportActionError(err, "Could not rename list");
    }
  };

  const moveList = (listId: string, position: number) =>
    write(() => api.updateList(listId, { position }), "Could not move list");

  // From the data, not the DOM: in Notes mode only one list is rendered.
  const moveListByKey = (listId: string, direction: "left" | "right") => {
    const lists = allLists();
    const idx = lists.findIndex((l) => l.id === listId);
    if (idx < 0) return;
    if (direction === "left" && idx <= 0) return;
    if (direction === "right" && idx >= lists.length - 1) return;
    const otherPositions = lists.filter((_, i) => i !== idx).map((l) => l.position);
    const insertAt = direction === "left" ? idx - 1 : idx + 1;
    moveList(listId, listDropPosition(otherPositions, insertAt));
  };

  const dropList = (e: DragEvent) => {
    const drop = listDrop(e);
    if (drop) moveList(drop.listId, drop.position);
  };

  /// Board view: a list as a narrow strip. Focus stays on the toggled list.
  const toggleCollapse = async (listId: string, collapsed: boolean) => {
    try {
      await api.updateList(listId, { collapsed });
      await reload();
      requestAnimationFrame(() => {
        const list = document.querySelector(`.lists-container .list[data-list-id="${listId}"]`);
        list?.querySelector<HTMLElement>(collapsed ? ".list-expand" : ".list-title")?.focus();
      });
    } catch (err) {
      reportActionError(err, "Could not update list");
    }
  };

  const deleteList = async (listId: string) => {
    if (notes.paneCard()?.list_id === listId && !(await notes.confirmLeave())) return;
    const list = board()?.lists.find((l) => l.id === listId);
    if (list && list.cards.length > 0) {
      const ok = await confirm.ask({
        message: `Delete "${list.title}" and archive its ${list.cards.length} card${list.cards.length === 1 ? "" : "s"}?`,
        confirmLabel: "Delete",
      });
      if (!ok) return;
    }
    await write(() => api.deleteList(listId), "Could not delete list");
  };

  /// Quick-add (`#label`, `due:`): unknown labels are created first (the
  /// server reuses a same-named one, ADR-0014).
  const addCard = async (listId: string, text: string) => {
    const q = parseQuickAdd(text, board()?.labels ?? []);
    try {
      const created = await Promise.all(q.newLabels.map((n) => api.createLabel(params.id, n)));
      const label_ids = [...new Set([...q.labels, ...created].map((l) => l.id))];
      const card = await api.createCard(listId, q.title || text, { label_ids, due_date: q.due });
      if (!notes.active()) {
        focus.preserve(card.id);
        refetch();
        return;
      }
      // Notes: straight on to the new card's description.
      await reload();
      notes.selectCard(card, true);
    } catch (err) {
      reportActionError(err, "Could not add card");
      throw err;
    }
  };

  const dropCard = (cardId: string, listId: string, position: number) =>
    write(() => api.updateCard(cardId, { list_id: listId, position }), "Could not move card");

  const moveCard = (cardId: string, listId: string, position: number) => {
    focus.preserve(cardId);
    return dropCard(cardId, listId, position);
  };

  /// A card dropped on a list tab goes to the bottom of that list.
  const dropOnList = (cardId: string, listId: string) => {
    const target = allLists().find((l) => l.id === listId);
    if (!target || target.cards.some((c) => c.id === cardId)) return;
    const last = target.cards[target.cards.length - 1];
    return dropCard(cardId, listId, last ? moveToBottom(last.position) : 1);
  };

  /// Notes master: ←/→ switch tabs, Shift moves the card, Shift+Alt the list.
  const handleSideKey = (card: CardType, dir: -1 | 1, kind: SideKey) => {
    const lists = allLists();
    if (kind === "moveList") return moveListByKey(card.list_id, dir < 0 ? "left" : "right");
    const adj = adjacentList(lists, card.list_id, dir);
    if (!adj) return;
    if (kind === "focus") return notes.selectList(adj.id, true);
    const idx = lists.find((l) => l.id === card.list_id)?.cards.findIndex((c) => c.id === card.id) ?? 0;
    moveCard(card.id, adj.id, crossListInsertPosition(adj.cards.map((c) => c.position), idx));
  };

  const archiveCard = async (cardId: string) => {
    if (cardId === notes.cardId() && !(await notes.confirmLeave())) return;
    if (!(await confirm.ask({ message: "Archive this card?", confirmLabel: "Archive" }))) return;
    const el = document.querySelector(`[data-card-id="${cardId}"]`);
    const neighborId = el ? neighborCardId(el) : null;
    await write(async () => {
      await api.archiveCard(cardId);
      focus.setLastFocused(neighborId);
      if (neighborId) focus.preserve(neighborId);
    }, "Could not archive card");
  };

  const openCard = (card: CardType) => {
    focus.setLastFocused(card.id);
    setSelectedCard(card);
  };

  /// Notes pane: Save writes and stays (ADR-0022).
  const saveCard: SaveCard = async (id, title, description, labelIds, dueDate, checklist) => {
    await api.updateCard(id, { title, description, label_ids: labelIds, due_date: dueDate, checklist });
    await reload();
  };

  // Invariant for both close paths: the modal only unmounts after refetch()
  // resolves, so board() already reflects the modal's writes. Closing first
  // would let an immediate re-open snapshot a stale card (empty description,
  // missing checklist items) from the still-refetching resource.
  const saveAndCloseCard: SaveCard = async (id, ...content) => {
    await saveCard(id, ...content);
    setSelectedCard(null);
    focus.preserve(id);
  };

  const closeCard = async () => {
    const cardId = focus.lastFocused();
    // Attachment edits save immediately inside the modal; refetch so card
    // badges (and an immediate re-open) reflect them without waiting for the
    // next poll. (Checklist edits persist via Save, not on close.)
    await reload();
    setSelectedCard(null);
    if (cardId) focus.preserve(cardId);
  };

  /// A click on the bare board gives the keyboard back to the last card.
  const onBackgroundClick = (e: MouseEvent) => {
    const target = e.target as HTMLElement;
    if (target !== e.currentTarget && !target.classList.contains("lists-container")) return;
    const cardId = focus.lastFocused();
    const card = cardId && document.querySelector<HTMLElement>(`[data-card-id="${cardId}"]`);
    if (card) card.focus();
    else (e.currentTarget as HTMLElement).focus();
  };

  return (
    <div ref={pageEl} class="board-page" tabindex="-1" onClick={onBackgroundClick}>
      <NetworkBanner onRetry={retryBoard} suppressWhen={!!board.error} />
      <WarningBanner warnings={warnings()} />
      <Show when={!board.error} fallback={<BoardLoadError error={board.error} onRetry={retryBoard} />}>
      <Show when={board()} fallback={<div class="loading">Loading...</div>}>
        {(b) => (
          <>
            <Show when={filter.barOpen()}>
              <FilterBar
                text={filter.text()}
                labelIds={filter.labelIds()}
                due={filter.due()}
                onDueChange={filter.setDue}
                boardLabels={b().labels}
                onTextChange={filter.setText}
                onToggleLabel={filter.toggleLabel}
                onClear={filter.clear}
                onClose={filter.closeBar}
                autofocus={!restoring}
              />
            </Show>
            <Show
              when={!notes.active()}
              fallback={
                <NotesView
                  boardId={b().id}
                  lists={b().lists}
                  filtered={filter.filteredLists()}
                  filtering={filter.isFiltering()}
                  labels={b().labels}
                  activeListId={notes.listId()}
                  selectedCardId={notes.paneCard() ? notes.cardId() : null}
                  renamingListId={renamingListId()}
                  onSelectList={(id) => notes.selectList(id)}
                  onCardClick={(card, byKey) => notes.selectCard(card, !!byKey)}
                  onCardFocus={notes.onCardFocus}
                  onSideKey={handleSideKey}
                  onDropOnList={dropOnList}
                  onAddList={addList}
                  onAddCard={addCard}
                  onArchiveCard={archiveCard}
                  onDeleteList={deleteList}
                  onDropCard={dropCard}
                  onMoveCard={moveCard}
                  onMoveList={moveList}
                  onRequestRename={setRenamingListId}
                  onRenameList={renameList}
                  onRenameCancel={() => {
                    setRenamingListId(null);
                    requestAnimationFrame(() => notes.focusMaster(notes.cardId()));
                  }}
                  detail={
                    <Show when={notes.paneCard() ? notes.cardId() : null} keyed>
                      {(id) => (
                        <CardDetail
                          boardId={b().id}
                          draft={drafts.take(id)}
                          variant="pane"
                          card={notes.paneCard()!}
                          removed={notes.removed()}
                          boardLabels={b().labels}
                          onCreateLabel={labels.create}
                          onSave={saveCard}
                          onClose={() => notes.focusMaster(notes.cardId())}
                          onRestore={notes.restorePaneCard}
                          onAttachmentsChanged={() => refetch()}
                          onToggleHelp={() => toggleHelp()}
                          control={notes.setPane}
                        />
                      )}
                    </Show>
                  }
                />
              }
            >
            <div class="lists-container" onDragOver={onListDragOver} onDrop={dropList}>
              <For each={b().lists}>
                {(list) => (
                  <List
                    list={filter.filterList(list)}
                    total={list.cards.length}
                    onToggleCollapse={toggleCollapse}
                    labels={b().labels}
                    renamingListId={renamingListId()}
                    onAddCard={addCard}
                    onArchiveCard={archiveCard}
                    onDeleteList={deleteList}
                    onCardClick={openCard}
                    onDropCard={dropCard}
                    onMoveCard={moveCard}
                    onMoveList={moveList}
                    onRequestRename={setRenamingListId}
                    onRenameList={renameList}
                  />
                )}
              </For>
              <div class="add-list-wrapper">
                <AddForm
                  placeholder="List title..."
                  buttonText="Add list"
                  shortcut="L"
                  draftKey={`list:${params.id}`}
                  onAdd={addList}
                />
              </div>
            </div>
            </Show>

            <LabelDrawer
              open={drawer.isOpen()}
              labels={b().labels}
              onClose={drawer.close}
              onCreate={labels.create}
              onRename={labels.rename}
              onChangeColor={labels.changeColor}
              onDelete={labels.remove}
              onReorder={labels.reorder}
            />
          </>
        )}
      </Show>

      <Show when={selectedCard()}>
        {(card) => (
          <CardDetail
            card={card()}
            boardId={params.id}
            draft={drafts.take(card().id)}
            boardLabels={(board.error ? undefined : board()?.labels) ?? []}
            onCreateLabel={labels.create}
            onSave={saveAndCloseCard}
            onClose={closeCard}
            onToggleHelp={() => toggleHelp()}
          />
        )}
      </Show>

      <confirm.Render />

      <Show when={archive.isOpen()}>
        <ArchivePanel
          title="Archived Cards"
          items={archive.cards()}
          loading={archive.loading()}
          error={archive.error()}
          onRetry={archive.open}
          emptyText="No archived cards."
          itemClass="archive-card-item"
          restoreClass="btn btn-primary btn-sm"
          renderItem={(card) => (
            <span class="archive-card-title" innerHTML={renderTitle(card.title)} />
          )}
          onClose={archive.close}
          onRestore={archive.restore}
          onDelete={archive.remove}
        />
      </Show>

      <Show when={showHelp()}>
        <ShortcutHelp context={helpContext()} onClose={() => setShowHelp(false)} />
      </Show>
      </Show>

      <Show when={boards.list().length > 1}>
        <BoardDock boards={boards.list()} activeId={params.id} onOpen={(id) => navigate(`/board/${id}`)} />
      </Show>
    </div>
  );
}
