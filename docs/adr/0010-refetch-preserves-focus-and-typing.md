# A board update must not cost the user their focus or their typing

Home and Board poll `GET /api/changes` every 15s (`changePoller.ts` owns interval, last-mtime memory and error swallowing; Board watches its own board's mtime, Home skips ticks during a reorder). A changed mtime triggers a refetch. Both pages hold their data in a store reconciled by id (ADR-0039), so a refetch or a write re-renders only the rows that changed; the rest keep their DOM nodes, focus, scroll and half-typed inputs.

## Why

Focus that falls to `<body>` sends the next shortcut nowhere; a form torn down mid-word loses the word. The poller's first tick always fires, so every page left open for one interval exercises this. Before the store, every refetch re-created every node and all of the rules below (and more) were needed on every update.

## Rules

What still needs restoring are the nodes an update **moves or re-creates**: a card moved within its list (`<For>` moves the node, which drops focus) or to another list (a new node there), a list moved, a new card, an archived card's neighbour.

- **Focus after the update is applied** (`focusRestoration.ts`). Store writes patch the DOM synchronously, so callers focus right after: `restore(id)` focuses **synchronously, then again in a `requestAnimationFrame`** — deferring all of it leaves one frame on `<body>`, enough to swallow a fast second `Shift+Arrow`. After add, the new card is focused; after archive, the next sibling (or previous); after a key move, the moved card.
- **Polls, Retry and list moves keep the focused card** (`keep(update)`): the card focused before is focused again only if the update took its node (focus fell to `<body>`) — a card moved elsewhere stays focused; a focus the user moved on is left alone (`e2e/store.spec.ts`).
- **`restore` yields to typing:** it bails when an editable element is focused, so a slow create round-trip can't yank the caret out of a form the user reopened.
- **`AddForm` keeps its draft text and open state in module scope** keyed by `draftKey`, for the re-mounts that remain (Notes tab switch, mode switch, leaving and re-entering a board). The add-list form needs a key too (`list:${boardId}`). Only one form is open at a time (`open()` closes the others, drafts kept); blur alone doesn't close (clicking Add blurs the input), so `n`/`l` re-focus an open form instead of clicking a trigger that no longer exists.
- **Home** re-focuses a reordered tile after every update while a reorder is pending (`version()`, untracked pending id: tracking it would run the effect before the update it must survive), and keeps a focused tile across polls.
- **Errored resources throw when read.** An uncaught throw in a `createEffect` aborts the effect-queue run, silently skipping later effects. Check `resource.error` first or try/catch (`Home.tsx`, `Board.tsx`, `SettingsDialog.tsx`). Loaded views survive transient outages (`keepOnNetworkError`) and failed `AddForm` submits restore their typed draft and reopen (ADR-0026).
- `.board-page` has `tabindex="-1"` as a focus fallback; Escape unfocuses a card to it, not to `<body>`.
- Covered by `focusRestoration.test.ts`, `changePoller.test.ts`, `e2e/addform.spec.ts`, `e2e/focus.spec.ts`, `e2e/store.spec.ts`, `e2e/reorder.spec.ts`.

## No longer needed (removed with ADR-0039)

- A pending card id re-applied by an effect watching the board resource (`capturePending`/`preserve`): the update is synchronous, so focus follows it directly.
- `AddForm` reclaiming the caret on re-mount (`focusedKey`): updates no longer re-mount a focused form.
- Re-focusing the Notes master card after a list rename, re-applying list scroll offsets after each refetch (now only after the load-error screen), and refetching on card-dialog close.
