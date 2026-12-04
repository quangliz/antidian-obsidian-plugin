<p align="center">
  <img src="assets/logo.png" alt="Antidian logo" width="120">
</p>

<h1 align="center">Antidian</h1>

<p align="center">
  <strong>Antigravity for Obsidian.</strong><br>
  Chat with your notes and let Google's Antigravity agent read, write, and edit them with you.<br>
  Every edit can be reviewed inline before it lands and undone after with conflict detection.
</p>

<p align="center">
  <img alt="Desktop only" src="https://img.shields.io/badge/platform-desktop-555">
  <a href="ARCHITECTURE.md"><img alt="Architecture" src="https://img.shields.io/badge/docs-architecture-7C3AED"></a>
  <a href="LICENSE"><img alt="License: 0BSD" src="https://img.shields.io/badge/license-0BSD-555"></a>
</p>

<p align="center">
  <strong>English</strong> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="ARCHITECTURE.md">Architecture</a> ·
  <a href="https://github.com/xdHotaru/antidian-obsidian-plugin/issues">Issues</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screenshot-dark.png">
  <img alt="Antidian in Obsidian showing inline edit diff approval" src="assets/screenshot-light.png">
</picture>

Antidian runs the official **Antigravity CLI (`agy`)** in the background over **ACP (Agent Client Protocol)** and exposes controlled Obsidian vault tools via a built-in local **MCP server**. It works with your existing vault directly — no folder migration, schema, or custom note format required.

## Features

### Core Features

- **Multimodal Sidebar Chat**: Ask about the active note, `@`-mention other notes or enable web search, and attach images, audio, video, or local files via drag-and-drop or paste. Switch models and thinking levels per conversation, scroll freely while streaming, and jump back with **Jump to latest**.
- **Inline Diff Review & Pending Bar**: Proposed edits (including multi-hunk atomic `replace_block` changes) appear inline inside notes with **Accept / Reject** actions, alongside a docked pending-changes bar to jump between waiting edits or decide all at once.
- **Conflict-Aware Undo & Redo**: Applied writes record pre-change snapshots in `change-history.json` (persisted across restarts). Antidian warns if a file was manually edited after the agent touched it, and undone changes can be re-applied with **Redo** from the **Agent changes** modal.
- **Vault-Aware Tools**: The agent inspects vault taxonomy (`get_vault_overview`), searches notes, traces links and backlinks (`inspect_links`), and moves or deletes notes through Obsidian itself (preserving wikilinks and respecting your trash preference).
- **Slash Commands & Vault Rules**: Invoke `agy` commands and skills via `/` (each also registered as `Antidian: Run /<name>` for hotkey binding, operating on selected text if present). Automatically loads `AGENTS.md`, `GEMINI.md`, and `.agents/rules/` at the start of each conversation (up to 24 KB per file).
- **MCP Servers & Companion Plugins**: Auto-discovers local `*-antidian` companion plugins (such as Excalidraw MCP) and lets you add, edit, or toggle custom `stdio` or `HTTP` MCP servers in **Settings → Antidian → MCP servers** (synced with `mcp_config.json`).
- **Conversation Management & Export**: Insert responses (or highlighted excerpts) into the active note, create new notes from replies, export full conversations, group and search sessions by recency, pin, archive, fork, or roll back turns.

### New & Enhanced Features

- **Zen Mode (Floating Workspace Composer)**
  - **Auto-Surfaces on Sidebar Collapse**: Collapsing the sidebar containing Antidian reveals a compact floating composer centered at the bottom of the workspace (single-row pill when empty, paired with a compact activity drawer when history exists; toggleable via settings or `Antidian: Toggle zen mode`).
  - **Adaptive Layout & Real-Time Activity**: Automatically switches between single-row and stacked layouts based on draft length, line breaks, and attachments. Uses `requestAnimationFrame` render batching, SVG outline docking, and live phase indicators (`thinking`, tool icons, and completion duration styling).
  - **Hover-to-Expand AI Preview**: Hovering over the collapsed AI response preview bar (with a `180ms` hover-intent delay) automatically expands the history drawer without stealing input focus. Collapse via outside click, `Esc`, clicking the bar, or command.
  - **Integrated Session Controls**: Includes in-panel session search (`/sessions`), new conversation (`/new`), and multi-window switching across collapsed Antidian panes.
  - **Draggable Dock & Keyboard Positioning**: Drag the bottom grip to reposition the floating panel (auto-snaps near the default dock; double-click or press `Home` to reset; arrow keys / `Shift+Arrow` for fine adjustment).
  - **Clipboard & Focus Isolation on Windows**: Intercepts `Ctrl+C` / `Ctrl+X` / `Ctrl+V` / `Ctrl+A` via Obsidian `Scope` and `window` capture-phase listeners so shortcuts never leak into the background Markdown editor, while preserving text, screenshot, and file-path paste.
