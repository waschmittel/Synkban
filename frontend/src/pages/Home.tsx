import { createSignal, createResource, createEffect, untrack, For, Show, onMount, onCleanup } from "solid-js";
import { A } from "@solidjs/router";
import {
  api,
  clearActionError,
  errorMessage,
  isNetworkError,
  reportActionError,
} from "../shared/api";
import { toIso } from "../card/dueDate";
import { timeAgo } from "../shared/timeAgo";
import type { Board } from "../shared/types";
import ShortcutHelp from "../components/ShortcutHelp";
import ArchivePanel from "../components/ArchivePanel";
import NetworkBanner from "../components/NetworkBanner";
import WarningBanner from "../components/WarningBanner";
import { startChangePoller } from "../shared/changePoller";
import { registerShortcuts, type ShortcutDef } from "../shared/shortcutRouter";
import { isTypingIn } from "../shared/boardInput";
import { createConfirm } from "../shared/confirm";
import { tip } from "../shared/platform";
import { isLightColor } from "../shared/colorContrast";
import { gridColumns, gridStep } from "../home/gridNav";
import { moveBefore, moveTo } from "../shared/reorder";
import { createLatestQueue } from "../home/latestQueue";
import { keepOnNetworkError } from "../shared/networkTolerant";

const focusedBoardId = () => {
  const active = document.activeElement as HTMLElement | null;
  return active?.classList.contains("board-card")
    ? active.getAttribute("data-board-id")
    : null;
};

const focusBoard = (id: string) =>
  (document.querySelector(`[data-board-id="${id}"]`) as HTMLElement | null)?.focus();

const boardGridColumns = () => gridColumns(document.querySelector(".board-grid"));

const GAP_HALF = 5; // half of the 10px list gap

