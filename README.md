<p align="center">
  <img src="assets/logo.png" alt="Antidian logo" width="120">
</p>

<h1 align="center">Antidian</h1>

<p align="center">
  <strong>Free AI agent for Obsidian, powered by Gemini and Google Antigravity.</strong><br>
  It works on your notes through Obsidian itself, and you can review and undo every edit.<br>
  Sign in with Google, no API key needed.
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
  <a href="GUIDE.md">User guide</a> ·
  <a href="https://github.com/quangliz/antidian-obsidian-plugin/issues">Report an issue</a>
</p>

<p align="center">
  <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screenshot-dark.png">
  <img alt="Antidian in Obsidian: the agent reads the Lease note, works out the renewal deadline, and proposes a new task under Friday in Weekly plan. The task shows in the note as it will look, with a Raw switch and Accept and Reject buttons, and the sidebar shows the same change waiting for approval." src="assets/screenshot-light.png">
</picture>

Antidian is a free, open-source AI plugin for Obsidian. Ask about your notes in the sidebar, and let Google's Antigravity agent, running on Gemini models, search, read, and edit them with you, in the vault you already have.

## Why Antidian

Coding agents such as Claude Code, Codex, or Gemini CLI can work in a vault folder, and several plugins bring them into Obsidian. They see files, not Obsidian. Antidian is built for notes:

- **It works through Obsidian, not around it.** The agent gets no shell, and its own file tools cannot open your vault or write anywhere. It reaches your notes only through Obsidian, so moving a note updates the links to it and deleting one follows your trash setting.
- **You review edits inside the note.** A proposed change appears in place, rendered as the note will look: changed words highlighted, tables, math, and diagrams drawn before and after. Choose **Accept** or **Reject**, or **Raw** to see the line diff.
- **Nothing lands unchecked.** An edit applies only if it stays inside your vault, the note has not changed since the agent read it, and the text it replaces matches exactly one place. Even in Auto mode, deletes, link-rewriting moves, removed properties, and large removals wait for you.
- **Undo survives a restart.** Every applied change keeps a snapshot of the note before it. Undo warns you if you edited the note since, and Redo brings a change back. No Git needed.
- **It knows your vault as it is.** Folders, tags, properties, links, backlinks, daily notes, and templates come from Obsidian's own index. No schema, folder migration, or embedding index. Describe your conventions in `AGENTS.md`, for the whole vault or one folder.
- **You can see what was sent.** Each answer has a trace of every tool call, how long it took, and exactly what the model received. Antidian never uploads your whole vault.
- **It is free.** Sign in with your Google account instead of an API key. Antidian works with Google Antigravity's free plan, within its usage limits.

## Install

You need Obsidian Desktop `1.7.2+` and a Google account. Antidian does not run on mobile.

1. [Open Antidian in Obsidian](obsidian://show-plugin?id=antidian), then choose **Install** and **Enable**. If the link does not open, search for *Antidian* in **Settings → Community plugins → Browse**.
2. Open the sidebar from the ribbon icon, or run `Antidian: Open sidebar`.
3. Click **Sign in with Google**. If the Antigravity CLI (`agy`) is not installed yet, Antidian downloads it first.

Coming from Anti-dian? See [the guide](GUIDE.md#coming-from-anti-dian).

## Use it

Ask in the sidebar. `@` mentions a note or attaches a file, `/` runs a slash command or skill, and `Shift+Tab` switches the permission mode. To change text in place, select it and run `Antidian: Inline edit`.

| Mode | Editing notes | Good for |
| --- | --- | --- |
| **Ask** (default) | Each edit waits for your **Accept** | Everyday work |
| **Plan** | Blocked; the agent only reads | Auditing, comparing, outlining |
| **Auto** | Valid edits apply at once, risky ones still ask | Repetitive cleanup |

Make it yours with [vault instructions](GUIDE.md#vault-instructions) in `AGENTS.md`, [your own skills](GUIDE.md#slash-commands-and-skills) (start from the [examples](examples/skills/) for Canvas, Bases, Dataview, inbox triage, and vault checkups), and [MCP servers](GUIDE.md#mcp-servers-and-companion-plugins) such as the Excalidraw MCP companion plugin.

The [user guide](GUIDE.md) covers the rest: conversation tabs, side questions and forks, buttons in notes, the API for other plugins, every command, and every setting.

## Privacy

- **Sent to Google**: your messages, what you attach, and the notes the agent reads in that conversation, through the official Antigravity CLI.
- **Stays on your computer**: every other note, undo snapshots, and your conversation titles and traces.
- **Hidden from the agent**: the files and folders you list in [`.antidianignore`](GUIDE.md#hiding-notes-from-the-agent), written like a `.gitignore`.
- **No telemetry**: Antidian has no analytics. Its only server is the vault tool server on `127.0.0.1`, which requires a token.

Antidian runs the Antigravity CLI as a local process. The guide explains [what is sent and why it needs shell and file access](GUIDE.md#privacy-and-network-use).

## Contributing

Bug reports and ideas are welcome in [Issues](https://github.com/quangliz/antidian-obsidian-plugin/issues). To work on the code, see [CONTRIBUTING.md](CONTRIBUTING.md) and [ARCHITECTURE.md](ARCHITECTURE.md).

## License

[0BSD](LICENSE). Antidian is an independent, open-source plugin. It is not made by or affiliated with Obsidian or Google.
