# Icon codes and the Synkban Icons font

Typing one of eight Jira-style codes in the description or a card title inserts a status icon. Each icon is a plain Unicode character that our own colour font, **Synkban Icons**, draws the same way in the web UI, Electron, PDF export and Readable Mirror.

| Code | Character | Drawn as |
|---|---|---|
| `(/)` | ✅ U+2705 | green disc, white check |
| `(x)` | ❌ U+274C | red disc, white cross |
| `(+)` | ➕ U+2795 | green disc, white plus |
| `(-)` | ⛔ U+26D4 | red disc, white bar |
| `(i)` | ℹ U+2139 | blue disc, white "i" |
| `(?)` | ❓ U+2753 | purple disc, white "?" |
| `(!)` | ⚠ U+26A0 | yellow triangle, dark "!" |
| `(*)` | ⭐ U+2B50 | yellow star |

The colours are Atlassian Design System semantic colours: success, danger, information, discovery and warning.

## Why

Jira's status icons are well designed in both shape and colour, and their colour carries meaning (green done, red failed). System emoji look different on every OS, and Linux may have no colour emoji at all. The PDF previously used monochrome Noto Emoji, and DejaVu for ⚠ and ℹ, so their styles mixed.

## Rules

- **Stored as Unicode text.** Nothing changes in the schema, DTOs, diff, filter or search. Copying from the app or a PDF gives the characters. Without our font they degrade to system emoji.
- **One font, generated in code.** `backend/src/icon_font/design.rs` draws every shape from discs, round-capped strokes and rounded polygons; no letter outlines come from another font. `icon_font.rs` builds a COLRv0 + CPAL TrueType font with `write-fonts` as a test: `frontend/src/assets/synkban-icons.ttf`, plus the review sheet `docs/icon-font-preview.svg`. The committed files must match the generator; `UPDATE_GOLDEN=1 cargo test --lib icon_font` rewrites them. The frontend owns the file (Vite bundles it), and the backend `include_bytes!` it like `schema.json`; the `Dockerfile` copies it into the backend stage.
- **COLRv0** is the only colour format that Chromium, WebKit, Firefox and krilla all render. Each base glyph's own outline is its background shape (a monochrome fallback only). The font also maps VARIATION SELECTOR-16 (U+FE0F) to an empty glyph, so a pasted `⚠️` stays ours.
- **Web:** an `@font-face` in `app.css` with `unicode-range` limited to the eight characters plus U+FE0F. It comes first in the body font stack, but monospace stacks don't use it. The range must equal `icon_font::UNICODE_RANGE`, which a test checks.
- **PDF:** `Face::Icons` wins over every other face for its characters (`fonts.rs`). krilla embeds the colour glyphs as a Type 3 font with a `ToUnicode` map, which PDF/A-2u allows; `assert_pdfa` accepts Type 3 fonts only with `CharProcs` and `ToUnicode`.
- **Mirror:** `style.css` inlines the font as a `data:` URI, so mirrors keep working from `file://` without extra files.
- **Typing:** a code converts when its `)` is typed, only at the start of a word: after the start of the text, whitespace, an opening bracket or quote, another icon, or an inline node. That way `f(x)` and `a(-)` stay text. The editor uses an input rule (`editor/iconCodes.ts`) that keeps marks and never fires in code or Lua blocks or inline code. Card titles (quick add, detail title; not list or board titles) and the Filter Bar use `shared/iconCodes.ts` handlers.
- **Discoverable without knowing the codes:** a **Status icon** picker (`editor/iconCodes.ts`) in the Insert dropdown and the editor menu (`O`) lists the icons with name, code and key 1–8. The Filter Bar converts codes too, so `(x)` filters for ❌. The help dialog lists the codes and `O`, and the user guide has a Status Icons section.
- **Inputs that convert codes set `font-family: inherit`** (form controls don't inherit the page font; without it the title input showed system emoji). The e2e spec checks their computed font.
- **Getting the code back:** Backspace right after a replacement restores the code, in the editor via `undoInputRule` and in plain inputs by hand. Plain inputs replace through `execCommand("insertText")` so that the browser's undo also restores the code, and the caret is put after a code that undo restored. Safari undoes the whole typed run at once, as it always does. Pasted text is never converted.
- Covered by `icon_font` unit tests (font structure, colours, determinism, the frontend in sync), `status_icons_use_the_icon_font_in_every_style`, the `23-status-icons` example PDF, the mirror `style.css` test, `shared/iconCodes.test.ts`, `editor/iconCodes.test.ts` and `e2e/icon-codes.spec.ts`. The e2e spec includes a canvas pixel check of the colours; it passes in Chromium, WebKit and Firefox.

## Considered and rejected

- **Smileys (`:)`, `:D`, …):** dropped; faces don't need a consistent style.
- **System emoji:** look different on each OS and may be missing on Linux; the PDF was monochrome.
- **A custom icon node in the document:** needs schema, validator, `doc/`, PDF, mirror and diff changes, and breaks copy/search.
- **Private-use code points:** unreadable without the font (copying, filter, other tools).
- **COLRv1 / SVG / bitmap glyphs:** COLRv1 doesn't render in Safari, SVG glyphs don't render in Chrome, and bitmaps blur.
- **Letter shapes from DejaVu:** its style doesn't fit the icons.
- **Building the font with Python tooling (`nanoemoji`):** CI couldn't check freshness without another toolchain.