export default function Home() {
  const [boards, { refetch, mutate }] = createResource<Board[]>(
    keepOnNetworkError(() => api.listBoards(toIso(new Date())))
  );
  const boardList = () => (boards.error ? undefined : boards());
  const [archivedBoards, setArchivedBoards] = createSignal<Board[]>([]);
  const [archiveLoading, setArchiveLoading] = createSignal(false);
  const [archiveError, setArchiveError] = createSignal<string | null>(null);
  const [showHelp, setShowHelp] = createSignal(false);
  const [showArchive, setShowArchive] = createSignal(false);
  const [warnings, setWarnings] = createSignal<string[]>([]);
  const refreshWarnings = () =>
    api.getWarnings().then((r) => setWarnings(r.warnings)).catch(() => {});
  const refreshArchived = () =>
    api.listArchivedBoards().then((b) => setArchivedBoards(b)).catch(() => {});
  const retryHome = () => {
    clearActionError();
    refetch();
    refreshWarnings();
    refreshArchived();
  };
  const confirm = createConfirm();

  // --- Reorder (keyboard and drag & drop) ---

  // Reorders are applied optimistically via mutate() so rapid Shift+Arrow presses
  // compute from the latest order, and PUTs are serialized (latest order wins) so
  // the backend never renumbers concurrently. refetch() only runs once the queue
  // drains, so it can't clobber a newer optimistic order.
  const reorderQueue = createLatestQueue<string[]>({
    send: (ids) => api.reorderBoards(ids),
    onError: (err) => reportActionError(err, "Could not reorder boards"),
    onDrain: () => refetch(),
  });
  const [pendingFocusBoardId, setPendingFocusBoardId] = createSignal<string | null>(null);

  // Restore focus to a reordered board after the resource re-renders. The
  // optimistic mutate() AND the later refetch() each recreate the <For> DOM
  // nodes, so re-focus on every boards() change while a reorder is pending;
  // only clear the pending id once the reorder fully settles (otherwise the
  // refetch would land focus on a recreated node with no id left to target).
  createEffect(() => {
    // Reading an errored resource throws; an uncaught throw in an effect
    // aborts the effect-queue run and kills later effects on the same tick.
    try {
      boards();
    } catch {
      return;
    }
    // untrack: the effect must fire on *resource* changes only. Tracking the
    // pending id makes setting it run the effect straight away — before the
    // refetch it was meant to survive — and the run then clears it, so the
    // recreated nodes are left with nothing to focus. That is what dropped
    // focus on every poll refresh (the reorder path got away with it because
    // its optimistic mutate() lands in the same tick).
    const id = untrack(pendingFocusBoardId);
    if (!id) return;
    // Synchronously first — the DOM is already patched when a user effect runs,
    // and deferring the whole restore to the next frame leaves one frame where
    // focus sits on <body>, long enough to swallow a fast follow-up keypress.
    focusBoard(id);
    requestAnimationFrame(() => {
      focusBoard(id);
      if (!reorderQueue.busy()) setPendingFocusBoardId(null);
    });
  });

  /// Shows the new order at once and persists it; focus stays on `boardId`.
  const applyOrder = (boardId: string, reordered: Board[]) => {
    setPendingFocusBoardId(boardId);
    mutate(reordered);
    reorderQueue.push(reordered.map((b) => b.id));
  };

  const reorderBoardByKey = (key: string) => {
    const boardId = focusedBoardId();
    const list = boardList();
    if (!boardId || !list) return;
    const idx = list.findIndex((b) => b.id === boardId);
    if (idx < 0) return;
    const to = gridStep(idx, key, boardGridColumns(), list.length);
    if (to === null || to === idx) return;
    applyOrder(boardId, moveTo(list, idx, to));
  };

  const reorderBoardByDrop = (boardId: string, beforeId: string | null) => {
    const list = boardList();
    const reordered = list && moveBefore(list, boardId, beforeId);
    if (reordered) applyOrder(boardId, reordered);
  };

  // Module-scoped (not a signal) so dragover/drop on the grid can read it
  // synchronously without reactive churn. The grid only acts on board drags.
  let draggingBoardId: string | null = null;
  // Floating insertion bar, positioned in the grid gap (not glued to a card
  // edge). Coords are relative to the `.board-grid` (which is position:relative).
  const [dropLine, setDropLine] = createSignal<
    { left: number; top: number; width: number } | null
  >(null);

  const clearDropMarkers = () => {
    setDropLine(null);
    document
      .querySelectorAll(".board-drop-before, .board-drop-after")
      .forEach((el) => el.classList.remove("board-drop-before", "board-drop-after"));
  };

  // Real board cards in DOM order, excluding the one being dragged and the
  // "add board" tile.
  const boardCardsInOrder = () =>
    Array.from(
      document.querySelectorAll<HTMLElement>(
        ".board-card[data-board-id]:not(.board-dragging)"
      )
    );

  // Insertion index for the vertical list: insert before the first card whose
  // vertical midpoint the cursor is above.
  const dropIndexAt = (cards: HTMLElement[], y: number) => {
    for (let i = 0; i < cards.length; i++) {
      const r = cards[i].getBoundingClientRect();
      if (y < r.top + r.height / 2) return i;
    }
    return cards.length;
  };

  const handleBoardDragStart = (e: DragEvent, boardId: string) => {
    draggingBoardId = boardId;
    e.dataTransfer!.setData("application/board-id", boardId);
    e.dataTransfer!.effectAllowed = "move";
    const el = e.currentTarget as HTMLElement;
    requestAnimationFrame(() => el.classList.add("board-dragging"));
  };

  const handleBoardDragEnd = (e: DragEvent) => {
    (e.currentTarget as HTMLElement).classList.remove("board-dragging");
    clearDropMarkers();
    draggingBoardId = null;
  };

  const handleGridDragOver = (e: DragEvent) => {
    if (!draggingBoardId) return;
    e.preventDefault();
    e.dataTransfer!.dropEffect = "move";
    const cards = boardCardsInOrder();
    const idx = dropIndexAt(cards, e.clientY);
    clearDropMarkers();
    // The line goes above the card it lands before, or below the last one.
    const before = idx < cards.length;
    const anchor = before ? cards[idx] : cards[cards.length - 1];
    if (!anchor) return;
    anchor.classList.add(before ? "board-drop-before" : "board-drop-after");
    const r = anchor.getBoundingClientRect();
    const gridRect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setDropLine({
      left: r.left - gridRect.left,
      top: before ? r.top - gridRect.top - GAP_HALF : r.bottom - gridRect.top + GAP_HALF,
      width: r.width,
    });
  };

  const handleGridDrop = (e: DragEvent) => {
    if (!draggingBoardId) return;
    e.preventDefault();
    const cards = boardCardsInOrder();
    const idx = dropIndexAt(cards, e.clientY);
    const beforeId = idx < cards.length ? cards[idx].getAttribute("data-board-id") : null;
    reorderBoardByDrop(draggingBoardId, beforeId);
    clearDropMarkers();
    draggingBoardId = null;
  };

  // --- Archive ---

  const openArchive = async () => {
    setArchiveError(null);
    setArchiveLoading(true);
    setShowArchive(true);
    try {
      setArchivedBoards(await api.listArchivedBoards());
    } catch (err) {
      setArchiveError(errorMessage(err, "Could not load archived boards."));
    } finally {
      setArchiveLoading(false);
    }
  };

  const toggleArchive = () => {
    if (showArchive()) setShowArchive(false);
    else openArchive();
  };

  const handleArchive = async (id: string) => {
    const title = boardList()?.find((b) => b.id === id)?.title ?? "this board";
    const ok = await confirm.ask({
      message: `Archive "${title}"?`,
      confirmLabel: "Archive",
    });
    if (!ok) return;
    try {
      await api.archiveBoard(id);
      refetch();
      refreshArchived();
    } catch (err) {
      reportActionError(err, "Could not archive board");
    }
  };

  /// Restore / delete in the archive panel: the board leaves the panel's list.
  const archivedBoardAction =
    (failure: string, run: (id: string) => Promise<unknown>, after?: () => void) => async (id: string) => {
      try {
        setArchiveError(null);
        await run(id);
        setArchivedBoards((prev) => prev.filter((b) => b.id !== id));
        after?.();
      } catch (err) {
        setArchiveError(`${failure}: ${errorMessage(err)}`);
        reportActionError(err, failure);
      }
    };
  const handleRestore = archivedBoardAction("Restore failed", (id) => api.restoreBoard(id), () => refetch());
  const handleDeleteArchived = archivedBoardAction("Delete failed", (id) => api.deleteBoard(id));

  // --- New board ---

  const [newTitle, setNewTitle] = createSignal("");
  const [adding, setAdding] = createSignal(false);

  const closeAddForm = () => {
    setAdding(false);
    setNewTitle("");
  };

  const handleCreate = async (e: Event) => {
    e.preventDefault();
    const title = newTitle().trim();
    if (!title) return;
    try {
      await api.createBoard(title);
      closeAddForm();
      refetch();
    } catch (err) {
      reportActionError(err, "Could not create board");
    }
  };

  // --- Polling & shortcuts ---

  onMount(() => {
    clearActionError();
    refreshArchived();
    refreshWarnings();

    // Reorder flush refetches when it drains; skipping the tick (without
    // consuming the mtime) lets the next poll pick the change up.
    const stopPoller = startChangePoller({
      shouldSkip: reorderQueue.busy,
      onChange: async () => {
        // The refetch recreates the grid's <For> nodes, so an auto-refresh
        // would otherwise drop the keyboard user's focus onto <body>. (The
        // poller's first tick always fires — its remembered mtime starts at 0 —
        // so this hits every Home page left open for one interval.)
        const focused = focusedBoardId();
        if (focused) setPendingFocusBoardId(focused);
        refetch();
        refreshWarnings();
        if (showArchive()) refreshArchived();
      },
    });

    const navigateGrid = (e: KeyboardEvent) => {
      e.preventDefault();
      const tiles = Array.from(document.querySelectorAll<HTMLElement>(".board-card, .add-board, .add-board-form"));
      if (tiles.length === 0) return;
      const idx = tiles.indexOf(document.activeElement as HTMLElement);
      // Nothing focused yet: Up/Left enter at the end, Down/Right at the start.
      const next =
        idx < 0
          ? (e.key === "ArrowUp" || e.key === "ArrowLeft" ? tiles.length - 1 : 0)
          : gridStep(idx, e.key, boardGridColumns(), tiles.length);
      if (next !== null) tiles[next]?.focus();
    };

    const archiveFocusedBoard = (e: KeyboardEvent) => {
      const id = focusedBoardId();
      if (!id) return;
      e.preventDefault();
      handleArchive(id);
    };

    const noMods = { ctrl: false, meta: false, alt: false } as const;
    const arrowDirs = ["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"] as const;

    const defs: ShortcutDef[] = [
      { key: "Escape", canFire: () => showArchive(), handler: () => setShowArchive(false) },
      { key: "Escape", canFire: () => showHelp(), handler: () => setShowHelp(false) },
      { key: "Escape", canFire: () => adding(), handler: () => closeAddForm() },
      { key: "n", ...noMods, handler: (e) => { e.preventDefault(); setAdding(true); } },
      { key: "a", ...noMods, handler: (e) => { e.preventDefault(); toggleArchive(); } },
      { key: "?", ...noMods, handler: (e) => { e.preventDefault(); setShowHelp((v) => !v); } },
      { key: "Delete", ...noMods, handler: archiveFocusedBoard },
      { key: "Backspace", ...noMods, handler: archiveFocusedBoard },
      ...arrowDirs.map<ShortcutDef>((key) => ({
        key, shift: true, ...noMods,
        handler: (e) => { e.preventDefault(); reorderBoardByKey(key); },
      })),
      ...arrowDirs.map<ShortcutDef>((key) => ({
        key, shift: false, ...noMods, handler: navigateGrid,
      })),
    ];

    // Home page only guards typing surfaces and its two overlays — no `filter-bar`,
    // `label-drawer`, or board-level modals on this page.
    const dispose = registerShortcuts(defs, {
      baseCanFire: (e) => {
        const t = e.target as HTMLElement | null;
        if (isTypingIn(t)) return false;
        if (t?.closest?.(".shortcut-help-overlay")) return false;
        if (t?.closest?.(".archive-modal-overlay")) return false;
        if (confirm.isOpen()) return false;
        return true;
      },
    });

    const handleToggleShortcuts = () => setShowHelp((v) => !v);
    document.addEventListener("toggle-shortcuts", handleToggleShortcuts as EventListener);
    onCleanup(() => {
      stopPoller();
      dispose();
      document.removeEventListener("toggle-shortcuts", handleToggleShortcuts as EventListener);
    });
  });

  return (
    <div class="home">
      <NetworkBanner onRetry={retryHome} suppressWhen={!!boards.error} />
      <WarningBanner warnings={warnings()} />
      <div class="home-header">
        <h2>Your Boards</h2>
        <button
          class={`board-archive-toggle ${showArchive() ? "board-archive-toggle--active" : ""}`}
          title={tip("Archived boards", "A")}
          onClick={toggleArchive}
        >
          <ArchiveIcon />
          Archive
          <Show when={archivedBoards().length > 0}>
            <span> ({archivedBoards().length})</span>
          </Show>
        </button>
      </div>
      <Show
        when={!boards.error}
        fallback={
          <div class="board-error home-error" role="alert">
            <h2>{isNetworkError(boards.error) ? "Cannot reach the server" : "Could not load boards"}</h2>
            <p>
              {isNetworkError(boards.error)
                ? "Could not load your boards. Check your connection and that Synkban is running."
                : errorMessage(boards.error, "Could not load your boards.")}
            </p>
            <div class="board-error-actions">
              <button type="button" class="btn btn-primary board-error-retry" onClick={retryHome}>
                Retry
              </button>
            </div>
          </div>
        }
      >
        <Show when={boardList() !== undefined} fallback={<div class="loading">Loading...</div>}>
          <Show
            when={boardList()!.length > 0 || adding()}
            fallback={
              <div class="empty-state">
                <div class="empty-state-icon">
                  <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
                    <rect x="3" y="3" width="7" height="7" rx="1" />
                    <rect x="14" y="3" width="7" height="7" rx="1" />
                    <rect x="3" y="14" width="7" height="7" rx="1" />
                    <rect x="14" y="14" width="7" height="7" rx="1" />
                  </svg>
                </div>
                <p>No boards yet</p>
                <button class="btn btn-primary" onClick={() => setAdding(true)} title={tip("Create board", "N")}>
                  Create your first board
                </button>
              </div>
            }
          >
            <div class="board-grid" onDragOver={handleGridDragOver} onDrop={handleGridDrop}>
              <Show when={dropLine()}>
                {(line) => (
                  <div
                    class="board-drop-line"
                    style={{
                      left: `${line().left}px`,
                      top: `${line().top}px`,
                      width: `${line().width}px`,
                    }}
                  />
                )}
              </Show>
              <For each={boardList()}>
                {(board) => (
                  <BoardTile
                    board={board}
                    onDragStart={(e) => handleBoardDragStart(e, board.id)}
                    onDragEnd={handleBoardDragEnd}
                    onArchive={() => handleArchive(board.id)}
                  />
                )}
              </For>
              <Show
                when={adding()}
                fallback={
                  <button class="board-card add-board" onClick={() => setAdding(true)} title={tip("Create new board", "N")}>
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                      <line x1="12" y1="5" x2="12" y2="19" />
                      <line x1="5" y1="12" x2="19" y2="12" />
                    </svg>
                    <span>Create new board</span>
                  </button>
                }
              >
                <form
                  class="board-card add-board-form"
                  onSubmit={handleCreate}
                  onKeyDown={(e) => e.key === "Escape" && closeAddForm()}
                >
                  <input
                    ref={(el) => requestAnimationFrame(() => el.focus())}
                    type="text"
                    placeholder="Board title..."
                    value={newTitle()}
                    onInput={(e) => setNewTitle(e.currentTarget.value)}
                  />
                  <div class="add-board-actions">
                    <button type="submit" class="btn btn-primary">
                      Add
                    </button>
                    <button type="button" class="btn" onClick={closeAddForm}>
                      Cancel
                    </button>
                  </div>
                </form>
              </Show>
            </div>
          </Show>
        </Show>
      </Show>

      <confirm.Render />

      <Show when={showArchive()}>
        <ArchivePanel
          title="Archived Boards"
          items={archivedBoards()}
          loading={archiveLoading()}
          error={archiveError()}
          onRetry={openArchive}
          emptyText="No archived boards"
          itemClass="archive-board-item"
          renderItem={(board) => (
            <>
              <div class="archive-board-color" style={board.color ? { background: board.color } : {}} />
              <span class="archive-card-title">{board.title}</span>
            </>
          )}
          onClose={() => setShowArchive(false)}
          onRestore={handleRestore}
          onDelete={handleDeleteArchived}
        />
      </Show>

      <Show when={showHelp()}>
        <ShortcutHelp context="home" onClose={() => setShowHelp(false)} />
      </Show>
    </div>
  );
}

