# Descriptions are read through one typed, lenient model; written through the strict schema

Exporters never walk description JSON themselves. `backend/src/doc/` parses the stored string once into typed Rust (`Description` → `Doc` → `Block` / `Inline` / `Marks`, `Table`/`Cell`, `LuaBlock`, `Footnote`) and computes the document-level facts every renderer needs. The PDF export (`pdf/`, ADR-0012) and the Readable Mirror (`mirror/html.rs`, ADR-0035) consume only that model and keep only their presentation (RGB palette, layout, CSS classes, anchors).

## Why

Both exporters used to re-implement the same raw-`Value` accessors, marks, link safety, highlight colours, alert kinds, footnote numbering and Lua staleness, and had drifted apart on malformed input. One model gives one answer to "what does this description say". It is deliberately separate from `schema.rs` (ADR-0015): writes are validated strictly, but stored descriptions may be malformed, hand-edited or from older versions, and reading must never fail.

## Rules

- **Lenient parse, in `doc/parse.rs` only:** invalid JSON → `Description::Plain` (blank → `Empty`); JSON that isn't a document → empty `Doc`; wrongly typed attributes → defaults (heading level 1, order 1, spans 1, alert `note`, matrix `false`); heading levels are kept as stored (renderers clamp); unknown or misplaced nodes → `Block::Unknown` (their children) or `Block::Loose` (a childless node with a `text` key); invalid inline nodes and unknown, unsafe or invalid marks are dropped; with repeated `highlight`/`link` marks the last one counts.
- **Derived facts:** footnotes come from the **trailing** `footnote_list` (first definition per id wins) and are numbered by first reference wherever a renderer shows references (not in code, not in a matrix's hidden corner), the same rule as the editor (ADR-0030); links are kept only for `http://`, `https://`, `mailto:` (`is_safe_href`); `LuaBlock::stale` compares `ran_hash` with `fnv1a_32_hex` (ADR-0028); `shown_output`/`shown_error` give the result text both exporters print.
- **Lua line values (ADR-0028):** `LuaBlock::values` drops entries without an integer `line` inside the code or a string `value`, ignores other keys, keeps the first per line, sorts, and turns line breaks into spaces; `LuaBlock::lines()` pairs code lines with values for both renderers. Values count as a result (`has_result`, so `stale` applies); `shown_output` hides an empty output whenever an error or values are shown.
- **Shared allow-lists stay in sync with `schema.json`:** `HighlightColor`, `AlertKind`, `CellAlign` and `SAFE_LINK_PREFIXES` are pinned against `allowedHighlightColors`, `allowedAlertKinds`, `allowedAlignments` and `allowedLinkProtocols` by a test in `schema.rs`. The read rule for links is looser than the write rule, which also rejects whitespace and control characters.
- **Two views of a table cell:** `Cell::blocks` (the mirror renders block structure) and `Cell::paragraphs`, each child's inline content regardless of its type (the PDF prints cells as flat text). They agree for schema-valid cells (`paragraph+`).
- A new node, mark or attribute is added to the model first (with parser tests in `doc/tests.rs`), then to the renderers. Output changes still go through the PDF and mirror goldens (ADR-0018).

## Considered and rejected

- **Deriving the model from `schema.rs`:** the validator rejects whole documents; the model must recover as much as it can from bad ones.
- **`serde` derive on the ProseMirror JSON:** any wrongly typed attribute or unknown node fails the whole document instead of falling back per node.
- **Keeping each renderer's footnote rule:** the mirror took definitions from every top-level list (last one per id winning) while the PDF and editor used the trailing list, first one winning. One rule, the editor's, makes all three agree; this changed mirror output only for schema-invalid or editor-normalised documents.
