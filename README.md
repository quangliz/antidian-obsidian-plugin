<p align="center">
  <img src="assets/logo.png" alt="Antidian logo" width="120">
</p>

<h1 align="center">Antidian</h1>

<p align="center">
  <strong>Antigravity for Obsidian.</strong><br>
  Chat with your notes and let Google's Antigravity agent read, write, and edit them with you.<br>
  Every edit can be reviewed before it lands and undone after.
</p>

<p align="center">
  <a href="obsidian://show-plugin?id=antidian"><img alt="Obsidian downloads" src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Fobsidianmd%2Fobsidian-releases%2Fmaster%2Fcommunity-plugin-stats.json&query=%24%5B%22antidian%22%5D.downloads&label=downloads&logo=obsidian&color=7C3AED"></a>
  <a href="https://github.com/quangliz/antidian-obsidian-plugin/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/quangliz/antidian-obsidian-plugin?sort=semver&color=7C3AED"></a>
  <img alt="Desktop only" src="https://img.shields.io/badge/platform-desktop-555">
  <a href="LICENSE"><img alt="License: 0BSD" src="https://img.shields.io/github/license/quangliz/antidian-obsidian-plugin?color=555"></a>
</p>

<p align="center">
  <a href="obsidian://show-plugin?id=antidian"><strong>Install in Obsidian</strong></a> ·
  <a href="https://quangliz.github.io/antidian-obsidian-plugin/">Website</a> ·
  <a href="ARCHITECTURE.md">Architecture</a> ·
  <a href="https://github.com/quangliz/antidian-obsidian-plugin/issues">Report an issue</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screenshot-dark.png">
  <img alt="Antidian in Obsidian: the agent reads the Lease note, works out the renewal deadline, and proposes a new task in Weekly plan, shown inline with Accept and Reject buttons." src="assets/screenshot-light.png">
</picture>

Antidian runs the official **Antigravity CLI (`agy`)** in the background and gives it careful, reviewable access to your vault. It works with the vault you already have: no folder migration, schema, or note format required.

## Features

