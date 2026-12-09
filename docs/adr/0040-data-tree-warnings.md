# Everything on disk the app can't use is a typed warning

`GET /api/warnings` walks the whole data tree (`store/health.rs`) and returns `{ warnings: Warning[] }`, each `{ kind, path, message }`: `path` relative to the data dir with `/` on every OS (dirs end in `/`), `message` saying what it is and what to do. Sorted by kind, then path. `WarningBanner` (Home and Board) groups them by kind with a headline each; leftovers get a **Clean up** button (`POST /api/cleanup`).

## Why

Only unparseable JSON used to be reported. Sync tools leave conflict copies next to the original (`X.sync-conflict-….json`); the walker loaded every `*.json`, so such a copy showed up as a second card with the same id (duplicate keys, edits going to `X.json` only). The startup GC deleted leftovers silently and only at startup, so anything left at runtime (crash, sync) was invisible, and it treated any unknown name in an attachment dir as a partial file — conflict copies included.

## Kinds

- **`unreadable`** — JSON that doesn't parse (or a dir that can't be listed); the entity is skipped.
- **`hidden`** — data on disk the app doesn't show: a board/list dir without `board.json`/`list.json` that holds files, a record whose `id` isn't the name it's stored under, the same card id stored in two places, an iCloud placeholder `.X.icloud` (iCloud offloaded `X`; reported at once).
- **`conflict`** — a sync-conflict or duplicate copy, anywhere in the tree (`names::conflict_original`): Syncthing `.sync-conflict-…`, Dropbox/Nextcloud/Seafile/Box `(… conflicted copy …)` / `(Case Conflict)`, ownCloud `_conflict-YYYYMMDD-HHMMSS`, Google Drive/Windows `(1)`, iCloud ` 2`, Finder ` copy`, Explorer ` - Copy`; OneDrive's `{name}-{HOST}` beside the original, or a record holding `{id}` stored as `{id}{suffix}`.
- **`leftover`** — exactly the garbage plan (`gc::plan`, ADR-0004); cleanup deletes these and nothing else.
- **`unexpected`** — any other entry the layout doesn't define.

## Rules

- **Names decide what is data** (`store/names.rs`, pure): a card file is `{id}.json`, `{id}` passing `check_id` and not a conflict name; board and list dirs likewise, holding a record with that id. Walkers (`walk.rs`, `load_attachments`) load nothing else, so the board view, the mirror, the card index and GC agree. A card name is matched exactly (`X.JSON` would read as a card only on case-insensitive file systems; it's reported with the fix).
- **Young entries may be in flight.** `hidden`, `unexpected` and `leftover` wait out `gc::GRACE` (5 minutes, by the newest file below a dir); empty dirs are never reported. Conflict copies and unreadable files are reported at once — our own writes never produce them.
- **Noise is ignored, not warned, and not descended into** (`names::is_noise`): every dotfile — no Synkban id starts with a dot, so they are OS, sync-tool, VCS or editor metadata (`.DS_Store`, `._*`, `.stfolder`, `.dropbox`, `.git`, rsync partials, …) — except our own temp files (`leftover`) and iCloud placeholders (`hidden`); plus the dotless names tools leave (case-insensitive): `Icon\r`, `Thumbs.db`, `ehthumbs*.db`, `desktop.ini`, `$RECYCLE.BIN`, Syncthing `~syncthing~*`, Resilio `*.!sync`. Garbage cleanup pairs an iCloud placeholder like the file it stands for, so the other half of an attachment, or an offloaded card's attachments, are never taken for garbage.
- **The data root holds `boards/` only** (settings, drafts and mirror state live in the config dir); anything else there that isn't noise is `unexpected`.
- **Whatever cleanup deletes is reported once, as the leftover** (an unreadable sidecar without its binary, a deleted card's dir with everything in it).
- **Cleanup never touches** `conflict`, `hidden`, `unexpected` or `unreadable` entries: they need a person to decide.
- **Deleting a list never takes them along:** `DELETE /api/lists/:id` answers 409, naming the files, when the list folder holds anything but `list.json`, its card files, noise or our temp files — including a card stored under another card's name, which archiving would overwrite (`lists::refuse_unmanaged_files`).
- **UI:** groups in the order conflict, hidden, unreadable, unexpected, leftover; five entries per group, then **Show N more**. Dismissal holds for the tab session (`sessionStorage`) and is undone when the set changes. **Clean up** failures go through `reportActionError` (ADR-0026). Warnings refresh on mount, Retry and every poll change.
- Covered by `names.rs`, `gc.rs`, `health.rs`, `walk.rs` unit tests, `tests/integration.rs` (`/api/warnings`, `/api/cleanup`), `shared/warnings.test.ts` and `e2e/warnings.spec.ts`.

## Considered and rejected

- **Auto-deleting or auto-merging conflict copies:** either copy may hold the edit the user wants; only they can tell.
- **Warning on noise:** OS and sync-tool metadata is unavoidable in a synced folder; a permanent banner would teach users to ignore it.
- **A list of known dotfile names:** never complete (every tool adds its own); since no data file starts with a dot, ignoring them all loses nothing but a warning about a stray dotfile.
- **Treating dotfiles as hidden data:** they aren't Synkban data, so "not shown" would be false; only iCloud placeholders are.
- **Loading conflict copies and deduplicating by id:** which copy wins is arbitrary, and edits would still go to only one file.
- **A separate leftover detector for warnings:** the warning would drift from what cleanup deletes.
