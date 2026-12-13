# Synkban

**Super fast Kanban and Notes — stored as plain files you own.**

Organise work across lists in **Kanban Mode**, switch any board to **Notes Mode** for long-form writing, and sync through Syncthing, Dropbox, iCloud, Nextcloud, or Git. No cloud account, no lock-in. For macOS, Windows, and Linux.

➡️ **[Website](https://waschmittel.github.io/Synkban/)** · **[Download](https://github.com/waschmittel/Synkban/releases/latest)** · **[User Guide](docs/user-guide.md)**

![Synkban demo](demo.gif)

## Why Synkban?

- **Plain files, zero lock-in** — every board, list, and card is a file you can open, back up, or copy anywhere.
- **Conflict-friendly sync** — each card is its own file, so edits on different devices don't clash. Changes from other devices show up on their own.
- **Kanban & Notes on one board** — track pipelines side by side, or read and write long-form documents in Notes Mode.
- **Safe by design** — unsaved typing survives a crash, nothing is deleted without archiving first, and every card keeps its history.

## Highlights

- **Quick-add** — type a card with its labels and due date in one line.
- **Rich descriptions** — tables, comparison matrices, highlights, callouts, footnotes, find & replace, pasted images, checklists, and attachments.
- **[Lua blocks](docs/user-guide.md#lua-blocks-calculations--scratchpads)** — a calculator notepad inside your notes: every line shows its result, with helpers, friendly hints, and snippets for Lua newcomers. Runs offline, sandboxed.
- **Due dates that speak human** — *Today*, *in 3d*, *Overdue 2d*; type “Friday” or pick from a calendar.
- **Filter, labels & history** — narrow boards by text, label, or due date; compare any of a card's last 100 versions.
- **Beautiful PDF export** — crisp, archive-ready PDFs, made offline.
- **[Readable Mirror](docs/user-guide.md#readable-mirror-html-export)** — a regular copy of everything that opens in any browser, no Synkban needed.
- **On tablets and phones, too** — [self-host it](docs/technical-reference.md#self-hosting-with-docker--installing-as-a-pwa) and add it to any home screen.
- **Light & Dark** — your board colours look right in both.
- **Keyboard or mouse** — everything is fast either way, and the in-app help lists every shortcut.

See the **[website](https://waschmittel.github.io/Synkban/)** for screenshots and the **[User Guide](docs/user-guide.md)** for how everything works.

## Install

macOS (Apple Silicon) via [Homebrew](https://brew.sh):

```bash
brew install waschmittel/synkban/synkban
```

Or download the installer for **macOS**, **Windows**, or **Linux** from the **[latest release](https://github.com/waschmittel/Synkban/releases/latest)**. If macOS says the app is damaged, see [Installing the Desktop App](docs/user-guide.md#installing-the-desktop-app).

To sync across devices, choose a Syncthing, Dropbox, or iCloud folder in **Settings**.

## Self-hosting & development

Synkban also runs as a self-hosted web server or Docker container, installable as a mobile app (PWA). It has no built-in login, so keep it on a private network or behind an authenticating proxy.

- **[Technical & Self-Hosting Reference](docs/technical-reference.md)** — web server, CLI, Docker, configuration, storage layout
- **[Docker + Traefik PWA Guide](docs/docker/README.md)**
- **[Development Guide](docs/development.md)** — building from source, API, architecture, tests
- **[Architecture Decision Records](docs/adr/)** · **[Ubiquitous Language](UBIQUITOUS_LANGUAGE.md)** · **[PDF Export Examples](docs/export-examples/README.md)**

## License

[MIT](LICENSE). Bundled fonts and third-party components keep their own licenses — see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
