# The open board is a store updated in place

`Board` holds its `BoardDetail` in a Solid store (`board/boardStore.ts::createBoardStore`, on `shared/storeResource.ts::createStoreResource`: `createResource` with a `storage` that `reconcile`s by `id`). Writes apply the server's response to it through pure helpers (`board/boardUpdates.ts`: `withCard`, `withList`, `withLabel`, `withBoard`, …); polls and the few remaining reloads `reconcile` too. Home's board list uses the same resource. Child components reach the store via `BoardStoreProvider` / `useBoardStore()` (today: `CardDetail`'s attachments).

## Why

Every write used to `refetch()` the whole board. The new payload replaced every object, so `<For>` re-created every list and card: focus fell to `<body>`, forms remounted mid-word, lists scrolled to the top. A layer of restoration (pending focus ids, an untracked effect watching the resource, module-scope form state, scroll re-application) existed only to survive that, and every write cost a full board read.

## Rules

- **Responses, not refetches.** Create/update endpoints return the entity; apply it (`store.updateCard`, `createList`, `updateLabel`, …). Deletes remove locally (a deleted list takes its cards: the server archives them). Label reorder applies the server's order rule locally (listed ids first, the rest in order). Attachments are applied as `CardDetail` saves them (`attachmentAdded`/`attachmentRemoved`; removal also strips inline references, as the server does).
- **Reload (reconciled) only where the response doesn't carry the effect:** a label merge (cards, archived ones too, are relabelled), a restore from the archive panel (the card's place and attachments), poll changes and Retry. Home: restoring a board (position and stats); a created tile is appended with zero stats.
- **Helpers are pure** and share what they don't change (`unwrap`ped input, never mutated); `reconcile` then patches only what differs, so untouched rows keep their proxies and DOM nodes. A value for another `id` replaces the root (a board switch renders afresh).
- **A local apply during a fetch refetches** (`createStoreResource`), so an older poll snapshot can't roll a write back until the next poll.
- **Writes are not optimistic.** They throw on failure and leave the board as it was; callers report and keep the user's input (ADR-0026). `keepOnNetworkError` still wraps the fetcher.
- **A store row is live.** Effects that ran "on every refetch" must track what they depend on, not the object: the root never changes on reconcile. `version()` is bumped by every update for effects that need "after each update" (Home's focus restore); Notes selection tracks list/card ids; the Notes pane tracks the card's content and attachments. Copy store arrays into local edit state (`CardDetail.load`), or edits follow the store.
- Covered by `boardUpdates.test.ts`, `boardStore.test.ts`, `storeResource.test.ts`, `notesSelection.test.ts` (on a store) and `e2e/store.spec.ts` (DOM-node identity across writes and polls, via marker expandos).

## Considered and rejected

- **Keep refetching, just through `reconcile`:** keeps identity, but every write still reads the whole board and waits for it.
- **Optimistic updates:** a rollback path per write for little gain on a local server; failures already keep the user's input.
- **`produce` mutators on the store:** harder to unit-test than pure functions, and mutable code next to the read-only proxies invites in-place writes that bypass notifications.
- **A normalised client cache (cards by id, lists by id):** the board view and its components consume the nested `BoardDetail`; normalising buys nothing at this size.