- **Inline Editor AI Edit**: Trigger `Antidian: Inline edit` or the editor context menu **Inline edit with Antidian** to open an in-place prompt widget at the cursor or selection, supporting selection replacement, between-line insertion, context files, and word-level diff preview.
- **Turn Queue & Live Steer**: While the agent is running, press `Enter` to queue follow-up prompts (automatically merging consecutive queued items with chips, selections, and media) or press `Ctrl/Cmd+Enter` to steer immediately.
- **Prompt History Recall**: Press `ArrowUp` / `ArrowDown` in an empty composer to cycle through previous prompts in the current conversation (`Escape` to exit recall).
- **Vault Skills Manager**: Create, edit, rename, validate, repair, and trash `.agents/skills/*/SKILL.md` workflows under **Settings → Antidian → Vault skills**, immediately available via `/`.
- **Canvas, Browser Selection & Persistent Selection Highlight**: Captures **Obsidian Canvas** node selections and built-in **Browser/Webview** text selections in addition to editor selections, and preserves visual selection highlights in both CM6 editors and Reading View when focus moves to Antidian or Zen Mode.
- **Auto-Title & Multi-Host Config**: Automatically generates a short session title after the first reply when none is provided; supports per-hostname overrides (`cliPathsByHost`, `caCertificatesByHost`) for synced vaults; improves Windows stability by resolving Node `.cmd/.bat` shims directly with `windowsHide: true`, removing blocking startup `/usage` probes, and supporting both legacy JSON and TSV quota output with timeout protection.

## Install & Requirements

**Requirements**: Obsidian Desktop `1.7.2+` (Windows / macOS / Linux; mobile is not supported) and a Google account.

1. Place `main.js`, `manifest.json`, and `styles.css` in `<vault>/.obsidian/plugins/antidian/`.
2. Enable **Antidian** under **Settings → Community plugins**.
3. Open the sidebar (`Antidian: Open sidebar`) and click **Sign in with Google** (if `agy` is missing, Antidian downloads and verifies it automatically).

## Permission Modes

| Mode | Reading notes | Editing notes | Best for |
| --- | --- | --- | --- |
| **Ask** (default) | Automatic | Each edit waits for **Accept** | Everyday review & precision edits |
| **Plan** | Automatic | Blocked | Auditing, comparing, outlining |
| **Auto** | Automatic | Valid edits apply at once | Repetitive batch cleanup |

In every mode, an edit is only applied if it targets a path inside your vault, the note has not changed since the agent read it, and the text it replaces matches exactly one place.

## Commands

| Command | What it does |
| --- | --- |
| `Antidian: Open sidebar` | Open the chat sidebar and focus the composer |
| `Antidian: Toggle zen mode` | Show or hide the floating Zen panel |
| `Antidian: Toggle zen mode history` | Expand or collapse Zen conversation history |
| `Antidian: Focus zen mode input` | Focus the active Zen composer |
| `Antidian: Switch zen mode chat window` | Cycle between collapsed Antidian panes |
| `Antidian: New conversation` | Start a fresh conversation and focus the composer |
| `Antidian: Search conversations` | Open the session drawer with search focused |
| `Antidian: Cycle permission mode` | Switch between Ask, Plan, and Auto |
| `Antidian: Toggle active note context` | Turn automatic active-note context on or off |
| `Antidian: Add selection to chat` | Send the selected text, with its note and line range |
| `Antidian: Inline edit` | Open inline AI edit at the cursor or selection |
| `Antidian: Accept pending inline diff change` / `Reject …` | Decide on the edit shown in the active note |
| `Antidian: Jump to next pending change` | Open the next waiting file and scroll to its diff |
| `Antidian: Approve all pending changes` / `Reject all …` | Decide on every waiting edit at once |
| `Antidian: Undo last agent change` | Roll back the most recent applied change |
| `Antidian: Show agent change history` | Open the **Agent changes** history & redo window |
| `Antidian: Insert last response into active note` | Insert the latest assistant reply at the editor cursor |
| `Antidian: Create note from last response` | Create a new note from the latest assistant reply |
| `Antidian: Save conversation to note` | Write the current conversation into your vault |
| `Antidian: Edit vault instructions` | Create or open `AGENTS.md` |
| `Antidian: Run /<name>` | Run a slash command or Vault skill, on the selection if any |

## Architecture

<p align="center">
  <img src="assets/how-it-works.svg" alt="Antidian communicates with agy over ACP and exposes vault tools through a local MCP server" width="920">
</p>

See [ARCHITECTURE.md](ARCHITECTURE.md) for the full design.

## Development

```bash
npm install     # install dependencies
npm run dev     # watch build
npm test        # core unit tests (no Obsidian needed)
npm run lint    # ESLint with the Obsidian rules
npm run build   # typecheck and production bundle
```

To try a build, copy `main.js`, `manifest.json`, and `styles.css` into `<vault>/.obsidian/plugins/antidian/`.

## License

[0BSD](LICENSE). Antidian is an independent, open-source plugin. It is not made by or affiliated with Obsidian or Google.
