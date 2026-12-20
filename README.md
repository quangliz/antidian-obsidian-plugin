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
  <a href="https://github.com/quangliz/antidian-obsidian-plugin/issues">Report an issue</a>
</p>

<p align="center">
  <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screenshot-dark.png">
  <img alt="Antidian in Obsidian: the agent reads the Lease note, works out the renewal deadline, and proposes a new task in Weekly plan, shown inline with Accept and Reject buttons." src="assets/screenshot-light.png">
</picture>

Antidian brings Google's Antigravity agent into Obsidian and gives it careful, reviewable access to your vault. It works with the vault you already have: no folder migration, schema, or note format required.

## Features

- **Chat in the sidebar.** Ask about the open note, `@`-mention other notes, attach images, video, audio, or files, and pick the model and thinking level per conversation. Scroll up freely while the agent streams — a **Jump to latest** button brings you back — and press `Shift+Tab` in the composer to cycle permission modes.
- **Edits you review inline.** Proposed changes appear as a diff inside the note with **Accept** and **Reject**. In the sidebar, each change is shown rendered as the note would look: changed words highlighted, new table rows tinted, and diagrams, math, and HTML drawn before and after; **Raw** switches to the line diff. Inside the note, each changed passage is shown the same way, in place of the text it replaces. Several changes to one note are approved together, and a bar at the bottom lets you jump between waiting edits or decide them all at once. Choose how much to trust the agent with three modes (see [Permission modes](#permission-modes)).
- **Inline edit.** Select text (or place the cursor) and run `Antidian: Inline edit`, or pick it from the editor's right-click menu, then say what to change. The proposal appears in place as a word-level diff; refine it, accept it, or discard it, and undo it with `Ctrl/Cmd+Z`. It only reads your vault and runs apart from the sidebar conversation.
- **Conflict-aware undo and redo.** Every applied change is recorded with a snapshot of the note before it, even after a restart. Before reverting, Antidian warns if a file was edited since the agent touched it, and undone changes can be re-applied with **Redo** from the **Agent changes** window.
- **Vault-aware tools.** The agent discovers your vault's folders, tags, and properties without imposing schemas, searches and reads notes, inspects links and backlinks, finds daily notes and fills in your templates following your Daily notes and Templates settings, and edits, moves, or deletes notes through Obsidian itself: moves update links, and deletions follow your trash setting.
- **Slash commands and skills.** Every command and skill the agent offers shows up after `/`, and each command also appears in the command palette as `Antidian: Run /<name>`, so you can bind it to a hotkey. It runs on the selected text, if any.
- **Your rules, per vault and per folder.** Describe how your vault is organized in `AGENTS.md` and the agent follows it in every conversation. An `AGENTS.md` inside a folder adds rules for the notes in it.
- **More tools when you need them.** Companion plugins such as Excalidraw MCP connect on their own, and you can add other tool servers (MCP) in Settings.
- **Several conversations at once.** **New conversation tab** (the button right after the last tab, or the command) opens another conversation beside the current one. Each tab has its own answer, edits to review, and side questions, so one can work while you talk in another; the top bar lists every tab in place of the title and shows which ones are answering; middle-click a tab to close it. Tabs are ordinary Obsidian tabs: drag one into the editor area or out into its own window. Each extra tab runs its own copy of the Antigravity CLI, and the model choice applies to all of them.
- **Side questions and forks.** Select part of a response and choose **Side question** to ask about that passage in a side card without adding to the conversation, or type `/btw` and a question to ask about the conversation as a whole. Follow-ups stay in that side thread until you close it. Side threads are kept with their conversation: type `/btw` alone or pick it in the conversation drawer to reopen an earlier one and carry on where it left off. Side answers work like the conversation's: select text to **Quote** it into chat, ask a **Side question** about it, or **Insert** it, and hover an answer to copy it or insert it into the active note. Deleting the conversation deletes its side threads. **Fork conversation from here** on any response starts a new conversation from that point and leaves the original as it was. In the conversation drawer, each conversation lists its forks and its side threads in two folders under it, **Forks** and **Side threads**; choosing a side thread opens its conversation with the thread reopened beside it, and a side thread can be deleted there on its own.
- **Buttons in notes and an API for other plugins.** A code block such as ```` ```antidian ```` with `label:` and `prompt:` lines (and `new: true` for a fresh conversation) becomes a button that sends its prompt to the sidebar; the prompt is shown under it, and nothing runs until you click. Other plugins (QuickAdd, Templater, your own scripts) can send prompts and run commands through `app.plugins.plugins.antidian.api`.
- **Trace each turn.** The eye icon under an answer opens its trace: a timeline of the model's work, each tool call, and any wait for you, with how long each took, which was slowest, and which failed. Select a step to see exactly what the model received from it; the turn's own row shows what was sent with your message (the Obsidian context with the active note, selection, and folder rules, and attachments). Search the steps with `Ctrl/Cmd+F`, and copy what was sent as Markdown to keep a record. Each model call is shown with its model and token counts, read from the Antigravity CLI's own conversation log. Traces work for conversations reopened from history too: Antidian keeps a little about each turn in its plugin folder (its timing, the permission mode it ran in, whether you stopped it, and which tools were refused; no note text), so reopened traces keep their exact times, and a reopened conversation still shows **Stopped** answers, refused-tool notices, and its token totals. Turns from before this version are timed from the CLI's log, to the second.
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

Type in the prompt bar at the bottom of the sidebar. Use `@` to mention a note or attach a file, `/` for slash commands and skills, and `Shift+Tab` to cycle permission modes (`Ask → Plan → Auto`). In an empty prompt bar, `↑` and `↓` step through the messages you already sent in this conversation, and `Esc` clears the recalled one. While the agent is answering, press `Enter` to queue your next message: it is sent when the answer finishes, and you can edit or discard it until then. Stopping the answer puts the queued message back in the prompt bar. Inside the conversation drawer, press `/` to focus search. Text you select in a note, cards you select on a canvas, and elements you select in an Excalidraw drawing show up as a pill above the prompt (such as **3 lines selected** or **2 elements selected**) and are sent with your next message; the selection stays marked in the note while you type. Click the pill to leave it out, as with the active note's pill. To send text from a note without keeping it selected, select it and run `Antidian: Add selection to chat`, or right-click a selection, file, or group of files and choose **Add to Antidian**. Below any assistant response, you can copy it, insert it into your active note, or create a new note from it — or highlight part of a reply to **Quote** it into chat, ask a **Side question** about it, or **Insert** the excerpt directly.

### Permission modes

Pick a mode from the lock icon in the prompt bar. You can switch at any time.

| Mode | Reading notes | Editing notes | Good for |
| --- | --- | --- | --- |
| **Ask** (default) | Automatic | Each edit waits for your **Accept** | Everyday work |
| **Plan** | Automatic | Blocked | Auditing, comparing, outlining |
| **Auto** | Automatic | Valid edits apply at once, except risky ones | Repetitive cleanup |

Even in Auto mode, the agent still asks before a risky change: deleting a note, moving a file other notes link to (Obsidian rewrites those links), removing properties, or removing or replacing 20 or more lines at once. The approval card says why it asked. Turn this off with **Confirm risky changes in auto mode** in Settings.

In every mode, an edit is only applied if it targets a path inside your vault, the note has not changed since the agent last read it in the conversation (to rewrite a whole note, the agent has to read it first), and the text it replaces matches exactly one place. The agent can never write the hook, plugin, and MCP files the Antigravity CLI runs (see [Vault instructions](#vault-instructions)).

### Commands

| Command | What it does |
| --- | --- |
| `Antidian: Open sidebar` | Open the chat sidebar and focus the composer |
| `Antidian: New conversation` | Start a fresh conversation and focus the composer |
| `Antidian: New conversation tab` | Open another conversation next to the current one |
| `Antidian: Search conversations` | Open the conversation drawer with search focused |
| `Antidian: Cycle permission mode` | Switch between Ask, Plan, and Auto |
| `Antidian: Toggle active note context` | Turn automatic active-note context on or off |
| `Antidian: Add selection to chat` | Send the selected text, with its note and line range |
| `Antidian: Inline edit` | Rewrite the selection, or write at the cursor, in place |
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

Rules for one part of the vault go in an `AGENTS.md` (or `GEMINI.md`) inside that folder, for example `Journal/AGENTS.md`. When the open note is in that folder or below it, Antidian sends the file with your message, once per conversation and again when it changes.

The Antigravity CLI also loads lifecycle hooks (`.agents/hooks.json`) and agent plugins (`.agents/plugins/`) from the vault, and runs the commands they define as soon as a conversation starts. Because a vault you download or sync could carry them, Antidian lists them and asks before the first conversation, and again whenever they change. You can stop trusting them in **Settings → Antidian → Agent hooks and plugins**. The agent cannot create, change, move, or delete these files itself.

### Your own skills

A skill teaches the agent a workflow you repeat, such as a weekly review or a reading note template. Create a folder in `.agents/skills/` in your vault with a `SKILL.md` file inside:

```markdown
---
name: weekly-review
description: Summarize this week's daily notes into a weekly review.
---
Read the daily notes from the last 7 days, then write a review with three sections: Done, Open, and Next.
```

Start a new conversation and the skill appears after `/` and in the command palette as `Antidian: Run /weekly-review`. Skills in `~/.agents/skills/` work in every vault.

You can also manage the vault's skills in **Settings → Antidian → Skills**: add one, edit its name, description, and instructions, or delete it. Renaming moves the whole folder, other fields in the frontmatter are kept, and a deleted skill goes to the trash. A skill whose `SKILL.md` is broken shows the problem and, where it can, a **Repair** button.

The [`examples/skills/`](examples/skills/) folder has ready-made skills for Canvas, Bases, and Dataview, which teach the agent those formats, and workflow skills that only propose changes: `inbox-triage` sorts an inbox folder, `vault-doctor` checks for broken links, orphans, duplicate titles, and empty notes, `link-mentions` turns plain mentions of a note into links, `daily-catch-up` creates missed daily notes from your template, and `vault-onboarding` drafts your `AGENTS.md`. Copy the ones you want into `.agents/skills/`.

### MCP servers and companion plugins

Add more tools in **Settings → Antidian → MCP servers**:

- **Companion plugins**: Obsidian plugins made to work with Antidian, such as **Excalidraw MCP**, are found automatically once enabled, and show as **stopped** while their server is not running. Turn each one on or off in this list.
- **Your own MCP servers**: add, edit, turn on or off, or remove servers, whether they run on your computer or online. The Antigravity CLI uses the same list. Changes apply to new conversations.

## Settings

In **Settings → Antidian** you can:

- sign in with your Google account, and pick the default model and permission mode;
- turn off **Confirm risky changes in auto mode** to let Auto mode apply deletes, link-rewriting moves, removed properties, and large removals without asking;
- turn off **Inline editor diff** to review edits in the sidebar instead of inside the note;
- turn on **Include open tabs** (see [Privacy](#privacy-and-network-use));
- open or create your vault instructions;
- manage MCP servers and companion plugins, and check for updates to the Antigravity CLI;
- under **Advanced**: use your own copy of the Antigravity CLI, trust a company certificate (for a corporate proxy or VPN), or show raw tool data for troubleshooting.

## How it works

<p align="center">
  <img src="assets/how-it-works.svg" alt="Your vault is reached only through Antidian. Antidian runs the Antigravity CLI, which asks Antidian for vault tools and sends requests to Google's Antigravity backend." width="920">
</p>

Antidian runs Google's official Antigravity CLI (`agy`) in the background. The agent, its models, conversations, commands, and skills come from Antigravity. Antidian adds the chat sidebar and the only way the agent can reach your vault: tools that work through Obsidian itself, so every edit can be reviewed and undone.

## Privacy and network use

- **What is sent to Google**: Antidian signs in with your Google account and sends your prompts, attached media, and the notes and files read during a conversation to Google's Antigravity backend through `agy`. It never uploads your whole vault. To see exactly what a turn sent, open its trace (the eye icon under its answer): your message, the attached Obsidian context, attachments, and every tool result the model received, with their sizes. Antidian keeps its own conversation data in the `sessions/` folder of its plugin folder, not in `data.json`: custom titles, forks, side-thread titles, pinned and deleted conversations, and a little about each turn for its trace (times, tool names, permission mode; no note text). With **Include open tabs** turned on (off by default), the names, headings, and tags of your other open notes are sent too, but not their text.
- **Backend binary**: if `agy` is not installed, Antidian downloads the official Antigravity CLI from Google's release endpoint and verifies it before running it. You can point to your own binary in **Settings → Antidian → Advanced**.
- **Undo history**: so changes can be undone after a restart, copies of notes as they were before each change are kept in the plugin folder (`change-history.json`, at most about 5 MB). They stay on your computer unless you sync your `.obsidian` folder. Clear them from the **Agent changes** window.
- **Hooks and agent plugins in the vault**: these run commands on your computer outside Antidian's checks, so Antidian asks before a conversation starts whenever the vault has any you have not trusted as they are (see [Vault instructions](#vault-instructions)). Your choice is kept on this device, not in the vault.
- **No telemetry**: Antidian has no analytics of its own. The only server it runs is the MCP server, which listens on `127.0.0.1` and requires a bearer token.

<details>
<summary><strong>Why it needs these permissions</strong></summary>

Antidian drives a local agent process, so Obsidian's automated review lists these capabilities on the plugin page:

- **Shell execution** (`child_process`): starts the `agy` binary directly, without a shell, and runs `tar` to unpack its download. The agent gets no shell: its requests to run commands or write files with its built-in tools are rejected, and vault access goes through the MCP server, so its built-in file tools cannot open your vault. Without asking, it may read skill files (`<vault>/.agents/skills/`, `~/.agents/skills/`, `~/.gemini/config/skills/`), the MCP tool schemas `agy` keeps in `~/.gemini/<app-data-dir>/mcp/<server>/`, and offloaded tool outputs for the current session under `~/.gemini/<app-data-dir>/brain/<session>/.system_generated/`, and it may search and open web pages. Anything else it wants to run, such as reading a file elsewhere on your computer, waits for you to choose **Allow once**, **Allow for this session**, or **Deny**. Calls to MCP servers you add yourself and enabled local `*-antidian` companion plugins are allowed. In Plan mode, only read-only tools run without asking: a companion plugin's tools whose names say they only read (such as `get_…` or `list_…`), and other servers' tools marked read-only. Anything else is asked about. When a tool is refused, `agy` ends the turn: Antidian says which tool and why, with a **Continue** button.
- **Filesystem access outside the vault** (`fs`): installs and updates `agy` in `~/.gemini/bin`, reads and deletes this plugin's conversations and logs under `~/.gemini`, and reads a certificate file you configure or files you attach by pasting or dropping.
- **Vault enumeration**: lists files so the agent can search your vault and you can `@`-mention notes. Searching happens locally; only the results the agent asked for are sent.
- **Clipboard**: copies a message when you press its copy button, and reads copied file paths when you paste into the prompt.

</details>

## Contributing

Bug reports and ideas are welcome in [Issues](https://github.com/quangliz/antidian-obsidian-plugin/issues). To work on the code, see [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[0BSD](LICENSE). Antidian is an independent, open-source plugin. It is not made by or affiliated with Obsidian or Google.