/// One board on the grid: a link with its stats, draggable to reorder.
function BoardTile(props: {
  board: Board;
  onDragStart: (e: DragEvent) => void;
  onDragEnd: (e: DragEvent) => void;
  onArchive: () => void;
}) {
  return (
    <A
      href={`/board/${props.board.id}`}
      class="board-card"
      classList={{ "board-card--light": !!props.board.color && isLightColor(props.board.color) }}
      data-board-id={props.board.id}
      draggable={true}
      onDragStart={props.onDragStart}
      onDragEnd={props.onDragEnd}
      style={props.board.color ? { background: props.board.color } : {}}
    >
      <span class="board-card-body">
        <span class="board-card-link">{props.board.title}</span>
        <Show when={props.board.stats}>
          {(s) => (
            <span class="board-card-meta">
              <span class="board-card-count">{s().cards === 1 ? "1 card" : `${s().cards} cards`}</span>
              <Show when={s().overdue > 0}>
                <span class="board-card-overdue">{s().overdue} overdue</span>
              </Show>
              <Show when={s().edited_at > 0}>
                <span class="board-card-edited" title={new Date(s().edited_at).toLocaleString()}>
                  Edited {timeAgo(s().edited_at)}
                </span>
              </Show>
            </span>
          )}
        </Show>
      </span>
      <button
        class="board-card-delete"
        onClick={(e) => { e.preventDefault(); e.stopPropagation(); props.onArchive(); }}
        title={tip("Archive board", "Del")}
      >
        <ArchiveIcon />
      </button>
    </A>
  );
}

const ArchiveIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
    <polyline points="21 8 21 21 3 21 3 8" />
    <rect x="1" y="3" width="22" height="5" />
    <line x1="10" y1="12" x2="14" y2="12" />
  </svg>
);
