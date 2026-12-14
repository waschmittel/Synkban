# AGENTS.md — Agent Instructions for Synkban

Local-first, syncable kanban board. Rust backend (Actix Web), SolidJS frontend, file-based JSON storage. Single binary with embedded frontend. Optional Electron desktop shell wraps the web UI in a native window.

Decisions and the *why* behind non-obvious behaviour live in **`docs/adr/`** — read the ADRs touching the area you work in (index below). Domain vocabulary: `UBIQUITOUS_LANGUAGE.md`.

## Platform support (REQUIREMENT)

macOS, Linux and Windows, as web app and as Electron app. Every feature — especially every shortcut — must work on all three with the platform's conventions: never hardcode ⌘/Ctrl (use `platform.ts`), no Alt chords, letters over punctuation, no platform-specific layout/file handling (ADR-0008). The release workflow builds all three; a change that only works on one is a bug.

## Build, run, test

```bash
./build.sh                # frontend, then backend (assets embedded), then Playwright e2e
./build.sh --skip-tests   # same without e2e
./build.sh --desktop      # Electron app → electron/dist/
./run.sh                  # build (no e2e), start the server, open the browser
# Development (two terminals)
cd backend && cargo run   # :8080
cd frontend && pnpm run dev  # :3000, proxies /api → :8080
cd electron && pnpm install && pnpm start   # desktop dev (needs the release binary)
```

After any change:
1. **Backend:** `cd backend && cargo fmt && cargo clippy --all-targets -- -D warnings && cargo build` — fmt-clean, zero clippy/compiler warnings (CI `ci.yml` enforces fmt + clippy). `cargo test` (PDF goldens: `UPDATE_GOLDEN=1 cargo test --lib pdf` after an *intended* layout change, review the diff).
   Readable Mirror goldens (`tests/golden/mirror/`): `UPDATE_GOLDEN=1 cargo test --lib mirror` after an *intended* HTML change, review the diff.
   Icon font (`frontend/src/assets/synkban-icons.ttf`, `docs/icon-font-preview.svg`): `UPDATE_GOLDEN=1 cargo test --lib icon_font` after changing `icon_font/design.rs`, look at the preview (ADR-0041).
   Lua completion docs (`src/editor/lua/generated/luaStdlibDocs.ts`): `cd frontend && node scripts/gen-lua-docs.mjs` after changing `luaNames.ts` (pinned LuaLS SHA in the script; ADR-0028).
   Generated API types (`frontend/src/shared/generated/api.ts`): `UPDATE_GOLDEN=1 cargo test --lib ts_bindings` after changing a DTO in `models.rs`, review the diff, then run the frontend checks (ADR-0037).
2. **Frontend:** `cd frontend && npx tsc --noEmit && npx vitest run && npx vite build`.
   Editor DOM goldens (`src/editor/__snapshots__/`, `editorSnapshots.test.ts`): `npx vitest run -u` after an *intended* DOM change, review the diff.
3. **E2E:** `cd frontend && pnpm run test:e2e` (boots `backend/target/release/synkban` on :8091 with temp dirs; needs `pnpm exec playwright install chromium` once). Conventions and caveats: ADR-0018.
4. **Smoke:** start the server; `curl localhost:8080/api/boards` returns `[]` on a fresh data dir.

- **Integration testing matters.** Extend e2e/golden/corner-case tests in the same change; improve tests rather than omit them. PDF-affecting changes add corner cases (ADR-0012); shortcut changes update `e2e/tooltips.spec.ts` (ADR-0008).
- `backend/static/` must exist for `cargo build` (dummy `index.html` for dev builds). Build order matters: frontend first.

## Working rules

- **Never commit or push on your own.** Leave changes in the working tree; commit only when the user explicitly asks.
- **Example PDFs must stay current.** Anything that can change PDF output (`backend/src/pdf*`, `backend/src/doc/`, fonts, description schema) needs its corner cases in `backend/src/pdf/tests/examples.rs::corner_cases()`, then `UPDATE_EXAMPLES=1 cargo test --lib examples` to regenerate `docs/export-examples/` (and look at them); `example_pdfs_are_up_to_date` fails when they are stale.
- **Keep docs in step.** When a change touches documented behaviour or a design decision, update the ADRs (`docs/adr/`), `UBIQUITOUS_LANGUAGE.md` for new/changed terms, `ShortcutHelp.tsx` + tooltips for shortcuts, and this file if architecture or workflow changes. A new design decision gets a new ADR (short: decision, **Why**, rules/consequences, considered and rejected); don't duplicate ADR content here.
- Use current versions of everything and pin them (dependencies, Docker images, GitHub Actions SHAs).
- Be brief in code and comments.

