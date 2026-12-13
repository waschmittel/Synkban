# Ubiquitous Language

> Domain: **Synkban** — a local-first, syncable kanban board (Rust backend, SolidJS frontend, JSON files on disk, optional Electron shell). Use these terms in code, tests, docs and issues.

## Domain objects

| Term | Definition | Aliases to avoid |
| --- | --- | --- |
| **Board** | Top-level workspace owning ordered **Lists**, a **Label** palette and a colour (`board.json`) | Project, workspace |
| **List** | An ordered column on a **Board** holding **Cards** (`list.json`) | Column, lane, stack |
| **Card** | A unit of work in one **List**: title, description, labels, due date, checklist, attachments, history | Task, ticket, item |
| **Label** | Named, coloured tag defined per **Board** (auto-assigned from a pastel palette, customisable via swatch picker); cards reference it by id; array order = display order (ADR-0014, ADR-0032) | Tag, category |
| **Description** | A **Card**'s rich text: ProseMirror doc JSON stored as a string (ADR-0015); exporters read it through the lenient typed model `doc::Doc` (ADR-0036) | Body, notes |
| **Checklist** | The single flat list of **Checklist Items** (`id`, `text`, `done`) on a **Card**; card content (ADR-0007) | Subtasks, todo list |
| **Attachment** | A file on a **Card**, stored as binary + optional thumbnail + sidecar, never in card JSON (ADR-0004) | Upload, file |
| **Inline Image** | A reference in the description to an image **Attachment** of the same card; always valid (ADR-0020) | Embedded image, image URL |
| **Due Date** | Optional `YYYY-MM-DD` on a **Card** (a real calendar day; `fields::DueDate`, ADR-0038), shown as a colour-coded badge (relative within 7 days, else the date; ADR-0023) and in the detail as a chip opening the date picker | Deadline |
| **History** | Last 100 content snapshots of a **Card**, newest first via `/history` (ADR-0005) | Audit log, changelog |
| **Position** | Finite `f64` fractional index ordering boards, lists, cards (midpoint insertion; gaps are fine) | Index, rank |

## State and lifecycle

