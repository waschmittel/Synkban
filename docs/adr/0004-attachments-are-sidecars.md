# Attachments are file trios with a sidecar, not part of the card JSON

Each attachment is `data/boards/{bid}/attachments/{cid}/{att-id}` (binary, no extension), an optional `{att-id}_thumb` (JPEG ≤400px, images only) and `{att-id}.json` (the `Attachment` record). **The sidecar is the source of truth.** `attachments::load_attachments` fills `Card.attachments` in responses; `write_card` strips the field before writing.

## Why

Persistence is decoupled from the card record: additive uploads never conflict with concurrent card edits or sync, and the directory travels with the card on a cross-board move (`move_card_attachments` renames `{cid}/`).

## Rules

- Sidecars are `{att-id}.json` only (`names::json_file_id`): a conflict copy isn't a second attachment.
- Upload is `POST /api/cards/:id/attachments?filename=…` with the raw body (no multipart), max 50 MB (`TooLarge` → 413). `filename` is stripped to its basename with control characters removed (empty rejected with 400); downloads serve RFC 5987 `Content-Disposition` with a sanitized ASCII fallback. Order: binary, thumbnail, **sidecar last** as the completeness marker.
- **Garbage plan** (`store/gc.rs::plan`): attachment dirs whose card is gone; partial attachments (binary without sidecar, sidecar without binary, thumbnail of an incomplete attachment); our own interrupted-write temp files (`.{name}.{uuid}.tmp`) anywhere under `boards/`. Only entries older than a 5-minute `GRACE` count, so an in-flight sync or write isn't mistaken for garbage. Only names the layout defines are garbage: conflict copies and strays are never deleted (in a deleted card's dir they stay, with the dir; ADR-0040). A card counts as present when any list dir (with or without `list.json`) or `archived_cards/` holds its `{id}.json` or a conflict copy of it, so hidden cards keep their attachments.
- **One plan, three users:** the startup reconcile (`reconcile`, both server entry points before serving) migrates pre-sidecar metadata out of card JSON, then executes the plan; `POST /api/cleanup` (`gc::cleanup`, under the card write lock so a cross-board move can't look like a deleted card) executes it on demand and returns `{ removed }`; `GET /api/warnings` reports it as `leftover`. Execution re-checks the grace per entry and removes emptied `attachments/{cid}/` and `attachments/` dirs.
- Attachments appear in card history by filename only (ADR-0005); `create_/delete_attachment` snapshot content before and record after.
- UI: dropping files anywhere on the open card modal uploads them (`fileDrop.ts::createFileDrop` on `.modal-overlay`); image thumbnails preview in `ImagePreviewOverlay`, which owns Escape while open.
- Images can be referenced inline in the description (ADR-0020): pasting an image with the card open attaches it, deleting an attachment also removes its references, and `copy` duplicates an attachment onto another card.
