# Development

## Prerequisites

| Tool                              | Version | Purpose                                |
| --------------------------------- | ------- | -------------------------------------- |
| [Rust](https://rustup.rs/)        | 1.70+   | Backend compilation                    |
| [Node.js](https://nodejs.org/)    | 18+     | Frontend build                         |
| [Docker](https://www.docker.com/) | any     | Optional, for containerized deployment |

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
./build.sh
```

This script:

1. Builds the frontend (`pnpm install && pnpm run build` → `frontend/dist/`)
2. Copies `frontend/dist/` → `backend/static/`
3. Compiles the backend in release mode, embedding static files into the binary

Output: `backend/target/release/synkban` — a single binary you can copy anywhere and run.

## API Reference

Base URL: `/api`

### Settings & Readable Mirror

| Method | Path        | Body                                                                                          | Response           | Description                                                                                                                                                                                             |
| ------ | ----------- | --------------------------------------------------------------------------------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/settings` | —                                                                                             | `SettingsResponse` | Settings from `~/.config/synkban/synkban.toml` + effective/default data dir (plus Desktop-only `mirror_dir`, `mirror_schedule`, `mirror_status`). `last_board_id` self-heals if deleted/archived.       |
| PUT    | `/settings` | `{ startup_view?, theme?, last_board_id?, data_dir?, mirror_dir?, mirror_schedule? }`         | `SettingsResponse` | Writes config. `last_board_id`/`data_dir`/`mirror_dir` are double-Option (`null` clears/reverts). Mirror fields are rejected (`400`) in Web Mode and overlap-validated in Desktop Mode. `data_dir` change needs restart. |
| POST   | `/mirror/run` | —                                                                                           | `MirrorStatus`     | Desktop Mode only (`400` in Web Mode). Runs the configured Readable Mirror immediately and updates `mirror-state.json`.                                                                                   |

### Change polling

| Method | Path       | Response            | Description                                                                                                                                                                   |
| ------ | ---------- | ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/changes`  | `{ mtime: number }`        | Newest file mtime in `DATA_DIR`. The UI polls this every 15 s and only refetches the board when it changes — so external edits (rsync, Syncthing, etc.) flow through cheaply. |
| GET    | `/warnings` | `{ warnings: string[] }`   | Data-integrity warnings — relative paths of corrupt/unreadable JSON files the walker skipped. Polled alongside `/changes` and surfaced in a dismissible banner. |

### Boards

| Method | Path              | Body                            | Response      | Description                                                      |
| ------ | ----------------- | ------------------------------- | ------------- | ---------------------------------------------------------------- |
| GET    | `/boards`         | —                               | `Board[]`     | List active boards (sorted by `position` then `created_at` desc) |
| GET    | `/boards/archive` | —                               | `Board[]`     | List archived boards                                             |
| POST   | `/boards`         | `{ title }`                     | `Board` (201) | Create board                                                     |
| GET    | `/boards/:id`     | —                               | `BoardDetail` | Board with nested lists, cards, and labels                       |
| PUT    | `/boards/:id`     | `{ title?, color?, archived? }` | `Board`       | Update fields. Archiving must precede deletion.                  |
| PUT    | `/boards/order`   | `{ ids: string[] }`             | 204           | Renumber active boards 1.0, 2.0, … in the given order            |
| DELETE | `/boards/:id`     | —                               | 204           | Permanently delete (rejected with 400 if not archived)           |

### Labels

| Method | Path                             | Body                        | Response      | Description                                                                                             |
| ------ | -------------------------------- | --------------------------- | ------------- | ------------------------------------------------------------------------------------------------------- |
| POST   | `/boards/:board_id/labels`       | `{ name, color? }`          | `Label` (201) | Create label (color `#RRGGBB` optional, auto-assigned from 12-color pastel palette when omitted; 200 if same-named label exists) |
| PUT    | `/labels/:id`                    | `{ name?, color?, merge? }` | `Label`       | Rename and/or change label color (`#RRGGBB`); renaming onto another label requires `merge: true` (409 otherwise) |
| PUT    | `/boards/:board_id/labels/order` | `{ ids: string[] }`         | 204           | Reorder labels on the board                                                                             |
| DELETE | `/labels/:id`                    | —                           | 204           | Delete label                                                                                            |

### Lists

| Method | Path                      | Body                    | Response     | Description                                |
| ------ | ------------------------- | ----------------------- | ------------ | ------------------------------------------ |
| POST   | `/boards/:board_id/lists` | `{ title }`             | `List` (201) | Add list to board                          |
| PUT    | `/lists/:id`              | `{ title?, position? }` | `List`       | Update title and/or position               |
| DELETE | `/lists/:id`              | —                       | 204          | Delete list (archives any contained cards) |

### Cards

| Method | Path                        | Body                                                                              | Response     | Description                                                                                                                                                                        |
| ------ | --------------------------- | --------------------------------------------------------------------------------- | ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/boards/:board_id/archive` | —                                                                                 | `Card[]`     | List archived cards on a board                                                                                                                                                     |
| POST   | `/lists/:list_id/cards`     | `{ title }`                                                                       | `Card` (201) | Add card to list                                                                                                                                                                   |
| PUT    | `/cards/:id`                | `{ title?, description?, position?, list_id?, label_ids?, archived?, due_date?, checklist? }` | `Card`       | Update card fields. Set `list_id` to move; `due_date` accepts `null` to clear, omitted to leave unchanged; `checklist` replaces the whole array. Restoring an orphaned card (whose list was deleted) requires `list_id`. |
| DELETE | `/cards/:id`                | —                                                                                 | 204          | Permanently delete card (rejected with 400 if not archived)                                                                                                                        |

### Attachments

| Method | Path                                        | Body                                        | Response           | Description                                       |
| ------ | ------------------------------------------- | ------------------------------------------- | ------------------ | ------------------------------------------------- |
| POST   | `/cards/:card_id/attachments?filename=…`    | raw bytes (`Content-Type` header preserved) | `Attachment` (201) | Upload an attachment (max 50 MB, 413 on overflow) |
| GET    | `/cards/:card_id/attachments/:att_id`       | —                                           | binary             | Download (sets `Content-Disposition: attachment`) |
| GET    | `/cards/:card_id/attachments/:att_id/thumb` | —                                           | JPEG               | Thumbnail (404 for non-image attachments)         |
| DELETE | `/cards/:card_id/attachments/:att_id`       | —                                           | 204                | Remove attachment + thumbnail                     |

### Types

```typescript
interface Label {
  id: string;
  name: string;     // supports **bold** and *italic*
  color: string;    // hex
}

interface Attachment {
  id: string;
  filename: string;
  size: number;     // bytes
  content_type: string;
  created_at: string;
}

interface ChecklistItem {
  id: string;       // minted client-side
  text: string;
  done: boolean;
}

interface Board {
  id: string;
  title: string;
  created_at: string;
  color?: string;
  archived: boolean;
  archived_at?: string;   // UTC, set on archive
  position: number;
}

interface Card {
  id: string;
  list_id: string;
  title: string;            // supports **bold** and *italic*
  description: string;      // ProseMirror doc JSON or empty string
  description_text: string; // server-derived plain text (used by filter)
  position: number;
  created_at: string;
  label_ids: string[];
  archived: boolean;
  archived_at?: string;     // UTC, set on archive
  attachments: Attachment[];
  due_date?: string;        // YYYY-MM-DD
  checklist: ChecklistItem[];
}

interface ListWithCards {
  id: string;
  board_id: string;
  title: string;
  position: number;
  created_at: string;
  cards: Card[];
}

interface BoardDetail {
  id: string;
  title: string;
  created_at: string;
  color?: string;
  labels: Label[];
  lists: ListWithCards[];  // sorted by position
}
```

### Error responses

```json
{ "error": "Board not found" }
```

- `400` — bad request (validation: malformed date, deleting a non-archived board/card, restoring an orphaned card without `list_id`)
- `404` — resource not found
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
│   │   ├── mirror/                   # Readable Mirror HTML exporter, manifest, canonical path guards, Desktop status
│   │   ├── models.rs                 # Data structs + request/response types
│   │   ├── errors.rs                 # AppError → HTTP error responses
│   │   ├── store/                    # File-based JSON storage layer (modular)
│   │   │   ├── mod.rs                # Re-exports the flat public API + collect_warnings
│   │   │   ├── paths.rs              # Path helpers (no I/O)
│   │   │   ├── io.rs                 # JSON read/write, file-op + warning tracking, timestamps, mtime walk
│   │   │   ├── walk.rs              # The only fs::read_dir walker over the boards/ tree
│   │   │   ├── boards.rs             # Board CRUD + BoardFile (on-disk shape)
│   │   │   ├── labels.rs             # Label CRUD (stored inside board.json)
│   │   │   ├── lists.rs              # List CRUD (delete archives contained cards)
│   │   │   ├── cards.rs              # Card CRUD, archive/orphan logic
│   │   │   ├── card_index.rs        # Card-location lookup across the tree
│   │   │   ├── attachments.rs        # Attachment binaries + thumbnails + sidecar metadata
│   │   │   ├── mirror_snapshot.rs    # Read-only workspace snapshot for Readable Mirror
│   │   │   └── gc.rs                 # Startup reconcile/GC for attachment storage
│   │   └── handlers/
│   │       ├── mod.rs
│   │       ├── boards.rs             # Board + change-poll + archive handlers
│   │       ├── labels.rs             # Label handlers
│   │       ├── lists.rs              # List handlers
│   │       ├── cards.rs              # Card + attachment handlers
│   │       ├── mirror.rs             # Desktop-only POST /api/mirror/run
│   │       └── settings.rs           # Settings GET/PUT handlers
│   ├── tests/integration.rs          # Actix integration tests (HTTP-level)
│   └── static/                       # (gitignored) frontend build output copied here before cargo build
│
├── frontend/
│   ├── package.json                  # Node dependencies (SolidJS, ProseMirror, Vite)
│   ├── vite.config.ts                # Vite config: port 3000, proxy /api → :8080
│   ├── vitest.config.ts              # Vitest config (node default, jsdom per-test via directive)
│   ├── tsconfig.json                 # TypeScript strict mode, SolidJS JSX
│   ├── index.html                    # HTML entry point
│   └── src/
│       ├── index.tsx                 # App bootstrap, router setup, Electron detection
│       ├── App.tsx                   # Layout shell (header + content + label drawer trigger)
│       ├── LabelDrawerContext.tsx    # Label-drawer open/close state
│       ├── BoardHeaderContext.tsx    # Header board title + inline rename state
│       ├── shared/                   # Cross-cutting: api.ts (only backend access), types.ts (mirrors models.rs), platform, shortcuts, focus/dialog/overlay primitives, network tolerance, settings/theme, colours, drag
│       │   ├── api.ts                # Typed fetch wrapper for all API endpoints
│       │   ├── types.ts              # TypeScript interfaces matching backend models
│       │   ├── boardInput.ts         # isInInput guard (skip shortcuts inside inputs/modals)
│       │   ├── shortcutRouter.ts     # Global keyboard shortcut dispatch
│       │   ├── mdInput.ts            # **bold**/*italic* Ctrl+B/I shortcut helper
│       │   ├── changePoller.ts       # mtime poll protocol (Home + Board)
│       │   ├── networkTolerant.ts    # Resource fetchers that keep data across outages
│       │   ├── focusTrap.ts          # Dialog focus containment
│       │   ├── dialogKeys.ts         # Capture-phase dialog key-ownership stack
│       │   ├── overlayLayers.ts      # Overlay stacking registry & open notifications
│       │   ├── modalDialog.ts        # Top-layer <dialog>.showModal() + focusTrap wrapper
│       │   ├── floatingPopup.ts      # Top-layer popover="manual" positioning & dismissal
│       │   ├── rovingFocus.ts        # ↑↓ roving focus helper
│       │   ├── touchDrag.ts          # Touch drag-and-drop support
│       │   └── confirm.tsx           # Imperative confirm() helper
│       ├── editor/                   # ProseMirror description editor (schema.json shared with backend/src/schema.rs)
│       │   ├── proseEditor.ts        # createCardEditor() and plugins
│       │   ├── schema.json/.ts       # Document schema
│       │   ├── editorMenu.ts, editorToolbar.ts, editorSearch.ts, lists.ts, links.ts, autolink.ts, tables.ts, footnotes.ts, highlights.ts, alerts.ts, …
│       │   ├── __snapshots__/        # Editor DOM goldens (editorSnapshots.test.ts)
│       │   └── lua/                  # Runnable Lua blocks
│       │       ├── luaBlock.ts       # ProseMirror NodeView, Run/Clear controls, and shortcuts
│       │       ├── luaSyntax.ts      # Lua tokenizer, syntax decorations, and autocomplete popup
│       │       ├── luaEval.ts        # Sandboxed wasmoon factory helper + FNV-1a code hash
│       │       ├── luaRunner.ts      # 1.5s timeout worker manager + Node test fallback
│       │       └── luaWorker.ts      # Module Web Worker running Lua 5.4 WASM
│       ├── card/                     # Card detail logic: content/draft, checklist, due dates, history diff, file drop, image refs
│       ├── home/                     # Home-only helpers: grid navigation, latest-wins order queue
│       ├── pages/
│       │   ├── Home.tsx              # Board grid: create / archive / restore / reorder
│       │   └── Board.tsx             # Board view coordinator
│       ├── board/                    # Board.tsx primitives (create… hooks) and board-only logic
│       │   ├── notesSelection.ts     # Mode, Notes tab/card selection, pane leave guards
│       │   ├── boardFilter.ts        # Filter state + filtered lists
│       │   ├── boardCycling.ts       # All boards (dock) + `,`/`.` cycling
│       │   ├── boardShortcuts.ts     # Board keymap
│       │   ├── cardArchive.ts        # Archived-cards panel state
│       │   ├── crashDraft.ts         # Reopen the crash draft's card
│       │   ├── labelActions.ts       # Label drawer writes (merge confirm)
│       │   ├── listDrag.ts           # List drag placeholder + drop position
│       │   ├── neighborCard.ts       # Card focused after archiving
│       │   ├── boardWrites.ts        # write-then-refetch helpers
│       │   ├── positions.ts          # Fractional indexing math
│       │   ├── filter.ts             # Card-filter predicate
│       │   ├── focusRestoration.ts   # Card focus restoration across refetch
│       │   └── boardView.ts, notesView.ts, listFocus.ts, quickAdd.ts
│       ├── components/
│       │   ├── AddForm.tsx           # Reusable inline add form with auto-focus
│       │   ├── Card.tsx              # Draggable card with click-to-open (also exports renderTitle)
│       │   ├── List.tsx              # List column: cards, drag-drop, add card form
│       │   ├── CardDetail.tsx        # Card edit modal (composes the sections below)
│       │   ├── CardLabelSection.tsx  #   – assigned chips + picker
│       │   ├── DueDateSection.tsx    #   – ISO date input + native picker
│       │   ├── ChecklistSection.tsx  #   – flat checklist (persisted on card Save)
│       │   ├── AttachmentsSection.tsx #  – attachments list + upload
│       │   ├── ImagePreviewOverlay.tsx # – lightbox for image attachments
│       │   ├── UnsavedDialog.tsx     #   – Save/Discard/Cancel guard
│       │   ├── LabelDrawer.tsx       # Right-side label CRUD drawer
│       │   ├── ArchivePanel.tsx      # Shared archived-cards/boards modal (restore/delete)
│       │   ├── FilterBar.tsx         # Card filter (text + label chips)
│       │   ├── BoardColorPicker.tsx  # Header color button + grid dropdown
│       │   ├── BoardHeaderControls.tsx # Title-bar view switch, filter, archive, colour
│       │   ├── BoardLoadError.tsx    # Not found vs. unreachable board screen
│       │   ├── BoardDock.tsx         # Board switcher dots
│       │   ├── ConfirmDialog.tsx     # Reusable confirm/cancel dialog
│       │   ├── WarningBanner.tsx     # Data-integrity warning banner
│       │   └── ShortcutHelp.tsx      # ? help modal
│       ├── *.test.ts                 # Vitest unit tests, next to their module
│       └── styles/
│           └── app.css               # All styles: layout, cards, modal, drawer, ProseMirror editor
│
├── electron/
│   ├── main.js                       # Electron main process (spawns Rust binary with token auth)
│   └── package.json                  # electron-builder config + extraResources
│
├── frontend/e2e/                     # Playwright end-to-end tests (boots release binary on :8091)
├── build.sh                          # Production build (web by default; `--desktop` packages Electron)
├── docker-build.sh                   # Docker image build helper
├── Dockerfile                        # Multi-stage: node → rust → debian-slim
├── .github/workflows/release.yml     # macOS/Linux/Windows release workflow (triggered by v* tags)
└── .gitignore
```

## Architecture Notes

### Frontend rendering

SolidJS uses fine-grained reactivity — no virtual DOM. Components use `createResource` for async data fetching with built-in `refetch`. State changes trigger minimal DOM updates. Component-level state is split: `Board.tsx` is the coordinator (signals + handlers + global keyboard), while presentation lives in focused leaf components (drawer, modals, filter bar, etc.) so each file stays small and testable.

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
  "position": 1.0
}
```

### list.json

```json
{
  "id": "uuid",
  "board_id": "uuid",
  "title": "To Do",
  "position": 1.0,
  "created_at": "2026-05-13 14:08:21"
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
  "checklist": [{ "id": "uuid", "text": "Step one", "done": false }]
}
```

The `description` field stores a ProseMirror document as a JSON string. Empty descriptions are stored as `""`. ProseMirror is safe by design — it uses a schema-constrained document model, not raw HTML. `attachments` and `description_text` are **not** on disk in the card file — attachments come from their sidecars, `description_text` is derived from `description` at read time.

### Backup / Migration / Readable Mirror

Data is plain JSON files. To back up: copy the `data/` directory. To migrate: move the directory to the new host and point `DATA_DIR` at it. To generate a read-only browser-browseable copy (`index.html` + semantic card HTML + attachments), run `synkban export <output-dir>` or configure **Settings → Readable mirror** in Desktop Mode.

### Position field

Lists and cards use a `position: f64` field for ordering. New items get `max_position + 1.0`. Reordering sets position to the midpoint between neighbors (fractional indexing). This avoids bulk-updating all positions on every reorder.

## Testing

```bash
# Backend unit + integration tests
cd backend && cargo test

# Frontend unit tests (Vitest)
cd frontend && pnpm test

# End-to-end (Playwright; boots the release binary on :8091 with a temp DATA_DIR)
cd frontend && pnpm run test:e2e
```

The e2e suite lives in `frontend/e2e/` (config `frontend/playwright.config.ts`). It needs `backend/target/release/synkban` to exist and `pnpm exec playwright install chromium` once per machine; `./build.sh` runs it automatically.

Backend tests live alongside the code (`#[cfg(test)] mod tests` per storage submodule, plus `backend/tests/integration.rs` for HTTP-level coverage). Frontend unit tests cover utilities (`positions`, `filter`, `mdInput`, `boardInput`, `changePoller`, `rovingFocus`, `shortcutRouter`, `proseEditor`), the API client, and `renderTitle`.