| Term | Definition | Aliases to avoid |
| --- | --- | --- |
| **Archived** | Soft-deleted **Board**/**Card**; hidden but restorable; must precede permanent deletion (ADR-0006) | Deleted, trashed |
| **Orphaned Card** | An archived **Card** whose **List** was deleted (`archived_cards/`); restoring needs a target `list_id` | Lost card |
| **Saved Card** | The persisted state of a **Card**; PDF export and history use it, never unsaved modal edits (ADR-0007) | Committed card |
| **Dirty** | The card modal has unsaved edits; closing goes through the unsaved guard; marked by a dot on the detail's card icon | Modified |
| **Draft** | The open card's unsaved edits — one per machine, in the config dir — so a crash loses nothing; app start reopens it only if the card is unchanged since (ADR-0024) | Autosave, backup, kept edits |
| **Warning** | A typed notice (`{kind, path, message}`, `/api/warnings`) about something on disk the app can't use; kinds: `unreadable`, `hidden`, `conflict`, `leftover`, `unexpected` (ADR-0040) | Error banner |
| **Hidden Data** | Data on disk the app doesn't show: a board/list folder without its marker file, a record stored under another id, the same card in two places, a file iCloud offloaded (`.X.icloud`) (`hidden` warning) | Missing data |
| **Sync Conflict** | A copy a sync tool (Syncthing, Dropbox, Nextcloud, …) left beside the original; never loaded, never deleted automatically (`conflict` warning) | Duplicate card |
| **Leftover** | Garbage cleanup deletes: a deleted card's attachments, a partial attachment, an interrupted save's temp file, older than the 5-minute grace (`leftover` warning, `POST /api/cleanup`, ADR-0004) | Orphan, junk |
| **Noise** | OS, sync-tool and VCS metadata — every dotfile except our temp files and iCloud placeholders, plus `Thumbs.db`, `desktop.ini`, … — ignored and never warned about | Leftover |
| **Network Banner** | Non-blocking alert (`NetworkBanner`) shown when the server is unreachable or a write fails, keeping loaded views intact (ADR-0026) | Warning |
| **Data Directory** | Root of all board files; resolved `--data-dir` > `DATA_DIR` > config > default (ADR-0002) | Storage folder |
| **Settings** | User preferences in `synkban.toml` (`startup_view`, `last_board_id`, `theme`, `data_dir`, `mirror_dir`, `mirror_schedule`), served by the backend | Preferences, config (for UI choices) |
| **Readable Mirror** | One-way, incremental export of saved boards, lists, cards, and attachments (`index.html` + `style.css` + semantic `card.html`), tracked by `.synkban-mirror.json`; scheduled in **Desktop Mode** or run via `synkban export` (ADR-0035) | Backup (implies point-in-time restore), sync folder |

## UI and interaction

| Term | Definition | Aliases to avoid |
| --- | --- | --- |
| **Accel** | The platform accelerator: Cmd on macOS, Ctrl elsewhere (ADR-0008) | Ctrl/Cmd, Mod (outside ProseMirror keymaps) |
| **Card Modal** | The detail dialog for a **Card** (`CardDetail`) with sections for title, labels, due date, description, checklist, attachments | Card detail page |
| **Kanban Mode** | A **Board** shown as lists side by side; cards open in the **Card Modal** (default) | Board view (that's ADR-0021's scroll/focus memory) |
| **Notes Mode** | A **Board** shown one list at a time: lists as **List Tabs**, the active list's cards as master, the selected card in the **Notes Pane**; stored per board (`mode`, ADR-0022) | Note view, document mode |
| **List Tab** | A **List** as a tab in **Notes Mode**; shows its card count, accepts dropped cards; the active one is the list's title (rename, delete) | — |
| **Notes Pane** | The inline card editor of **Notes Mode** (`CardDetail variant="pane"`): Save stays, Revert instead of Cancel | Detail view, sidebar |
| **Text Measure** | The 90ch cap on description prose; tables and code blocks may grow past it | Line length |
| **Label Drawer** | Right-side slide-out for managing **Labels** | Label panel |
| **Archive Panel** | Shared overlay (`ArchivePanel`) listing archived cards or boards with Restore/Delete | Trash |
| **Board Dock** | Fixed pill of dots at the bottom of a board to switch boards (`,`/`.`) | Pager |
| **Filter Bar** | Text, due-date (one of overdue / this week / until a day) and label filter below the board title bar (AND semantics) | Search bar |
| **Quick-add** | `#label` and `due:` tokens in a new card's title, applied on creation; labels matched ignoring case, spaces and dashes (ADR-0025) | Smart add, magic syntax |
| **Collapsed List** | A board-view **List** shown as a narrow strip (count, vertical title); stored in `list.json` (ADR-0025) | Minimised column |
| **Label Merge** | Renaming a **Label** onto another's name, after a confirmation: one label remains, all cards carry it; not undoable (ADR-0014) | — |
| **Editor Menu** | The context-sensitive `Accel+K` popup in the description editor: link, code, text style, table (ADR-0016) | Table menu, command palette |
| **Text Style** | Block type of a description paragraph: Plain text, Code block, Lua block, Heading 1–3 (never "H1") | Block type, format |
| **Lua Block** | Runnable Lua 5.4 scratchpad block (`lua_block`, ADR-0028) for short calculations and note helpers; runs on demand in a sandboxed Web Worker and persists `{ output, error, ran_hash, values }` | Script block, macro |
| **Line Value** | Calculator mode of a Lua Block: the value of a top-level expression line (or a computed `x = …`), shown after that line and persisted in `values` | Inline result, annotation |
| **Lua Snippet** | Ready-made code from the Lua menu's snippet picker: a *Calculation* (its value selected to type over) or a *Lua basic*, appended to the end of the current Lua Block; `luaSnippets.ts` | Template, cheat sheet |
| **Lua Helper** | Built-in function every Lua Block can call (`sum`, `round`, `days_until`, …; `luaPrelude.ts`); what it returns never changes | Prelude function, macro |
| **Footnote** | A numbered reference (`footnote_ref`) in the description linked by id to a definition (`footnote_def`) pinned at the bottom (`footnote_list`); ordered by first reference in the editor, restarting per page in exported PDFs (ADR-0030) | Endnote |
| **Icon Code** | One of eight typed codes (`(/)`, `(x)`, `(+)`, `(-)`, `(i)`, `(?)`, `(!)`, `(*)`) that turns into a **Status Icon** in the description or a card title (ADR-0041) | Emoticon, shortcode |
| **Status Icon** | The Unicode character an **Icon Code** inserts (✅ ❌ ➕ ⛔ ℹ ❓ ⚠ ⭐), drawn everywhere by the bundled colour font Synkban Icons (ADR-0041) | Emoji, smiley |
| **Highlight** | An inline `highlight` mark carrying one of 8 semantic color names (`yellow`, `orange`, `red`, `pink`, `purple`, `blue`, `green`, `gray`) that adapt to light, dark, and PDF surfaces (ADR-0031) | Marker, text background |
| **Alert** | A dedicated semantic callout block (`alert` node) of kind `note`, `tip`, `important`, `warning`, or `caution` with a colored accent bar, icon, and header (ADR-0031) | Admonition, callout |
| **Header Row** | First row of a description table; always the header, source of column alignment (ADR-0017) | Table head |
| **Matrix** | A description table (`attrs.matrix`) with an empty, uneditable top-left corner, centred headers on both the first row and first column, per-cell alignment, and a transpose action (ADR-0017) | Grid |
| **Overlay Layer** | An entry in the open-order stack of top-layer `<dialog>` modals and `popover="manual"` popups; traps yield to higher layers and opening a modal dismisses open popups (ADR-0009, ADR-0033) | Modal stack |
| **Desktop Mode** | Electron shell around the binary with token auth and a random port (ADR-0003) | Native app |
| **Web Mode** | Standalone binary serving the UI at `:8080` | Server mode |

## Relationships

- A **Board** has many **Lists** and **Labels**; a **List** has many **Cards**; a **Card** references **Labels** by id.
- Archiving a **List** is impossible — deleting one **Archives** its **Cards** (they become **Orphaned**).
- A **Card**'s **History** records content changes only, never moves or archiving.

## Flagged ambiguities

- "Delete" in the UI means **Archive** for boards and cards; permanent removal is "Delete permanently" and only exists in an **Archive Panel**.
- "Save" always means saving the **Card Modal** (or **Settings**), never autosave.
- **Readable Mirror** is not a restorable backup: permanent deletions in Synkban also prune items from the mirror on the next run, and the mirror cannot be imported back into Synkban (copy the **Data Directory** for backups).