- **Chat in the sidebar.** Ask about the open note, `@`-mention other notes, attach images, video, audio, or files, and pick the model and thinking level per conversation. Scroll up freely while the agent streams — a **Jump to latest** button brings you back — and press `Shift+Tab` in the composer to cycle permission modes.
- **Edits you review inline.** Proposed changes appear as a diff inside the note with **Accept** and **Reject** — including multi-hunk edits in one atomic approval — while a docked pending-changes bar lets you jump between waiting edits or decide them all. Choose how much to trust the agent with three modes (see [Permission modes](#permission-modes)).
- **Conflict-aware undo and redo.** Every applied change is recorded with a snapshot of the note before it, even after a restart. Before reverting, Antidian warns if a file was edited since the agent touched it, and undone changes can be re-applied with **Redo** from the **Agent changes** window.
- **Vault-aware tools.** The agent discovers your vault's folders, tags, and properties without imposing schemas, searches and reads notes, inspects links and backlinks, and edits, moves, or deletes notes through Obsidian itself: moves update links, and deletions follow your trash setting.
- **Slash commands and skills.** Everything `agy` offers shows up after `/`, and each command also appears in the command palette as `Antidian: Run /<name>`, so you can bind it to a hotkey. It runs on the selected text, if any.
- **Your rules, per vault.** Describe how your vault is organized in `AGENTS.md` and the agent follows it in every conversation.
- **Extensible with MCP.** Add your own MCP servers, or enable companion plugins that plug in automatically.
- **Keep the conversation.** Insert any response (or highlighted excerpt) into your active note, turn a response into a new note, save a full conversation as a note, browse conversations grouped by recency or search them, and undo a turn to try again.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/mention-dark.png">
    <img alt="The prompt bar with the @ menu open, listing attachments, web search, the active note, and matching notes." src="assets/mention-light.png" width="492">
  </picture>
</p>

## Install

**Requirements**: Obsidian Desktop `1.7.2+` and a Google account. Antidian does not run on mobile.

1. [Open Antidian in Obsidian](obsidian://show-plugin?id=antidian), then choose **Install** and **Enable**. If the link does not open, go to **Settings → Community plugins → Browse** and search for *Antidian*, or paste `obsidian://show-plugin?id=antidian` into your browser.
2. Open the sidebar from the ribbon icon, or run `Antidian: Open sidebar`.
3. Click **Sign in with Google** in the sidebar or in **Settings → Antidian**. If `agy` is not installed yet, Antidian downloads it first.

<details>
<summary><strong>Coming from Anti-dian?</strong></summary>

Up to 1.0.1 the plugin was listed as Anti-dian (id `anti-dian`). Obsidian treats the new id as a separate plugin:

1. Install and enable Antidian. It imports your Anti-dian settings on first start and keeps showing your conversations.
2. Disable and uninstall Anti-dian, then reopen the sidebar. Custom hotkeys have to be assigned again.

</details>

## Usage

Type in the prompt bar at the bottom of the sidebar. Use `@` to mention a note or attach a file, `/` for slash commands and skills, and `Shift+Tab` to cycle permission modes (`Ask → Plan → Auto`). Inside the conversation drawer, press `/` to focus search. To send text from a note, select it and run `Antidian: Add selection to chat`, or right-click a selection, file, or group of files and choose **Add to Antidian**. Below any assistant response, you can copy it, insert it into your active note, or create a new note from it — or highlight part of a reply to **Quote** it into chat or **Insert** the excerpt directly.

### Permission modes

Pick a mode from the lock icon in the prompt bar. You can switch at any time.

| Mode | Reading notes | Editing notes | Good for |
| --- | --- | --- | --- |
| **Ask** (default) | Automatic | Each edit waits for your **Accept** | Everyday work |
| **Plan** | Automatic | Blocked | Auditing, comparing, outlining |
| **Auto** | Automatic | Valid edits apply at once | Repetitive cleanup |

In every mode, an edit is only applied if it targets a path inside your vault, the note has not changed since the agent read it, and the text it replaces matches exactly one place.

### Commands

| Command | What it does |
| --- | --- |
| `Antidian: Open sidebar` | Open the chat sidebar and focus the composer |
| `Antidian: New conversation` | Start a fresh conversation and focus the composer |
| `Antidian: Search conversations` | Open the conversation drawer with search focused |
| `Antidian: Cycle permission mode` | Switch between Ask, Plan, and Auto |
| `Antidian: Toggle active note context` | Turn automatic active-note context on or off |
| `Antidian: Add selection to chat` | Send the selected text, with its note and line range |
| `Antidian: Accept pending inline diff change` / `Reject …` | Decide on the edit shown in the active note |
| `Antidian: Jump to next pending change` | Open the next waiting file and scroll to its diff |
| `Antidian: Approve all pending changes` / `Reject all …` | Decide on every waiting edit at once |
| `Antidian: Undo last agent change` | Roll back the most recent applied change |
| `Antidian: Show agent change history` | Open the **Agent changes** window |
| `Antidian: Insert last response into active note` | Insert the latest assistant reply at the editor cursor |
| `Antidian: Create note from last response` | Create a new note from the latest assistant reply |
| `Antidian: Save conversation to note` | Write the current conversation into your vault |
| `Antidian: Edit vault instructions` | Create or open `AGENTS.md` |
| `Antidian: Run /<name>` | Run a slash command or skill, on the selection if any |

### Vault instructions

To tell the agent how to work in your vault (how it is organized, naming and linking conventions, the language of your notes), write them in `AGENTS.md` at the vault root. Run `Antidian: Edit vault instructions` to create or open it. The agent reads it, or `GEMINI.md` and rules in `.agents/rules/`, at the start of every conversation. Each file is cut off after 24 KB.

### MCP servers and companion plugins

Add more tools in **Settings → Antidian → MCP servers**:

- **Companion plugins (zero setup)**: enabled Obsidian plugins whose id ends with `-antidian` (such as **Excalidraw MCP**, `excalidraw-mcp-antidian`) are detected automatically over local loopback HTTP (`127.0.0.1` / `localhost`) and can be turned on or off individually.
- **Custom MCP servers**: add, edit, toggle, or remove local `stdio` or remote `HTTP` servers in Settings (shared with `mcp_config.json`). Changes apply to new conversations.

## How it works

<p align="center">
  <img src="assets/how-it-works.svg" alt="Your vault is reached only through Antidian. Antidian runs agy and talks to it over ACP; agy calls Antidian's local MCP server for vault tools and sends requests to Google's Antigravity backend." width="920">
</p>

Antidian runs `agy` in the background and talks to it over the **Agent Client Protocol (ACP)**.

- **From `agy`**: the agent itself, its models, conversations, slash commands, and skills.
- **From Antidian**: a local **MCP server** that gives the agent tools to work on your vault through Obsidian, plus the chat interface, attachments, inline edit review, the undo history, and saving conversations as notes.

See [ARCHITECTURE.md](ARCHITECTURE.md) for the full design.

## Privacy and network use

- **What is sent to Google**: Antidian signs in with your Google account and sends your prompts, attached media, and the notes and files read during a conversation to Google's Antigravity backend through `agy`. It never uploads your whole vault. With **Include open tabs** turned on (off by default), the names, headings, and tags of your other open notes are sent too, but not their text.
- **Backend binary**: if `agy` is not installed, Antidian downloads the official Antigravity CLI from Google's release endpoint and verifies it before running it. You can point to your own binary in **Settings → Antidian → Advanced**.
- **Undo history**: so changes can be undone after a restart, copies of notes as they were before each change are kept in the plugin folder (`change-history.json`, at most about 5 MB). They stay on your computer unless you sync your `.obsidian` folder. Clear them from the **Agent changes** window.
- **No telemetry**: Antidian has no analytics of its own. The only server it runs is the MCP server, which listens on `127.0.0.1` and requires a bearer token.

<details>
<summary><strong>Why it needs these permissions</strong></summary>

Antidian drives a local agent process, so Obsidian's automated review lists these capabilities on the plugin page:

- **Shell execution** (`child_process`): starts the `agy` binary directly, without a shell, and runs `tar` to unpack its download. The agent gets no shell: its requests to run commands or write files with its built-in tools are rejected, and vault access goes through the MCP server, so its built-in file tools cannot open your vault. Without asking, it may read skill files (`<vault>/.agents/skills/`, `~/.agents/skills/`, `~/.gemini/config/skills/`), the MCP tool schemas `agy` keeps in `~/.gemini/<app-data-dir>/mcp/<server>/`, and offloaded tool outputs for the current session under `~/.gemini/<app-data-dir>/brain/<session>/.system_generated/`, and it may search and open web pages. Anything else it wants to run, such as reading a file elsewhere on your computer, waits for you to choose **Allow once**, **Allow for this session**, or **Deny**. Calls to MCP servers you add yourself and enabled local `*-antidian` companion plugins are allowed, and asked about in Plan mode. When a tool is refused, `agy` ends the turn: Antidian says which tool and why, with a **Continue** button.
- **Filesystem access outside the vault** (`fs`): installs and updates `agy` in `~/.gemini/bin`, reads and deletes this plugin's conversations and logs under `~/.gemini`, and reads a certificate file you configure or files you attach by pasting or dropping.
- **Vault enumeration**: lists files so the agent can search your vault and you can `@`-mention notes. Searching happens locally; only the results the agent asked for are sent.
- **Clipboard**: copies a message when you press its copy button, and reads copied file paths when you paste into the prompt.

</details>

## Development

```bash
npm install     # install dependencies
npm run dev     # watch build
npm test        # core unit tests (no Obsidian needed)
npm run lint    # ESLint with the Obsidian rules
npm run build   # typecheck and production bundle
```

To try a build, copy `main.js`, `manifest.json`, and `styles.css` into `<vault>/.obsidian/plugins/antidian/`. Read [AGENTS.md](AGENTS.md) for the project's rules and [ARCHITECTURE.md](ARCHITECTURE.md) for how the pieces fit together. Bug reports and pull requests are welcome in [Issues](https://github.com/quangliz/antidian-obsidian-plugin/issues).

## License

[0BSD](LICENSE). Antidian is an independent, open-source plugin. It is not made by or affiliated with Obsidian or Google.
