// API DTOs are generated from backend/src/models.rs (ADR-0037); only
// frontend-defined shapes live here.
export type * from "./generated/api";
export type { SettingsResponse as Settings, UpdateSettings as UpdateSettingsPayload } from "./generated/api";

/** Card content normalised for comparison (CardDetail): label ids sorted
 *  and joined with NUL, checklist and description as JSON strings. */
export interface DraftContent {
  title: string;
  description: string;
  labels: string;
  due: string;
  checklist: string;
}

/** Unsaved card edits kept across app restarts (ADR-0024). The server stores
 *  it as opaque JSON (`drafts.rs`), so its shape is defined here. */
export interface Draft {
  card_id: string;
  board_id: string;
  /** The stored card content the edits started from. */
  base: DraftContent;
  /** The edited content. */
  draft: DraftContent;
  /** ms since the epoch. */
  saved_at: number;
}
