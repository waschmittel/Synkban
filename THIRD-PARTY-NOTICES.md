# Third-party notices

Synkban itself is MIT-licensed (see `LICENSE`). It bundles and depends on the
third-party components below, each under its own license.

## Fonts embedded in the binary (PDF export)

The fonts in `backend/fonts/` are compiled into the `synkban` binary. Their
full license texts are in `backend/fonts/licenses/`.

| Font | License | Text |
| --- | --- | --- |
| DejaVu Sans / Sans Mono (Bitstream Vera + Arev) | Bitstream Vera License (permissive) | `backend/fonts/licenses/DejaVu-LICENSE.txt` |
| Noto Emoji | SIL Open Font License 1.1 | `backend/fonts/licenses/NotoEmoji-OFL.txt` |
| Noto Sans Arabic | SIL Open Font License 1.1 | `backend/fonts/licenses/NotoSansArabic-OFL.txt` |
| Noto Sans Hebrew | SIL Open Font License 1.1 | `backend/fonts/licenses/NotoSansHebrew-OFL.txt` |
| Noto Sans Devanagari | SIL Open Font License 1.1 | `backend/fonts/licenses/NotoSansDevanagari-OFL.txt` |
| Noto Sans Thai | SIL Open Font License 1.1 | `backend/fonts/licenses/NotoSansThai-OFL.txt` |

The fonts are redistributed unmodified and bundled with this software, not
sold on their own. The OFL reserved font names are not used for any derived
font.

## Libraries

- **Backend (Rust crates)** — actix-web, actix-cors, serde, serde_json, uuid,
  tokio, include_dir, mime_guess, image, toml, krilla, rustybuzz and their
  transitive dependencies are licensed under MIT and/or Apache-2.0 (a few
  under other permissive licenses such as BSD or Unicode). List them with
  `cargo install cargo-license && cargo license` in `backend/`.
- **Frontend** — SolidJS, @solidjs/router, the ProseMirror packages, Vite and
  their dependencies are MIT-licensed (some dependencies use ISC, BSD or
  Apache-2.0). List them with `pnpm licenses list` in `frontend/`.
- **Desktop shell** — Electron (MIT) and the Chromium and Node.js components
  it bundles. electron-builder ships their license files with the packaged
  app (`LICENSE.electron.txt`, `LICENSES.chromium.html`).

## Lua documentation (autocomplete)

The Lua block autocomplete shows descriptions taken from
[lua-language-server](https://github.com/LuaLS/lua-language-server)
(`locale/en-us/meta.lua`), MIT License, Copyright (c) 2018 最萌小汐. They are
generated into `frontend/src/editor/lua/generated/luaStdlibDocs.ts` by
`frontend/scripts/gen-lua-docs.mjs`, whose header names the pinned commit.

```text
MIT License

Copyright (c) 2018 最萌小汐

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