## Architecture

### Backend (`backend/src/`)

- **`store/`** is the only data I/O (ADR-0001): `paths.rs` (pure path helpers + `check_id`), `io.rs` (JSON, atomic writes — `write_atomic`, also used by `drafts.rs` and `mirror/` —, file-op tracking, warnings), `boards.rs`, `labels.rs`, `lists.rs`, `cards.rs` (history), `card_index.rs` (`CardLocation`), `attachments.rs`, `gc.rs` (garbage plan: startup reconcile, `POST /api/cleanup`, `leftover` warnings), `health.rs` (the `GET /api/warnings` scan), `names.rs` (pure entry-name rules: ids, conflict copies, noise, our temp files), `mirror_snapshot.rs`, `walk.rs` (the only enumerator of boards/lists/card files — what counts as one; other `read_dir`s walk attachment dirs, mtimes or the health/garbage scans). `mod.rs` re-exports a flat API.
- **Handlers** are thin: extract, call store, return JSON; mutating ones log action + file list. No field checks in handlers or store: request fields with a rule are `fields.rs` types (`BoardTitle`, `HexColor`, `DueDate`, `Position`, `Checklist`, …) parsed at extraction, store functions take them (ADR-0038).
- `models.rs` all types/DTOs (API DTOs derive `ts_rs::TS` in tests, ADR-0037; `ts_bindings.rs` exports them); `errors.rs` `AppError` (`NotFound`, `Io`, `TooLarge` 413, `BadRequest` 400, `Conflict` 409; `from_json_payload`/`from_query_payload` turn extraction errors into the rule's bare message); `config.rs` settings file (ADR-0002); `drafts.rs` the crash draft of the open card in the config dir (ADR-0024; `SYNKBAN_DRAFTS=0` turns it off for shared e2e servers); `schema.rs` ProseMirror description validator driven by `frontend/src/editor/schema.json` (ADR-0015); `doc/` the typed, lenient read model of descriptions that both exporters render from (`Description::parse`, footnote numbering, link safety, Lua staleness; ADR-0036); `pdf.rs` + `pdf/` PDF/A export (ADR-0012: `layout.rs` flow engine, `card.rs` card sections, `blocks`/`code`/`table`/`alert`/`images`/`footnotes` per content kind, `wrap`/`text`/`fonts`/`style` text and metrics, `render.rs` krilla replay); `mirror/` Readable Mirror HTML exporter + Desktop scheduler + `mirror-state.json` (ADR-0035); `icon_font.rs` the Synkban Icons colour font (`ICON_FONT`, owned by `frontend/src/assets/`), generated by a test from `icon_font/design.rs` (ADR-0041); static files via `include_dir!("$CARGO_MANIFEST_DIR/static")`.
- `lib.rs` exposes `run_server` (`DesktopMode(false)`) and `run_desktop_server` (`DesktopMode(true)`, token + random port, ADR-0003), both behind `guard.rs` (no CORS; Host/Origin check, ADR-0034); `main.rs` is a thin entry (including `synkban export <output-dir>`); `build.rs` is a no-op. `log_timestamp()` gives UTC `HH:MM:SS`.

### Frontend (`frontend/src/`)

- **SolidJS, not React**: `createSignal`/`createResource`/`Show`/`For`; never `useState`/`useEffect`; don't destructure props; `createMemo` for derived values. Router `@solidjs/router` (`index.tsx`, `pages/`).
- `shared/api.ts` is the only backend access (`ApiError`, `isNetworkError`, `isNotFoundError`, `serverUnreachable`, `onReconnect`, `reportActionError`; ADR-0026); `shared/types.ts` re-exports the API types generated from `models.rs` (`shared/generated/api.ts`, never hand-edited) and holds only frontend-defined shapes (`Draft`; ADR-0037). All styles in `styles/app.css` (no modules/Tailwind/CSS-in-JS). The `src/` root keeps only entries (`index.tsx`, `App.tsx`, contexts); every module lives in one folder, its `*.test.ts` next to it:
  - `pages/` `Home`, `Board` (coordinator; Kanban or Notes mode, ADR-0022: `NotesView` reuses `List`/`Card` as master and `CardDetail variant="pane"` as detail).
  - `components/` leaf and section components (cards, lists, CardDetail sections, dialogs, drawers, `NetworkBanner`, `WarningBanner`).
  - `board/` `Board`'s `create…` primitives (`boardStore` — the open board as a store, writes apply responses in place, ADR-0039; `boardUpdates` its pure helpers; `notesSelection`, `boardFilter`, `boardCycling`, `cardArchive`, `crashDraft`, `labelActions`, `boardShortcuts` keymap, `listDrag`) plus board-only logic: `focusRestoration` (ADR-0010), `boardView` (ADR-0021), `notesView` (ADR-0022), `quickAdd` (`#label`/`due:` tokens, ADR-0025), `listFocus` (ADR-0027), `positions`, `filter`.
  - `card/` card detail logic: `cardContent`/`cardDraft` (ADR-0024), `diff` (ADR-0005), `dueDate` (ADR-0023), `checklist`, `fileDrop`, `imageRefs`.
  - `editor/` ProseMirror description editor: `schema.json` (also compiled into `backend/src/schema.rs`), `schema`, `proseEditor`, `editorMenu`/`editorToolbar`/`popupMenu`, `editorSearch`, `links`, `tables`, `footnotes`, `highlights`/`alerts`, `iconCodes` (icon-code input rule), `pmHelpers`, … (ADR-0015–0017, 0020, 0029–0031, 0041); `editor/lua/` runnable Lua blocks (ADR-0028: `luaEval` sandbox + calculator mode, `luaRun` run/clear, `luaCommands` menu + keys, `luaSnippets`/`luaSnippetPicker`, `luaPrelude` helpers, `luaResults` line values, `luaErrors` hints, `luaNames`/`luaDocs` + `generated/` completion docs); DOM goldens in `editor/__snapshots__/`.
  - `home/` Home-only helpers (`gridNav`, `latestQueue`).
  - `shared/` cross-cutting: `platform`, `shortcutRouter`, `boardInput` (`isInInput`), `focusTrap`/`dialogKeys`/`overlayLayers`/`modalDialog`/`floatingPopup` (ADR-0009, ADR-0033), `changePoller`/`networkTolerant` (ADR-0026), `storeResource` (`createResource` reconciled by id, ADR-0039), `settings`/`theme` (ADR-0002/0013), `colorContrast` (ADR-0032), `iconCodes` (icon codes → status icons, plain-input handlers; ADR-0041), `touchDrag`/`dragTypes` (ADR-0011), `rovingFocus`, `scrollEdges` (edge fades, ADR-0022), `mdInput`, `reorder`, `timeAgo`, `confirm`.
- Contexts: `LabelDrawerContext` (`useLabelDrawer`), `BoardHeaderContext` (`useBoardHeader`; pages `registerActions({ toggleHelp, commitRename })` for the header's buttons), wrapped in `App.tsx`; `BoardStoreProvider` (`useBoardStore`) inside `Board`. Cross-component calls are explicit (context methods, callbacks, `CardDetailControl`), never document-wide `CustomEvent`s.
- Inputs auto-focus with `ref={(el) => requestAnimationFrame(() => el.focus())}`, not `autofocus`. Focus styles use `:focus`, not `:focus-visible` (Safari/WebView).
- Card/label titles support `**bold**`/`*italic*` via `renderTitle()` (`innerHTML`; stored as markdown) and `handleMarkdownShortcut` on plain inputs.
- Board colour: `--board-color` set from `Board.tsx`; `.app-header` always keeps white text/icons (capping only excessive header lightness via `oklch(from var(--board-color) min(l, 0.54) c h)` light / `min(l, 0.62)` dark with full chroma), Home tiles (`.board-card--light`) preserve the user's colour and adapt ink via WCAG luminance, floating board controls (`.add-list-wrapper`, `.board-page .loading`) use real surfaces / `--color-text` rather than translucent white on `.board-page`, and highlights (`.card:focus`, `.card--selected`, `::selection`, `--color-accent`) stay close to `--board-color` (ADR-0013, ADR-0032). `BoardColorPicker` is a native colour input (live preview, commit on change, reset). Board rename is inline in the header (`BoardHeaderContext`, `commitRename` action). The `.board-dock` pill must stay capped and scrollable (`max-width`, `overflow-x: auto`, active dot scrolled into view) — uncapped it hung off both edges past ~60 boards (`e2e/board.spec.ts`).

### Decisions index (`docs/adr/`)

| ADR | Topic |
|---|---|
| 0001 | JSON files, no database, `store/` |
| 0002 | Settings server-side (`synkban.toml`) |
| 0003 | Electron shell, token auth, title bar |
| 0004 | Attachments as sidecars + GC |
| 0005 | Card history snapshots |
| 0006 | Archive before delete |
| 0007 | Card content saved atomically |
| 0008 | Accelerator shortcuts, key selection |
| 0009 | Dialog focus & key ownership |
| 0010 | Board updates keep focus & typing |
| 0011 | Native drag & drop |
| 0012 | PDF/A export |
| 0013 | Dark mode |
| 0014 | Labels |
| 0015 | Editor: document model & links |
| 0016 | Editor menu & text styles |
| 0017 | Editor tables |
| 0018 | Testing conventions |
| 0019 | Window geometry restore |
| 0020 | Inline image attachments in the description |
| 0021 | Board view (active card, scroll) remembered per session |
| 0022 | Notes mode (lists as tabs, inline card pane, text measure) |
| 0023 | Due dates: wording, keyboard-first picker |
| 0024 | Crash safety: the open card's draft |
| 0025 | Quick-add tokens, collapsed lists, due filter |
| 0026 | Network and server error handling |
| 0027 | Sticky vertical row navigation |
| 0028 | Runnable Lua blocks (native ProseMirror + `wasmoon` worker) |
| 0029 | Description editor find & replace (`editorSearch.ts`) |
| 0030 | Numbered footnotes (`footnotes.ts`, per-page PDF placement, Insert dropdown) |
| 0031 | Semantic text highlights (`highlights.ts`) and dedicated alert blocks (`alerts.ts`) |
| 0032 | Adaptive contrast for board & label colours, board-matched highlights, and manual label colours (`colorContrast.ts`) |
| 0033 | Top-layer overlays: `<dialog>.showModal()` (`modalDialog.ts`) and `popover="manual"` (`floatingPopup.ts`) |
| 0034 | No CORS; Host/Origin guard against cross-site and DNS rebinding (`guard.rs`, `ALLOWED_HOSTS`) |
| 0035 | Readable mirror (`mirror/`, `synkban export`, Desktop scheduler & manifest safety) |
| 0036 | Typed description read model (`doc/`): lenient parse at read, strict schema at write |
| 0037 | API types generated from `models.rs` (`ts-rs`, `shared/generated/api.ts`, freshness golden) |
| 0038 | Request fields parsed into validated types (`fields.rs`); persisted models stay lenient; first broken field in body order wins |
| 0039 | The open board is a store updated in place (`boardStore.ts`, `storeResource.ts`): writes apply responses, reloads reconcile |
| 0040 | Data-tree warnings (`health.rs`, `names.rs`): typed kinds, conflict copies never loaded, noise ignored, leftovers cleaned up on request |
| 0041 | Icon codes (`(/)` → ✅ …) and the generated colour font Synkban Icons (`icon_font.rs`, COLRv0, web/PDF/mirror) |

## Data model (summary)

```
Board → Labels (per board) ; Board → Lists → Cards ; Card.label_ids → Label ids
```

IDs UUIDv4; `position: f64` fractional. Card fields: `title`, `description` (ProseMirror JSON **string**, `JSON.stringify` on save / `JSON.parse` on load), `label_ids`, `due_date` (`YYYY-MM-DD`), `checklist`, `archived`/`archived_at`, `history` (stripped from responses), `attachments` (from sidecars, not in card JSON). Board: `archived`, `position`, `color`, `labels`, `mode` (`kanban`|`notes`). List: `collapsed`. New fields: `#[serde(default)]`.

```
data/boards/{board-id}/board.json
data/boards/{board-id}/lists/{list-id}/list.json
data/boards/{board-id}/lists/{list-id}/cards/{card-id}.json
data/boards/{board-id}/archived_cards/{card-id}.json
data/boards/{board-id}/attachments/{card-id}/{att-id}[ _thumb | .json ]
```

## API Endpoints

Errors are `{"error": "…"}`. Body and query fields are parsed into `fields.rs` types at extraction: a broken one is a 400 with the rule's message (e.g. `card title must not be empty`), the first broken field in body order wins, and it precedes any 404 (ADR-0038).

```
GET    /api/settings                          → SettingsResponse (startup_view, theme, last_board_id [self-healing: null when the board no longer exists/is archived], data_dir, configured_data_dir, default_data_dir, mirror_dir [Desktop only], mirror_schedule [Desktop only], mirror_status [Desktop only])
PUT    /api/settings  {startup_view?, theme?, last_board_id??, data_dir??, mirror_dir??, mirror_schedule?}  → SettingsResponse — writes ~/.config/synkban/synkban.toml; startup_view ∈ {overview,last}, theme ∈ {system,light,dark}, mirror_schedule ∈ {off,daily,weekly} (Rust enums, 400 otherwise; an unknown value in the toml reads as the default); mirror_* rejected (400) in Web Mode, validated against data_dir/config_dir overlap (400) in Desktop Mode; double-Option fields (last_board_id/data_dir/mirror_dir): null clears/reverts, absent leaves unchanged; data_dir/mirror_dir are trimmed and must not be blank. data_dir change needs a restart to take effect.
POST   /api/mirror/run                        → MirrorStatus (Desktop Mode only, else 400; runs configured Readable Mirror synchronously)
GET    /api/changes                          → { mtime: u64 } (newest file mtime, for poll efficiency)
GET    /api/warnings                          → { warnings: {kind, path, message}[] } (kind ∈ {unreadable,hidden,conflict,leftover,unexpected}; path relative to the data dir, `/`-separated, dirs end in `/`; sorted by kind, path; ADR-0040)
POST   /api/cleanup                           → { removed: number } (deletes exactly the `leftover` entries, past the 5-min grace; never conflicts/hidden/unexpected/unreadable)
GET    /api/boards?today=YYYY-MM-DD          → Board[] (non-archived only) with stats {cards, overdue (due < today), edited_at (newest mtime, ms)} (today calendar-validated, 400 otherwise)
GET    /api/boards/archive                   → Board[] (archived boards only)
POST   /api/boards          {title}          → Board (201; non-empty title required across board/list/card/label create & update, 400 otherwise)
GET    /api/boards/:id                       → BoardDetail (nested lists + cards + labels)
PUT    /api/boards/:id       {title?,color??,archived?,mode?} → Board — color #RRGGBB or null to clear; mode ∈ {kanban,notes} (400 otherwise)
PUT    /api/boards/order     {ids: string[]} → 204 — renumber active boards 1.0, 2.0, … in given order
DELETE /api/boards/:id                       → 204 (must be archived first, else 400)

POST   /api/boards/:bid/labels  {name, color?} → Label (201) — auto-assigns pastel color when omitted (`#RRGGBB` validated, 400 otherwise); a same-named one (case/space/dash-insensitive) is returned instead (200)
PUT    /api/labels/:id          {name?, color?, merge?} → Label — rename and/or change color (`#RRGGBB`, at least one required); renaming onto another label's name: 409 unless merge: true, then merges into it (cards relabelled) and returns the survivor
PUT    /api/boards/:bid/labels/order {ids: string[]} → 204 — reorder labels (unlisted ids keep relative order at the end, unknown ids ignored)
DELETE /api/labels/:id                       → 204

POST   /api/boards/:bid/lists {title}        → List (201)
PUT    /api/lists/:id    {title?,position?,collapsed?} → List
DELETE /api/lists/:id                        → 204 (409 when its folder holds files Synkban doesn't manage — conflict copies, strays; ADR-0040)

GET    /api/boards/:bid/archive              → Card[] (archived cards, sorted by archival date desc)

POST   /api/lists/:lid/cards {title, label_ids?, due_date?} → Card (201; due_date calendar-validated, unknown/duplicate label_ids pruned)
PUT    /api/cards/:id  {title?,description?,position?,list_id?,label_ids?,archived?,due_date?,checklist?} → Card (description validated against schema.json, due_date calendar-validated, checklist items require unique non-empty id + non-empty text; 400 otherwise)
DELETE /api/cards/:id                        → 204

GET    /api/draft                             → Draft | null (the one crash draft, config dir, ADR-0024)
PUT    /api/draft/:card_id  {board_id, base, draft, saved_at} → 204 — replaces it (400 for unsafe ids / non-objects)
DELETE /api/draft/:card_id                    → 204 — only if it is that card's

GET    /api/cards/:id/history                 → { current: CardContent, entries: HistoryEntry[] } (newest first, ≤100)
GET    /api/cards/:id/pdf                     → application/pdf (PDF/A-2u, Content-Disposition: attachment, filename from the card title)

POST   /api/cards/:cid/attachments?filename=… → Attachment (201) — raw body bytes, Content-Type header (filename sanitized to non-empty basename, 400 otherwise)
GET    /api/cards/:cid/attachments/:att_id    → binary (RFC 5987 Content-Disposition: attachment)
GET    /api/cards/:cid/attachments/:att_id/thumb → JPEG thumbnail (404 if not image)
POST   /api/cards/:cid/attachments/copy {from_card, att_id} → Attachment (201) — copies an attachment of another card
DELETE /api/cards/:cid/attachments/:att_id    → 204 (also strips inline references from the description)
```

## Adding things

- **Rust toolchain:** `rust-toolchain.toml` (repo root) pins the version plus `rustfmt`/`clippy`/`rust-analyzer`; rustup installs it on first use. Bump it together with the Dockerfile `rust:` tag. Run `cargo fmt` after editing `.rs` files; fix clippy findings rather than `#[allow]` (only with a reason).
- **Backend endpoint:** types in `models.rs` (derive `TS` in tests, list them in `ts_bindings.rs`, regenerate; ADR-0037; a field with a rule gets a `fields.rs` type, ADR-0038) → store function taking those types (re-export in `store/mod.rs`) → handler in `handlers/*.rs` → route in `main.rs` → `cargo fmt`/`clippy`/`build` (zero warnings) → integration test.
- **Frontend page:** component in `pages/`, route in `index.tsx`, `shared/api.ts` as needed (API types come from `models.rs`).
- **Frontend component:** `components/`, styles in `app.css`, import in parent.
- **Data model change:** `models.rs` (serde attributes decide the TS shape) → `UPDATE_GOLDEN=1 cargo test --lib ts_bindings` → store read/write → `shared/api.ts`; document breaking changes; consider PDF/diff/filter (ADR-0012, 0005). Description schema changes go through `doc/` before the renderers (ADR-0036).
- **Shortcut:** ADR-0008 checklist (tooltip, help dialog, tooltips spec).

## Common pitfalls

- Reading an errored SolidJS resource throws; guard it in effects (ADR-0010) and distinguish `isNotFoundError` from `isNetworkError` rather than falling back to empty/not-found states (ADR-0026).
- Concurrent requests must not overwrite newer global state (`api.ts` uses `seq > lastFailureSeq`), and pages must not trigger `refetch()` from `onReconnect` (causes a loop with sibling mount requests; ADR-0026).
- Board writes apply the server's response to the store (`store.updateCard(…)` etc.), not `refetch()`; reload only when the response doesn't carry the effect (label merge, archive restore), and it reconciles. Store rows are live proxies updated in place: effects must track the fields they use (the root never changes), copy arrays into local edit state, never mutate them (ADR-0039).
- E2E tests: wait for animations/`networkidle`, dialog/overlay focus (`toBeFocused()`) and close (`toHaveCount(0)`), arm `waitForEvent("filechooser")` before an awaited UI step when triggering via raw `keyboard.press()`, blur onto focusable elements inside `focusTrap`, use `expect.poll`/`toPass` for scroll, layout, drag-and-drop, and API persistence after UI mutations, and run the full `pnpm run test:e2e` suite after shared-UI/menu changes (ADR-0018).
- Position gaps are fine; don't normalise.
- Data is `{valid-id}.json` / `{valid-id}/` holding that id (`names.rs`); anything else in the tree is reported, never loaded — don't hand-roll `*.json` filters (ADR-0040).
- Card lookups go through `card_index.rs` (cached, verified by one `stat`, disk scan on miss); list and label lookups still scan boards — fine at this scale, don't add caches without measuring.
- Code that rewrites a card must use `read_card` (keeps history, ADR-0005).
- Top-level `.ProseMirror` block styles in `app.css` must not set horizontal `margin` shorthand (use `margin-block` / `margin-top` / `margin-bottom`): Notes mode centres every top-level block to `--text-measure` by default, except explicit wide-content exceptions (`table`, `pre`, `.lua-block`; ADR-0022).

## Docker

Multi-stage Dockerfile:
1. `node:26-trixie-slim` — frontend build
2. `rust:1.100.1-trixie` — backend build (with frontend assets in `static/`)
3. `debian:trixie-slim` — runtime (just the binary)

Persistent data: mount volume at `/app/data`. In CI the image doesn't build anything: `release.yml` replaces the `synkban-bin` stage (`--build-context synkban-bin=<dir>`) with the static musl binary of the Linux build jobs (`binary-linux-amd64` from the desktop build, `binary-linux-arm64` from a binary-only build on `ubuntu-24.04-arm`), one native runner per arch, pushed by digest and tagged as one manifest by `docker-manifest`.

## Release CI (GitHub Actions)

`.github/workflows/release.yml` builds the Electron desktop app for macOS, Linux, and Windows and publishes a GitHub Release whenever a tag matching `v*` is pushed. Workflow can also be run manually via `workflow_dispatch` (artifacts are uploaded but no Release is created unless the run was triggered by a tag).

- **Matrix** — `macos-latest`, `ubuntu-latest`, `windows-latest`, each running `./build.sh --desktop`, plus `ubuntu-24.04-arm` running `./build.sh --skip-tests` (binary only, for the arm64 Docker image). Linux job installs `libgtk-3-dev libxss1 libnss3 musl-tools` first and builds a static `*-unknown-linux-musl` backend binary; Windows uses Git Bash via `shell: bash`. Cargo registry + target dir are cached per-OS keyed on `Cargo.lock` + `backend/src/**`.
- **electron-builder targets** — declared in `electron/package.json` per-platform: macOS `dmg` + `zip` (explicitly `arm64` / `aarch64` only), Linux `AppImage` + `deb`, Windows `nsis`. `extraResources` is now per-platform too because the Windows binary is `synkban.exe`. `CSC_IDENTITY_AUTO_DISCOVERY=false` is set in the job env so unsigned builds work without an installed cert.
- **Release job** — depends on the build matrix, runs only when the trigger is a tag, downloads all artifacts and creates a GitHub Release via `softprops/action-gh-release@v2` with auto-generated notes; pre-release tags containing `-` (e.g. `v0.2.0-rc1`) mark the GitHub Release as a pre-release and omit `:latest` on GHCR.
- **Homebrew tap job** — depends on `release`, runs on stable `v*` tags only (skips pre-releases containing `-`), and pushes generated `Casks/synkban.rb` (macOS arm64 Desktop App with `preflight_steps` clearing `com.apple.quarantine`) to `waschmittel/homebrew-synkban` using `secrets.HOMEBREW_TAP_TOKEN`.
- **Cutting a release** — `git tag v0.2.0 && git push origin v0.2.0`. The workflow builds all three OSes in parallel, attaches the installers/zips to a new Release, updates the Homebrew cask (for stable tags), and publishes the multi-arch Docker image.

## Agent skills

### Issue tracker

Local markdown under `.scratch/<feature-slug>/`. See `docs/agents/issue-tracker.md`.

### Triage labels

Canonical names (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `UBIQUITOUS_LANGUAGE.md` (domain glossary) + `docs/adr/` at repo root. See `docs/agents/domain.md`.
