# Descriptions are ProseMirror JSON with a restricted schema; links are allow-listed and edited whole

The card description is rich text in ProseMirror (`schema.json` / `schema.ts`): basic nodes, nested lists, tables, dedicated `alert` blocks (ADR-0031), Lua blocks (ADR-0028), numbered footnotes pinned at the bottom (`doc: block+ footnote_list?`, ADR-0030), and an inline `image` that references an *attachment* (ADR-0020, never a URL); **no `horizontal_rule`**; marks bold, italic, inline code, semantic `highlight` (8 named colors, ADR-0031), link. It is stored as `JSON.stringify(doc)` in `description` (empty string = empty); never HTML. A stored description on disk that fails to validate as a `doc` is shown as plain text.

## Why

A tight schema keeps the stored format, the server-side text extraction (`description_text` for filtering), the PDF export and the history diff small. Safety: no raw HTML, no script URLs.

## Document rules

- **Single shared schema (`frontend/src/editor/schema.json`):** both `frontend/src/editor/schema.ts` (which constructs the ProseMirror `Schema`) and `backend/src/schema.rs` (which embeds `schema.json` via `include_str!` and validates `description` on `PUT /api/cards/:id`, rejecting violations with `400 Bad Request`) read the same specification so they cannot diverge.
- `list_item` is `paragraph block*` (arbitrary nesting); table cells are `paragraph+`.
- **Reading is separate from validation:** exporters read stored descriptions only through the lenient typed model in `backend/src/doc/` (ADR-0036), which never rejects a document; `schema.rs` stays the strict write-time gate.
- New node types are a data-format change: update `schema.json`, backend text extraction, the read model `doc/` (ADR-0036), `pdf/` (+ corner cases), `mirror/html.rs`, `diff.ts`, and the compatibility note in ADR-0017.
- The sticky-note tint (`#fffbe6`, dark variant in ADR-0013) distinguishes the description from the rest of the modal.
- `Tab`/`Shift+Tab` indent/outdent list items (`Mod-]`/`Mod-[` also work). Inside a list they always belong to the editor: an item that can't move (the first has nothing to nest under) is a no-op, never a focus jump out of the description; outside lists, tables and code blocks `Tab` moves focus on. `Shift+Tab` also lifts blocks out of `blockquote` and `alert` containers (and keeps focus in the editor), and `Backspace` at the start of an empty paragraph or the first block inside a `blockquote` or `alert` lifts it out. The toolbar **Indent** and **Outdent** icon buttons (`indentSelection` / `outdentSelection` in `blockEscape.ts`) expose the same actions for pointer and touch users. Ctrl/Cmd+B/I toggle marks.
- **Escaping blocks (`blockEscape.ts`):** `code_block`, `blockquote`, `bullet_list` and `ordered_list` opt into ProseMirror's gap cursor (`createGapCursor: true`; `list_item` sets `allowGapCursor: false`; `prosemirror-gapcursor` stylesheet + theme-aware cursor in `app.css`), and clicking editor padding above, between or below closed blocks places the gap cursor there without mutating the document until text or an image is inserted. Inside a code block, `Tab`/`Shift+Tab` indent/unindent the current or selected lines by 2 spaces (`Shift+Tab` strips up to 2 spaces or 1 tab, and stays in the editor even as a no-op), `Enter` starts the new line with the current line's indentation (in a line's indentation or on a blank line it moves the whole line down, so no trailing whitespace is left; same in Lua blocks, `newlineKeepIndent`), pressing `Enter` on an already-blank trailing line (indentation allowed) strips the trailing blank lines and exits into a new paragraph below (in addition to `Shift+Enter`/`Accel+Enter`), and `Backspace` on an empty code block converts it to a paragraph (after `undoInputRule`).

## Links

- **Allow-list:** `http:`, `https:`, `mailto:`; `www.` becomes `https://`. Relative URLs and everything else (`javascript:`, `data:`, `file:`, obfuscated casing/whitespace) are rejected (`sanitizeLinkHref`), in the dialog, while typing and on paste.
- Anchors render with `target="_blank" rel="noopener noreferrer"`. A plain click **opens** the link (`window.open` with `noopener`; Electron routes it to the OS browser). Opening never edits. Only the **primary button** acts (ProseMirror also reports a right-click's mouseup to `handleClick`); Accel+click edits, where Accel on macOS is Cmd only because Ctrl+click is a right-click.
- **Editing always targets the whole link** (`links.ts::linkTarget`): cursor inside a link, or any part of the selection touching one, edits the entire link (the range widens to also cover the selection). A plain non-empty selection adds a link.
- **One dialog, four entry points:** toolbar button ("Add or edit link"), Cmd/Ctrl+click, right-click (editor menu) (`L`/`U`, ADR-0016). Single URL field, pre-filled from the href or from selected URL-like text; **Remove link** when editing.
- **Right-click** anywhere in the editor opens the editor menu (ADR-0016) at the pointer; the native menu is suppressed there.
- **Autolink:** a typed URL followed by whitespace becomes a link (trailing punctuation and the space stay unlinked); pasting a bare URL wraps the selection or inserts a linked text node.
- The dialog portals to `<body>`, registers as an overlay layer (ADR-0009) and owns Enter/Escape (`stopPropagation`) so they don't close the card modal.

## Considered and rejected

- **Editing only the selected part of a link.** Leaves fragmented marks; never what users mean.
