# Development

## Prerequisites

| Tool                              | Version                                   | Purpose                                         |
| --------------------------------- | ----------------------------------------- | ----------------------------------------------- |
| [Rust](https://rustup.rs/)        | pinned in `rust-toolchain.toml` (1.100.1) | Backend; rustup installs it on first use        |
| [Node.js](https://nodejs.org/)    | 26                                        | Frontend build, Electron                        |
| [pnpm](https://pnpm.io/)          | 12                                        | Package manager (frontend, electron)            |
| [Docker](https://www.docker.com/) | any                                       | Optional, for containerized deployment          |
| poppler (`pdftoppm`), ffmpeg      | any                                       | Optional, for `generate-screenshots.sh` / `record-demo.sh` |

## Setup

```bash
# Install pnpm if needed
npm install -g pnpm

# Install dependencies and approve build scripts (required for pnpm 10+)
cd frontend && pnpm install && pnpm approve-builds --all
cd ../electron && pnpm install && pnpm approve-builds --all
```

## Run

Run backend and frontend separately for hot reload:

```bash
# Terminal 1 — backend on :8080
cd backend
cargo run

# Terminal 2 — frontend on :3000 (proxies /api → :8080)
cd frontend
pnpm install
pnpm run dev
```

Open <http://localhost:3000>. The Vite dev server proxies all `/api` requests to the backend.

## Build

```bash
./build.sh                # frontend, backend (assets embedded), then Playwright e2e
./build.sh --skip-tests   # same without e2e
./build.sh --desktop      # Electron app → electron/dist/
./run.sh                  # build (no e2e), start the server, open the browser
```

`build.sh`:

1. Builds the frontend (`pnpm install && pnpm run build` → `frontend/dist/`)
2. Copies `frontend/dist/` → `backend/static/`
3. Compiles the backend in release mode, embedding static files into the binary
4. Runs the e2e suite (unless `--skip-tests`)

Output: `backend/target/release/synkban` — a single binary you can copy anywhere and run.

## API Reference

Base URL: `/api`. Request and response types are generated from `backend/src/models.rs` into `frontend/src/shared/generated/api.ts` (ADR-0037); read the shapes there.

### Settings, drafts & Readable Mirror

| Method | Path                | Body                                                                                  | Response           | Description |
| ------ | ------------------- | ------------------------------------------------------------------------------------- | ------------------ | ----------- |
| GET    | `/settings`         | —                                                                                     | `SettingsResponse` | Settings from `~/.config/synkban/synkban.toml` + effective/default data dir (plus Desktop-only `mirror_dir`, `mirror_schedule`, `mirror_status`). `last_board_id` self-heals if deleted/archived. |
| PUT    | `/settings`         | `{ startup_view?, theme?, last_board_id?, data_dir?, mirror_dir?, mirror_schedule? }` | `SettingsResponse` | Writes config. `last_board_id`/`data_dir`/`mirror_dir` are double-Option (`null` clears/reverts, absent leaves unchanged). Mirror fields are rejected (`400`) in Web Mode and overlap-validated in Desktop Mode. `data_dir` change needs restart. |
| POST   | `/mirror/run`       | —                                                                                     | `MirrorStatus`     | Desktop Mode only (`400` in Web Mode). Runs the configured Readable Mirror immediately and updates `mirror-state.json`. |
| GET    | `/draft`            | —                                                                                     | `Draft \| null`    | The one crash draft of the open card (config dir, ADR-0024). |
| PUT    | `/draft/:card_id`   | `{ board_id, base, draft, saved_at }`                                                 | 204                | Replaces the draft (`400` for unsafe ids / non-objects). |
| DELETE | `/draft/:card_id`   | —                                                                                     | 204                | Deletes the draft only if it is that card's. |

### Change polling & data-tree health

| Method | Path        | Response                                  | Description |
| ------ | ----------- | ----------------------------------------- | ----------- |
| GET    | `/changes`  | `{ mtime: number }`                       | Newest file mtime in `DATA_DIR`. The UI polls this every 15 s and only refetches when it changes — so external edits (rsync, Syncthing, etc.) flow through cheaply. |
| GET    | `/warnings` | `{ warnings: { kind, path, message }[] }` | Everything in the data tree the app can't use (ADR-0040): `kind` ∈ `unreadable`, `hidden`, `conflict`, `leftover`, `unexpected`; `path` relative to `DATA_DIR`, `/`-separated, dirs end in `/`. Refreshed on every `/changes` change and shown grouped in `WarningBanner`. |
| POST   | `/cleanup`  | `{ removed: number }`                     | Deletes exactly the `leftover` entries (past the 5-minute grace); never conflicts, hidden, unexpected or unreadable entries. |

### Boards

| Method | Path                     | Body                                        | Response      | Description |
| ------ | ------------------------ | ------------------------------------------- | ------------- | ----------- |
| GET    | `/boards?today=YYYY-MM-DD` | —                                         | `Board[]`     | Active boards (by `position`) with `stats` `{ cards, overdue, edited_at }`; `overdue` counts due dates before `today`. |
| GET    | `/boards/archive`        | —                                           | `Board[]`     | Archived boards |
| POST   | `/boards`                | `{ title }`                                 | `Board` (201) | Create board |
| GET    | `/boards/:id`            | —                                           | `BoardDetail` | Board with nested lists, cards, and labels |
| PUT    | `/boards/:id`            | `{ title?, color?, archived?, mode? }`      | `Board`       | `color` `#RRGGBB` or `null` to clear; `mode` ∈ `kanban`, `notes`. Archiving must precede deletion. |
| PUT    | `/boards/order`          | `{ ids: string[] }`                         | 204           | Renumber active boards 1.0, 2.0, … in the given order |
| DELETE | `/boards/:id`            | —                                           | 204           | Permanently delete (`400` if not archived) |
| GET    | `/boards/:board_id/archive` | —                                        | `Card[]`      | Archived cards on a board, newest archival first |

### Labels

| Method | Path                             | Body                        | Response      | Description |
| ------ | -------------------------------- | --------------------------- | ------------- | ----------- |
| POST   | `/boards/:board_id/labels`       | `{ name, color? }`          | `Label` (201) | Create label (`#RRGGBB` optional, auto-assigned pastel when omitted); a same-named label (case/space/dash-insensitive) is returned instead (200) |
| PUT    | `/labels/:id`                    | `{ name?, color?, merge? }` | `Label`       | Rename and/or recolour; renaming onto another label needs `merge: true` (`409` otherwise), then merges into it and returns the survivor |
| PUT    | `/boards/:board_id/labels/order` | `{ ids: string[] }`         | 204           | Reorder labels (unlisted ids keep relative order at the end) |
| DELETE | `/labels/:id`                    | —                           | 204           | Delete label |

### Lists

| Method | Path                      | Body                                | Response     | Description |
| ------ | ------------------------- | ----------------------------------- | ------------ | ----------- |
| POST   | `/boards/:board_id/lists` | `{ title }`                         | `List` (201) | Add list to board |
| PUT    | `/lists/:id`              | `{ title?, position?, collapsed? }` | `List`       | Update title, position, and/or collapsed state |
| DELETE | `/lists/:id`              | —                                   | 204          | Delete list, archiving its cards as orphans (`409` when its folder holds files Synkban doesn't manage, e.g. conflict copies) |

### Cards

| Method | Path                    | Body                                                                                          | Response     | Description |
| ------ | ----------------------- | --------------------------------------------------------------------------------------------- | ------------ | ----------- |
| POST   | `/lists/:list_id/cards` | `{ title, label_ids?, due_date? }`                                                            | `Card` (201) | Add card (unknown/duplicate `label_ids` pruned) |
| PUT    | `/cards/:id`            | `{ title?, description?, position?, list_id?, label_ids?, archived?, due_date?, checklist? }` | `Card`       | Set `list_id` to move; `description` validated against `schema.json`; `due_date` `null` clears; `checklist` replaces the array (unique non-empty ids, non-empty text). Restoring an orphaned card requires `list_id`. |
| DELETE | `/cards/:id`            | —                                                                                             | 204          | Permanently delete (`400` if not archived) |
| GET    | `/cards/:id/history`    | —                                                                                             | `CardHistory` | `{ current, entries }`, newest first, ≤ 100 |
| GET    | `/cards/:id/pdf`        | —                                                                                             | PDF          | PDF/A-2u export, `Content-Disposition: attachment`, filename from the title |

### Attachments

| Method | Path                                        | Body                                        | Response           | Description |
| ------ | ------------------------------------------- | ------------------------------------------- | ------------------ | ----------- |
| POST   | `/cards/:card_id/attachments?filename=…`    | raw bytes (`Content-Type` header preserved) | `Attachment` (201) | Upload (max 50 MB, `413` on overflow; filename sanitized to a non-empty basename) |
| POST   | `/cards/:card_id/attachments/copy`          | `{ from_card, att_id }`                     | `Attachment` (201) | Copy another card's attachment |
| GET    | `/cards/:card_id/attachments/:att_id`       | —                                           | binary             | Download (RFC 5987 `Content-Disposition: attachment`) |
| GET    | `/cards/:card_id/attachments/:att_id/thumb` | —                                           | JPEG               | Thumbnail (`404` for non-image attachments) |
| DELETE | `/cards/:card_id/attachments/:att_id`       | —                                           | 204                | Remove attachment + thumbnail; strips inline references from the description |

### Error responses

```json
{ "error": "card title must not be empty" }
```

- `400` — a request field broke its rule (parsed into `fields.rs` types at extraction; the first broken field in body order wins and precedes any `404`, ADR-0038), or the action isn't allowed (deleting a non-archived board/card, restoring an orphan without `list_id`)
- `403` — Host/Origin guard (ADR-0034) or missing Desktop token
- `404` — resource not found
- `409` — label rename onto an existing name without `merge`; list folder holds unmanaged files
- `413` — attachment exceeds 50 MB
- `500` — IO error (disk full, permissions, etc.)

## Project Structure

```
tc/
├── backend/
│   ├── Cargo.toml                    # Rust dependencies
│   ├── src/
│   │   ├── main.rs                   # Thin entry point + `synkban export` CLI subcommand
│   │   ├── lib.rs                    # Server setup (web + desktop modes + mirror scheduler), routes, token auth, embedded static serving
│   │   ├── guard.rs                  # Host/Origin guard against cross-site requests and DNS rebinding (ADR-0034)
│   │   ├── config.rs                 # synkban.toml settings, config dir (SYNKBAN_CONFIG_DIR)
│   │   ├── drafts.rs                 # Crash draft of the open card (ADR-0024)
│   │   ├── models.rs                 # Data structs + API DTOs (ts-rs in tests)
│   │   ├── fields.rs                 # Validated request field types (ADR-0038)
│   │   ├── errors.rs                 # AppError → HTTP error responses
│   │   ├── schema.rs                 # Description validator driven by frontend/src/editor/schema.json
│   │   ├── doc/                      # Typed, lenient description read model shared by PDF and mirror (ADR-0036)
│   │   ├── pdf.rs, pdf/              # PDF/A export: layout engine, card sections, per-content renderers, fonts (ADR-0012)
│   │   ├── mirror/                   # Readable Mirror HTML exporter, manifest, canonical path guards, Desktop status (ADR-0035)
│   │   ├── icon_font.rs, icon_font/  # Synkban Icons COLRv0 font, generated from design.rs by a golden test (ADR-0041)
│   │   ├── golden.rs                 # Golden-file assertions (UPDATE_GOLDEN=1)
│   │   ├── ts_bindings.rs            # Exports API types to frontend/src/shared/generated/api.ts (ADR-0037)
│   │   ├── store/                    # The only data I/O (ADR-0001)
│   │   │   ├── mod.rs                # Re-exports the flat public API
│   │   │   ├── paths.rs              # Path helpers + check_id (no I/O)
│   │   │   ├── io.rs                 # JSON read/write, atomic writes, file-op tracking, mtime walk
│   │   │   ├── walk.rs               # The only enumerator of boards/lists/card files
│   │   │   ├── names.rs              # Pure entry-name rules: ids, conflict copies, noise, temp files
│   │   │   ├── health.rs             # GET /api/warnings scan (typed data-tree warnings)
│   │   │   ├── boards.rs             # Board CRUD + BoardFile (on-disk shape)
│   │   │   ├── labels.rs             # Label CRUD (stored inside board.json)
│   │   │   ├── lists.rs              # List CRUD (delete archives contained cards)
│   │   │   ├── cards.rs              # Card CRUD, history, archive/orphan logic
│   │   │   ├── card_index.rs         # Cached card-location lookup
│   │   │   ├── attachments.rs        # Attachment binaries + thumbnails + sidecar metadata
│   │   │   ├── image_refs.rs         # Inline image references in descriptions (ADR-0020)
│   │   │   ├── mirror_snapshot.rs    # Read-only workspace snapshot for Readable Mirror
│   │   │   └── gc.rs                 # Garbage plan: startup reconcile, POST /api/cleanup, leftover warnings
│   │   └── handlers/                 # Thin: extract, call store, return JSON
│   │       ├── boards.rs             # Boards, change poll, warnings, cleanup, archive
│   │       ├── labels.rs, lists.rs   # Label and list handlers
│   │       ├── cards.rs              # Cards, history, PDF, attachments
│   │       ├── drafts.rs             # Crash draft
│   │       ├── mirror.rs             # Desktop-only POST /api/mirror/run
│   │       └── settings.rs           # Settings GET/PUT
│   ├── tests/                        # integration.rs (HTTP-level), keep_alive.rs, golden/ (PDF + mirror goldens)
│   └── static/                       # (gitignored) frontend build output copied here before cargo build
│
├── frontend/
│   ├── package.json                  # Node dependencies (SolidJS, ProseMirror, Vite)
│   ├── vite.config.ts                # Vite config: port 3000, proxy /api → :8080
│   ├── vitest.config.ts              # Vitest config (node default, jsdom per-test via directive)
│   ├── playwright.config.ts          # e2e: release binary on :8091 (+ :8092–8094 for settings, drafts, warnings)
│   ├── playwright.screenshots.config.ts, screenshots/  # docs/images/ generator (generate-screenshots.sh)
│   ├── playwright.demo.config.ts, demo/                # demo.gif recording (record-demo.sh)
│   ├── e2e/                          # Playwright end-to-end tests (ADR-0018)
│   └── src/
│       ├── index.tsx                 # App bootstrap, router setup, Electron detection
│       ├── App.tsx                   # Layout shell (header + content + label drawer trigger)
│       ├── LabelDrawerContext.tsx    # Label-drawer open/close state
│       ├── BoardHeaderContext.tsx    # Header board title, inline rename, page actions
│       ├── assets/                   # synkban-icons.ttf (generated, ADR-0041)
│       ├── pages/
│       │   ├── Home.tsx              # Board grid: create / archive / restore / reorder
│       │   └── Board.tsx             # Board view coordinator (Kanban or Notes mode)
│       ├── board/                    # Board.tsx primitives (create… hooks) and board-only logic
│       │   ├── boardStore.ts         # The open board as a store; writes apply responses (ADR-0039)
│       │   ├── boardUpdates.ts       # Pure helpers applying responses to a BoardDetail
│       │   ├── notesSelection.ts     # Mode, Notes tab/card selection, pane leave guards
│       │   ├── boardFilter.ts        # Filter state + filtered lists
│       │   ├── boardCycling.ts       # All boards (dock) + `,`/`.` cycling
│       │   ├── boardShortcuts.ts     # Board keymap
│       │   ├── cardArchive.ts        # Archived-cards panel state
│       │   ├── crashDraft.ts         # Reopen the crash draft's card
│       │   ├── labelActions.ts       # Label drawer writes (merge confirm)
│       │   ├── listDrag.ts           # List drag placeholder + drop position
│       │   ├── neighborCard.ts       # Card focused after archiving
│       │   ├── positions.ts          # Fractional indexing math
│       │   ├── filter.ts             # Card-filter predicate
│       │   ├── focusRestoration.ts   # Card focus after moves, adds, archives, polls (ADR-0010)
│       │   └── boardView.ts, notesView.ts, listFocus.ts, quickAdd.ts
│       ├── card/                     # Card detail logic: content/draft, checklist, due dates, history diff, file drop, image refs
│       ├── home/                     # Home-only helpers: gridNav, latestQueue
│       ├── components/
│       │   ├── Card.tsx, List.tsx, AddForm.tsx, QuickAddPreview.tsx, RenameInput.tsx
│       │   ├── NotesView.tsx         # Notes mode: List Tabs, master list, CardDetail pane (ADR-0022)
│       │   ├── CardDetail.tsx        # Card modal / Notes pane (composes the sections below)
│       │   ├── DetailRow.tsx, CardLabelSection.tsx, DueDateSection.tsx, DuePicker.tsx, ChecklistSection.tsx, AttachmentsSection.tsx
│       │   ├── EditorSearchBar.tsx   # Find & replace bar in the description (ADR-0029)
│       │   ├── HistoryDialog.tsx, ExportPdfDialog.tsx, ImagePreviewOverlay.tsx, UnsavedDialog.tsx, ConfirmDialog.tsx
│       │   ├── LabelDrawer.tsx       # Right-side label drawer
│       │   ├── ArchivePanel.tsx      # Archived cards/boards (restore/delete)
│       │   ├── FilterBar.tsx         # Text, due-date range and label filter
│       │   ├── BoardHeaderControls.tsx, BoardColorPicker.tsx, BoardDock.tsx, BoardLoadError.tsx
│       │   ├── SettingsDialog.tsx    # Appearance, startup view, data folder, Readable Mirror
│       │   ├── NetworkBanner.tsx     # Server unreachable / reconnect (ADR-0026)
│       │   ├── WarningBanner.tsx     # Data-tree warnings grouped by kind, Clean up for leftovers
│       │   └── ShortcutHelp.tsx      # ? help dialog
│       ├── editor/                   # ProseMirror description editor (schema.json shared with backend/src/schema.rs)
│       │   ├── proseEditor.ts        # createCardEditor() and plugins
│       │   ├── schema.json, schema.ts
│       │   ├── editorMenu.ts, editorToolbar.ts, popupMenu.ts, menuNav.ts, textStyles.ts, editorSearch.ts, lists.ts, links.ts, autolink.ts, tables.ts, tableBar.ts, footnotes.ts, highlights.ts, alerts.ts, iconCodes.ts (status-icon input rule + picker), imagePicker.ts, pasteImages.ts, …
│       │   ├── __snapshots__/        # Editor DOM goldens (editorSnapshots.test.ts)
│       │   └── lua/                  # Runnable Lua blocks (ADR-0028)
│       │       ├── luaBlock.ts       # ProseMirror NodeView, Run/Clear controls, and shortcuts
│       │       ├── luaSyntax.ts, luaCompletionPopup.ts  # Tokenizer, syntax decorations, autocomplete
│       │       ├── luaEval.ts        # Sandboxed wasmoon factory helper + FNV-1a code hash
│       │       ├── luaRunner.ts      # 1.5s timeout worker manager + Node test fallback
│       │       └── luaWorker.ts      # Module Web Worker running Lua 5.4 WASM
│       ├── shared/                   # Cross-cutting modules
│       │   ├── api.ts                # The only backend access (ApiError, reportActionError, …)
│       │   ├── types.ts              # Re-exports generated API types + frontend-only Draft
│       │   ├── generated/api.ts      # API DTO types generated from models.rs (never hand-edited)
│       │   ├── platform.ts           # Accelerator key per platform (ADR-0008)
│       │   ├── shortcutRouter.ts, boardInput.ts, rovingFocus.ts, mdInput.ts
│       │   ├── focusTrap.ts, dialogKeys.ts, overlayLayers.ts, modalDialog.ts, floatingPopup.ts  # Dialogs and overlays (ADR-0009, ADR-0033)
│       │   ├── changePoller.ts, networkTolerant.ts  # Polling and outage tolerance (ADR-0026)
│       │   ├── storeResource.ts      # createResource in a store, reconciled by id
│       │   ├── settings.ts, theme.ts, colorContrast.ts
│       │   ├── iconCodes.ts          # Icon codes → status icons; plain-input handlers (titles, Filter Bar)
│       │   ├── warnings.ts           # Warning grouping + session dismissal
│       │   ├── touchDrag.ts, dragTypes.ts, reorder.ts
│       │   └── timeAgo.ts, confirm.tsx
│       ├── *.test.ts                 # Vitest unit tests, next to their module
│       └── styles/app.css            # All styles
│
├── electron/
│   ├── main.js                       # Electron main process (spawns Rust binary with token auth)
│   ├── preload.js, window-state.js   # Renderer bridge; window geometry restore (ADR-0019)
│   └── package.json                  # electron-builder config + extraResources
│
├── docs/                             # User guide, technical reference, ADRs, images, export examples
├── site/                             # Static website (site/build.sh assembles it)
├── build.sh, run.sh                  # Build (web by default; `--desktop` packages Electron); build + run
├── generate-screenshots.sh, record-demo.sh  # docs/images/*.png and demo.gif
├── docker-build.sh, Dockerfile       # Multi-stage: node → rust → debian-slim
├── rust-toolchain.toml               # Pinned Rust toolchain
└── .github/workflows/                # ci.yml (fmt + clippy), release.yml (v* tags), pages.yml (site)
```

## Architecture Notes

### Frontend rendering

SolidJS uses fine-grained reactivity — no virtual DOM. Components use `createResource` for async data fetching; the open board and Home's board list live in a store (`createStoreResource`) that writes update from their responses and refetches `reconcile` by id, so only changed rows re-render (ADR-0039). Component-level state is split: `Board.tsx` is the coordinator (signals + handlers + global keyboard), while presentation lives in focused leaf components (drawer, modals, filter bar, etc.) so each file stays small and testable.

### Drag-and-drop

Uses native HTML5 drag-and-drop API (no library). Cards store their ID and source list ID in `dataTransfer`. On drop, the new position is calculated as the midpoint between the neighboring cards' positions (see `positions.ts`). List reordering works the same way using X-axis position.

### Change polling

`GET /api/changes` returns the newest file mtime in `DATA_DIR`. The UI polls every 15 seconds and only refetches when mtime moves, so external edits (rsync, Syncthing) flow through cheaply.

### Rich text editor

ProseMirror configured in `frontend/src/editor/proseEditor.ts` against `frontend/src/editor/schema.json` (shared with the Rust validator in `backend/src/schema.rs`). The menu is customised via `editorMenu.ts`: Plain/Code/Lua block/H1–H3 styles, inline bold/italic/code, highlights, links, inline images, footnotes, alerts, bullet/ordered list conversion (`lists.ts`), and tables/matrices. Documents are serialised to JSON and stored in the card's `description` field. ProseMirror is inherently safe — it constructs DOM from a schema-validated document model, never from raw HTML strings.

Runnable **`lua_block`** nodes are implemented in native ProseMirror (`luaSyntax.ts` + `luaBlock.ts`, no CodeMirror) so short calculations, scratchpads, and note helpers stay fast and lightweight inside cards and Notes panes. Clicking **Run** or pressing `Cmd/Ctrl + Enter` evaluates Lua 5.4 inside a sandboxed `wasmoon` Web Worker (`luaWorker.ts` + `luaEval.ts` + `luaRunner.ts`) with a 1.5 s wall-clock timeout and persists `{ output, error, ran_hash }` back into the node attributes. See [ADR-0028](adr/0028-lua-blocks.md) for the full design and trade-offs.

In-description **Find & Replace** is implemented as a custom ProseMirror plugin (`editorSearch.ts`) paired with a docked SolidJS bar (`EditorSearchBar.tsx`) mounted inside `.editor-wrapper` beneath `.ProseMirror-menubar`. It computes block-scoped matches with a `charOffset → docPos` map (matching across inline marks, tables, and `lua_block` nodes without crossing block or image boundaries), supports switchable case sensitivity and regular expressions with capture-group replacement, and applies **Replace all** in reverse document order inside a single undoable transaction. See [ADR-0029](adr/0029-editor-search-and-replace.md).

### Desktop mode

When packaged with `./build.sh --desktop`, Electron generates a UUID token at launch, spawns the Rust binary with that token (the binary resolves its data dir itself — see the [README](../README.md#configuration); a custom folder chosen in the in-app Settings dialog is persisted in `~/.config/synkban/synkban.toml` and applied after a relaunch), reads a random port from stdout, then opens a window pointing at the local server. Every request must present the token (cookie or `?token=` query param), so other apps on the same machine can't reach the UI. See `electron/main.js`, `electron/preload.js`, and `run_desktop_server` in `backend/src/lib.rs`.

**macOS "App is damaged" Error:**
Because the app is not code-signed with a Developer ID, macOS Gatekeeper may report manual `.dmg` / `.zip` downloads as "damaged" (installing via `brew install --cask waschmittel/synkban/synkban` clears the quarantine flag automatically). For manual installs, fix it by running:

```bash
sudo xattr -cr /Applications/Synkban.app
```

(Or run it on the `.dmg` / `.zip` content before moving to Applications).

### Static file embedding

The `include_dir!` macro embeds the entire `backend/static/` directory into the binary at compile time. The `serve_embedded` handler serves these files with correct MIME types, falling back to `index.html` for client-side routes (SPA fallback).

## Data storage

Data is stored as JSON files in a nested directory structure under `DATA_DIR` (see the [README](../README.md#configuration) for how the effective `DATA_DIR` is resolved):

```
data/
└── boards/
    └── {board-id}/
        ├── board.json
        ├── lists/
        │   └── {list-id}/
        │       ├── list.json
        │       └── cards/
        │           └── {card-id}.json
        ├── archived_cards/                # orphaned cards (their list was deleted)
        │   └── {card-id}.json
        └── attachments/
            └── {card-id}/
                ├── {att-id}                # raw bytes (no extension)
                ├── {att-id}_thumb          # JPEG, only for image attachments
                └── {att-id}.json           # metadata sidecar — source of truth, NOT the card JSON
```

Attachments are NOT stored in the card JSON. Each upload is a file trio (binary + optional thumbnail + `.json` sidecar); card responses populate `attachments` from the sidecars. A startup reconcile/GC (`store/gc.rs`) migrates legacy embedded metadata and drops orphaned/partial files (guarded by a 5-minute mtime grace window so in-flight syncs aren't mistaken for garbage).

Only `{id}.json` / `{id}/` entries holding that id are data (`store/names.rs`); anything else — conflict copies, strays — is reported by `GET /api/warnings`, never loaded (ADR-0040).

Empty parent directories (`lists/`, `archived_cards/`, `attachments/`, etc.) are cleaned up automatically when their last child is removed.

### board.json

```json
{
  "id": "uuid",
  "title": "My Board",
  "created_at": "2026-05-13 14:08:21",
  "labels": [{ "id": "uuid", "name": "Bug", "color": "#ffb3b3" }],
  "color": "#0079bf",
  "archived": false,
  "position": 1.0,
  "mode": "kanban"
}
```

### list.json

```json
{
  "id": "uuid",
  "board_id": "uuid",
  "title": "To Do",
  "position": 1.0,
  "created_at": "2026-05-13 14:08:21",
  "collapsed": false
}
```

### {card-id}.json

```json
{
  "id": "uuid",
  "list_id": "uuid",
  "title": "My Card",
  "description": "{\"type\":\"doc\",\"content\":[...]}",
  "position": 1.0,
  "created_at": "2026-05-13 14:08:21",
  "label_ids": ["uuid", "uuid"],
  "archived": false,
  "due_date": "2026-06-15",
  "checklist": [{ "id": "uuid", "text": "Step one", "done": false }],
  "history": [{ "at": "2026-05-12 09:30:00", "title": "Old title", "description": "", "label_ids": [], "due_date": null, "checklist": [], "attachments": [] }]
}
```

The `description` field stores a ProseMirror document as a JSON string. Empty descriptions are stored as `""`. ProseMirror is safe by design — it uses a schema-constrained document model, not raw HTML. `history` holds the last 100 saved versions (ADR-0005) and is stripped from API responses. `attachments` and `description_text` are **not** on disk in the card file — attachments come from their sidecars, `description_text` is derived from `description` at read time.

### Backup / Migration / Readable Mirror

Data is plain JSON files. To back up: copy the `data/` directory. To migrate: move the directory to the new host and point `DATA_DIR` at it. To generate a read-only browser-browseable copy (`index.html` + semantic card HTML + attachments), run `synkban export <output-dir>` or configure **Settings → Readable mirror** in Desktop Mode.

### Position field

Lists and cards use a `position: f64` field for ordering. New items get `max_position + 1.0`. Reordering sets position to the midpoint between neighbors (fractional indexing). This avoids bulk-updating all positions on every reorder.

## Testing

```bash
# Backend: format, lint, unit + integration tests
cd backend && cargo fmt && cargo clippy --all-targets -- -D warnings && cargo test

# Frontend: types, unit tests (Vitest), build
cd frontend && npx tsc --noEmit && npx vitest run && npx vite build

# End-to-end (Playwright; boots the release binary on :8091 with temp data/config dirs)
cd frontend && pnpm run test:e2e
```

The e2e suite lives in `frontend/e2e/` (config `frontend/playwright.config.ts`; conventions in ADR-0018). It needs `backend/target/release/synkban` and `pnpm exec playwright install chromium` once per machine; `./build.sh` runs it automatically. Settings, drafts and warnings specs get dedicated servers (:8092–8094) because they change global state.

Backend tests live alongside the code (`#[cfg(test)] mod tests`), plus `backend/tests/integration.rs` for HTTP-level coverage. Frontend unit tests (`*.test.ts`) sit next to their modules.

**Goldens** — after an *intended* change, regenerate and review the diff:

| What | Regenerate |
| ---- | ---------- |
| PDF layout (`backend/tests/golden/*.txt`) | `UPDATE_GOLDEN=1 cargo test --lib pdf` |
| Example PDFs (`docs/export-examples/`) | `UPDATE_EXAMPLES=1 cargo test --lib examples` |
| Readable Mirror HTML (`backend/tests/golden/mirror/`) | `UPDATE_GOLDEN=1 cargo test --lib mirror` |
| Icon font (`frontend/src/assets/synkban-icons.ttf`, `docs/icon-font-preview.svg`) | `UPDATE_GOLDEN=1 cargo test --lib icon_font` |
| API types (`frontend/src/shared/generated/api.ts`) | `UPDATE_GOLDEN=1 cargo test --lib ts_bindings` |
| Editor DOM (`frontend/src/editor/__snapshots__/`) | `npx vitest run -u` |

**Docs media** (before a release): `./generate-screenshots.sh` (needs `pdftoppm`) rewrites `docs/images/*.png`; `./record-demo.sh` (needs `ffmpeg`) rewrites `demo.gif`. Both run against the release binary with throwaway data.
