// Generated from backend/src/models.rs by ts-rs. Do not edit.
// Regenerate: cd backend && UPDATE_GOLDEN=1 cargo test --lib ts_bindings (ADR-0037).

export type Label = { id: string, name: string, color: string, };

export type ChecklistItem = { id: string, text: string, done: boolean, };

export type Attachment = { id: string, filename: string, size: number, content_type: string, created_at: string, };

/**
 * How a board is laid out (ADR-0022). Stored per board, synced with it.
 */
export type BoardMode = "kanban" | "notes";

export type Board = { id: string, title: string, created_at: string, color?: string, archived: boolean, archived_at?: string, position: number, mode: BoardMode,
/**
 * Only in `GET /api/boards` (home tiles).
 */
stats?: BoardStats, };

/**
 * Home tile summary of a board.
 */
export type BoardStats = {
/**
 * Active (non-archived) cards.
 */
cards: number,
/**
 * Active cards due before `today` (0 without `today`).
 */
overdue: number,
/**
 * Newest file mtime in the board directory, ms since the epoch.
 */
edited_at: number, };

export type List = { id: string, board_id: string, title: string, position: number, created_at: string,
/**
 * Shown as a narrow strip in the board view.
 */
collapsed: boolean, };

/**
 * The user-editable content of a card — what the change history tracks.
 * Position, list, archive state and timestamps are not content. Attachments
 * are recorded by filename only (the blobs live in sidecar files).
 */
export type CardContent = { title: string, description: string, label_ids: Array<string>, due_date: string | null, checklist: Array<ChecklistItem>, attachments: Array<string>, };

/**
 * One version of a card's content and when it became current.
 */
export type HistoryEntry = { at: string, title: string, description: string, label_ids: Array<string>, due_date: string | null, checklist: Array<ChecklistItem>, attachments: Array<string>, };

/**
 * `GET /api/cards/:id/history`: the card's content now, plus its recorded
 * versions newest first.
 */
export type CardHistory = { current: CardContent, entries: Array<HistoryEntry>, };

export type Card = { id: string, list_id: string, title: string, description: string,
/**
 * Plain-text view of `description`, computed server-side from the ProseMirror
 * doc JSON. Used by the frontend filter so it doesn't have to substring-match
 * the raw JSON (where node type names like "paragraph" would false-match).
 */
description_text: string, position: number, created_at: string, label_ids: Array<string>, archived: boolean, archived_at?: string, attachments: Array<Attachment>, due_date?: string, checklist: Array<ChecklistItem>, };

export type BoardDetail = { id: string, title: string, created_at: string, color?: string, labels: Array<Label>, mode: BoardMode, lists: Array<ListWithCards>, };

export type ListWithCards = { id: string, board_id: string, title: string, position: number, created_at: string, collapsed: boolean, cards: Array<Card>, };

export type ChangeCheck = { mtime: number,
/**
 * Per-board mtimes so clients can refetch only the board they're viewing
 * when another board changes. Same total work as the global `mtime`,
 * just bucketed.
 */
boards: { [key in string]: number }, };

/**
 * What a data-tree warning is about (ADR-0040).
 */
export type WarningKind = "unreadable" | "hidden" | "conflict" | "leftover" | "unexpected";

export type Warning = { kind: WarningKind,
/**
 * Relative to the data dir, `/`-separated on every OS; directories end in `/`.
 */
path: string,
/**
 * What it is and what to do.
 */
message: string, };

export type WarningList = {
/**
 * Sorted by kind, then path. Empty when the data tree is clean.
 */
warnings: Array<Warning>, };

export type CleanupResult = {
/**
 * Files and directories deleted.
 */
removed: number, };

export type MirrorStatus = { running: boolean, last_succeeded_at?: number, last_attempt_at?: number, last_error?: string, cards_mirrored?: number, };

/**
 * Where the app opens.
 */
export type StartupView = "overview" | "last";

/**
 * Colour scheme (ADR-0013).
 */
export type Theme = "system" | "light" | "dark";

/**
 * Desktop-only Readable Mirror schedule (ADR-0035).
 */
export type MirrorSchedule = "off" | "daily" | "weekly";

export type SettingsResponse = { startup_view: StartupView, theme: Theme,
/**
 * `null` when that board no longer exists or is archived.
 */
last_board_id: string | null,
/**
 * Effective data dir of the running server (may come from CLI/env).
 */
data_dir: string,
/**
 * data_dir as stored in synkban.toml, if set.
 */
configured_data_dir: string | null, default_data_dir: string,
/**
 * Desktop-only readable mirror folder (`null` in Web Mode).
 */
mirror_dir: string | null,
/**
 * Desktop-only readable mirror schedule (`off` in Web Mode).
 */
mirror_schedule: MirrorSchedule,
/**
 * Desktop-only live/persisted readable mirror status (`null` in Web Mode).
 */
mirror_status: MirrorStatus | null, };

export type CreateBoard = { title: string, };

export type UpdateBoard = { title?: string,
/**
 * `#RRGGBB`; `null` clears it.
 */
color?: string | null, archived?: boolean, mode?: BoardMode, };

export type ReorderBoards = { ids: Array<string>, };

export type CreateList = { title: string, };

export type UpdateList = { title?: string, position?: number, collapsed?: boolean, };

export type CreateCard = { title: string,
/**
 * Quick-add tokens (`#label`, `due:`), set without a history entry.
 */
label_ids?: Array<string>, due_date?: string, };

export type UpdateCard = { title?: string, description?: string, position?: number, list_id?: string, label_ids?: Array<string>, archived?: boolean,
/**
 * `YYYY-MM-DD`; `null` clears it.
 */
due_date?: string | null, checklist?: Array<ChecklistItem>, };

export type CreateLabel = { name: string, color?: string, };

export type UpdateLabel = { name?: string, color?: string,
/**
 * Required (true) when the name matches another label: merging is destructive.
 */
merge?: boolean, };

export type ReorderLabels = { ids: Array<string>, };

export type CopyAttachment = { from_card: string, att_id: string, };

export type UpdateSettings = { startup_view?: StartupView,
/**
 * Absent leaves the current value unchanged.
 */
theme?: Theme,
/**
 * `null` clears the stored id; absent leaves it unchanged.
 */
last_board_id?: string | null,
/**
 * `null` reverts to the default dir; absent leaves it unchanged.
 */
data_dir?: string | null,
/**
 * Desktop-only: `null` clears the mirror folder; absent leaves it unchanged.
 */
mirror_dir?: string | null,
/**
 * Desktop-only.
 */
mirror_schedule?: MirrorSchedule, };
