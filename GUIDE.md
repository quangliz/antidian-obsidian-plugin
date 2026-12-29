# Antidian user guide

<p>
  <strong>English</strong> · <a href="GUIDE.zh-CN.md">简体中文</a>
</p>

Everything Antidian does, in detail. For a short overview, see the [README](README.md).

- [Install](#install)
- [Chat](#chat)
- [Reviewing edits](#reviewing-edits)
- [Commands](#commands)
- [Vault instructions](#vault-instructions)
- [Hiding notes from the agent](#hiding-notes-from-the-agent)
- [Slash commands and skills](#slash-commands-and-skills)
- [MCP servers and companion plugins](#mcp-servers-and-companion-plugins)
- [Buttons in notes and the plugin API](#buttons-in-notes-and-the-plugin-api)
- [Settings](#settings)
- [How it works](#how-it-works)
- [Privacy and network use](#privacy-and-network-use)

## Install

**Requirements**: Obsidian Desktop `1.7.2+` and a Google account. Antidian does not run on mobile.

**Price**: Antidian is free, and you sign in with your Google account instead of an API key. It works with Google Antigravity's free plan, within that plan's usage limits; a Google AI Pro or Ultra subscription raises them.

1. [Open Antidian in Obsidian](obsidian://show-plugin?id=antidian), then choose **Install** and **Enable**. If the link does not open, go to **Settings → Community plugins → Browse** and search for *Antidian*, or paste `obsidian://show-plugin?id=antidian` into your browser.
2. Open the sidebar from the ribbon icon, or run `Antidian: Open sidebar`.
3. Click **Sign in with Google** in the sidebar or in **Settings → Antidian**. If `agy` is not installed yet, Antidian downloads it first.

### Coming from Anti-dian?

Up to 1.0.1 the plugin was listed as Anti-dian (id `anti-dian`). Obsidian treats the new id as a separate plugin:

1. Install and enable Antidian. It imports your Anti-dian settings on first start and keeps showing your conversations.
2. Disable and uninstall Anti-dian, then reopen the sidebar. Custom hotkeys have to be assigned again.

## Chat

Type in the prompt bar at the bottom of the sidebar. Ask about the open note, use `@` to mention other notes or attach images, video, audio, or PDFs (up to 25 MB each), `/` for slash commands and skills, and `Shift+Tab` to cycle permission modes (`Ask → Plan → Auto`). Pick the model and thinking level per conversation.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/mention-dark.png">
    <img alt="The prompt bar with the @ menu open, listing attachments, web search, the active note, and matching notes." src="assets/mention-light.png" width="492">
  </picture>
</p>

- **Prompt bar.** In an empty prompt bar, `↑` and `↓` step through the messages you already sent in this conversation, and `Esc` clears the recalled one. While the agent is answering, press `Enter` to queue your next message: it is sent when the answer finishes, and you can edit or discard it until then. To redirect the agent without stopping it, for example when it is searching the wrong notes, click **Send now** on the queued message, or press `Ctrl+Enter` (`⌘↵` on macOS) instead of `Enter`: the agent reads your message at its next step, the answer so far ends there (marked *Redirected by your next message*), and the work continues as a new turn under your message. A step the agent has already started, such as a search, still finishes first. While the agent waits for your answer to a question or permission request, answer it first: until then, the message waits for the answer to finish. Stopping the answer puts the queued message back in the prompt bar. Scroll up freely while the agent streams; a **Jump to latest** button brings you back.
- **Mention a note.** Type `@` and pick a note. The agent gets its full path, so it takes the right one even when several notes share a name; it reads the note itself when your request needs it.
- **Mention a conversation.** Type `@` and pick an earlier conversation from this vault (the `@` menu lists the latest few, and matches as you type) to continue from it: for example, `@Literature review draft an outline from what we found`. Only a reference is sent: the agent reads that conversation's messages and answers (not its tool calls or reasoning) when your request needs them, the latest first, going further back if it has to. It can read only the conversations you mentioned in the open conversation, still after you reopen it. Click a mention in a sent message to open that conversation.
- **Selections.** Text you select in a note, cards you select on a canvas, and elements you select in an Excalidraw drawing show up as a pill above the prompt (such as **3 lines selected** or **2 elements selected**) and are sent with your next message; the selection stays marked in the note while you type. Click the pill to leave it out, as with the active note's pill. To send text from a note without keeping it selected, select it and run `Antidian: Add selection to chat`, or right-click a selection, file, or group of files and choose **Add to Antidian**.
- **Keep the conversation.** Below any assistant response, you can copy it, insert it into your active note, or create a new note from it, or highlight part of a reply to **Quote** it into chat, ask a **Side question** about it, or **Insert** the excerpt directly. You can also save a full conversation as a note, browse conversations grouped by recency or search them (press `/` inside the conversation list), and rewind the conversation to try again: **Rewind to before this message** (under any message you sent) drops that message and everything after it and puts the message back in the prompt bar. If those turns changed notes, a dialog lists the changes and lets you undo them too (**Conversation and changes**) or keep your notes as they are (**Conversation only**). The agent forgets the dropped turns but keeps everything before them, including the notes it read, and the conversation keeps its place and title in the list.
- **Several conversations at once.** **New conversation tab** (the button right after the last tab, or the command) opens another conversation beside the current one. Each tab has its own answer, edits to review, and side questions, so one can work while you talk in another; the top bar lists every tab in place of the title, with a mark on those that need you: a question to answer (`?`), edits to review (a pencil), or an answer that came while you were elsewhere (a check); a pulsing dot means it is still answering. Middle-click a tab to close it; if it has edits to review, Antidian asks first, since closing rejects them (Obsidian's own ways to close a tab do not ask). Tabs are ordinary Obsidian tabs: drag one into the editor area or out into its own window. Each extra tab runs its own copy of the Antigravity CLI, and the model choice applies to all of them.
- **Find in a conversation.** Press `Ctrl/Cmd+F` in Antidian to find text in your messages and the answers; `Enter` and `Shift+Enter` go to the next and previous match, and `Esc` closes the bar. Steps in the thinking trace are not searched; the trace window (the eye icon) has its own search.
- **Pick up where you left off.** Conversation tabs come back with their conversation when you restart Obsidian, reopen a tab you closed with Obsidian's **Undo close tab** (`Ctrl/Cmd+Shift+T`), or change to another saved workspace. Edits that were still waiting for review do not come back.
- **Desktop notifications.** While you are in another app, a system notification tells you when an answer ends, with edits to review if there are any, or when the agent asks you something; click it to go to that conversation. It shows the conversation's title, never its text. Turn it off in **Settings → Antidian → Desktop notifications**.
- **Conversation list.** The sidebar button at the top left opens the list of your conversations. Where Antidian is at least 600 pixels wide, such as in the editor area, its own window, or a wide sidebar, the list is a column that stays beside the chat, in every tab, until you click the button again; drag its edge to resize it. In a narrower view it slides over the chat and closes when you choose. The list shows the same marks as the tabs. If you choose another conversation while the current one is still answering or has edits to review, it opens in a new tab, so nothing is stopped or rejected.
- **Side questions and forks.** Select part of a response and choose **Side question** to ask about that passage in a side card without adding to the conversation, or type `/btw` and a question to ask about the conversation as a whole. Follow-ups stay in that side thread until you close it. Side threads are kept with their conversation: type `/btw` alone or pick it in the conversation list to reopen an earlier one and carry on where it left off. Side answers work like the conversation's: select text to **Quote** it into chat, ask a **Side question** about it, or **Insert** it, and hover an answer to copy it or insert it into the active note. Deleting the conversation deletes its side threads. **Fork conversation from here** on any response starts a new conversation from that point and leaves the original as it was. In the conversation list, each conversation has its forks and its side threads in two folders under it, **Forks** and **Side threads**; choosing a side thread opens its conversation with the thread reopened beside it, and a side thread can be deleted there on its own.
- **Trace each turn.** The eye icon under an answer opens its trace: a timeline of the model's work, each tool call, and any wait for you, with how long each took, which was slowest, and which failed. Select a step to see exactly what the model received from it; the turn's own row shows what was sent with your message (the Obsidian context with the active note, selection, and folder rules, and attachments). Search the steps with `Ctrl/Cmd+F`, and copy what was sent as Markdown to keep a record. Each model call is shown with its model and token counts, read from the Antigravity CLI's own conversation log. Traces work for conversations reopened from history too: Antidian keeps a little about each turn in its plugin folder (its timing, the permission mode it ran in, whether you stopped it, and which tools were refused; no note text), so reopened traces keep their exact times, and a reopened conversation still shows **Stopped** answers, refused-tool notices, and its token totals. Turns recorded by older versions of Antidian are timed from the CLI's log, to the second.

- **Charts.** When numbers read better as a chart, the agent can draw one in its answer: bar, line, pie, doughnut, radar, polar area, scatter, or bubble, in your theme's colors. Ask for one ("chart my spending by category") or let the agent choose. A chart is an ```` ```achart ```` code block holding a [Chart.js](https://www.chartjs.org/docs/latest/) config as JSON, so it still draws after you **Insert** the answer into a note or create a note from it, and you can change its numbers there. Add `"title"` for a heading and `"height"` (in pixels) for its size. If the JSON is wrong, the block says why and shows its text. The chart is drawn only while Antidian is on; without it you see the JSON. Diagrams (`mermaid`) and math (`$…$`) in answers are drawn by Obsidian.
- **Charts that follow your notes.** Ask for a chart in a note that stays up to date ("add a chart of my sleep from my daily notes"), or run the **Insert chart** command. Such a chart has a `"source"` instead of `"data"`, and is redrawn when the notes it reads change. Reading them happens on your computer; nothing is sent to the model. `"source"` is one of:
  - **Note properties**: any of `"folder"`, `"tag"`, `"where"` (properties with a given value), `"hasProperties"`, `"modifiedAfter"`, and `"modifiedBefore"`. Each matching note is one point. Add `"inlineFields": true` to read Dataview fields (`key:: value`, `[key:: value]`) as well; a line with both the label and a value, such as `- [item:: Lunch] [cost:: 12]`, is a point of its own.
  - **A Markdown table**: `"table"` with a link to it, such as `"Budget#^expenses"` (block ID), `"Budget#Expenses"` (first table under a heading), or `"Budget"` (first table in the note). Leave the note out (`"#^expenses"`) for a table in the same note.

  `"x"` is the property or column for the labels and `"y"` the one, or a list of those, with the numbers. For notes, `file.name`, `file.folder`, `file.path`, `file.ctime`, and `file.mtime` work as well. Dates are put in order.

  ```json
  {"type": "line", "title": "Sleep", "source": {"folder": "Daily"}, "x": "file.name", "y": ["sleep", "mood"], "last": "30 days"}
  ```

  - **Time range**: `"last"` keeps a span ending today, such as `"30 days"`, `"12 weeks"`, `"6 months"`, or `"1 year"`, and moves with the date.
  - **Grouping**: `"aggregate"` (`"sum"`, `"avg"`, `"min"`, `"max"`, or `"count"`) turns notes or rows with the same label into one value; `"count"` works without `"y"`. `"by"` (`"day"`, `"week"`, `"month"`, `"quarter"`, or `"year"`) groups dates, and needs an `"aggregate"`. Weeks start on Monday, and periods without notes stay on the axis.
  - **Series settings**: a `"y"` entry can be an object: `"column"`, and any of `"label"`, `"aggregate"`, `"type"` (`"bar"` or `"line"`, to mix them), `"average"` (adds a line with the average of that many points), `"running"` (`true` draws the total so far), and `"axis": "right"` (a second scale). All but the first three are for bar and line charts.

  ```json
  {"type": "bar", "source": {"folder": "Daily"}, "x": "file.name", "y": [{"column": "steps", "average": 7}, {"column": "sleep", "type": "line", "axis": "right"}], "last": "30 days", "goal": {"value": 10000, "label": "Goal"}}
  ```

  Click a bar or point to open the note behind it (at the table row or field), or to choose from a list when several were combined. Values such as `$1,200`, `72 kg`, or `85%` are read as numbers, and a line under the chart says what was left out. `1.200` is read as 1.2 unless another value in the column shows that points group thousands (`1.200.000` or `3,5`). Bubble charts need `"data"`.
- **Chart menu and form.** Right-click a chart to copy it as an image, save the image with your attachments, see its values as a table, or, in a note, choose **Edit chart** to change it in a form with a preview. The form keeps settings it does not show, such as `"options"` and `"where"`. `"goal"` draws a line at a value in any bar, line, scatter, or bubble chart: a number, `{"value", "label"}`, or a list of those.

### What the agent can do in your vault

The agent discovers your vault's folders, tags, and properties without imposing schemas, searches and reads notes, inspects links and backlinks, finds daily notes and fills in your templates following your Daily notes and Templates settings, and edits, moves, or deletes notes through Obsidian itself: moves update links, and deletions follow your trash setting.

## Reviewing edits

Proposed changes appear as a diff inside the note with **Accept** and **Reject**. In the sidebar, each change is shown rendered as the note would look: changed words highlighted, new table rows tinted, and diagrams, math, and HTML drawn before and after; **Raw** switches to the line diff. Inside the note, each changed passage is shown the same way, in place of the text it replaces. Several changes to one note are approved together, and a bar at the bottom lets you jump between waiting edits or decide them all at once. To review edits in the sidebar only, turn off **Inline editor diff** in Settings.

### Permission modes

Pick a mode from the lock icon in the prompt bar. You can switch at any time; while the agent is working, the switch counts from its next edit.

| Mode | Reading notes | Editing notes | Good for |
| --- | --- | --- | --- |
| **Ask** (default) | Automatic | Each edit waits for your **Accept** | Everyday work |
| **Plan** | Automatic | Blocked | Auditing, comparing, outlining |
| **Auto** | Automatic | Valid edits apply at once, except risky ones | Repetitive cleanup |

Even in Auto mode, the agent still asks before a risky change: deleting a note, moving a file other notes link to (Obsidian rewrites those links), removing properties, changing instructions the agent follows (`AGENTS.md`, `GEMINI.md`, or anything in `.agents/`), or removing or replacing much text at once: 20 lines, 200 words, or half of the note. The approval card says why it asked. Turn this off with **Confirm risky changes in auto mode** in Settings.

In every mode, an edit is only applied if it targets a path inside your vault, the note has not changed since the agent last read it in the conversation (to rewrite a whole note, the agent has to read all of it first), and the text it replaces matches exactly one place. The agent can never write the hook, plugin, and MCP files the Antigravity CLI runs (see [Vault instructions](#vault-instructions)).

### Inline edit

Select text (or place the cursor) and run `Antidian: Inline edit`, or pick it from the editor's right-click menu, then say what to change. The proposal appears in place as a word-level diff; refine it, accept it, or discard it, and undo it with `Ctrl/Cmd+Z`. It only reads your vault and runs apart from the sidebar conversation.

### Undo and redo

Every applied change is recorded with a snapshot of the note before it, even after a restart. Before reverting, Antidian warns if a file was edited since the agent touched it, and undone changes can be re-applied with **Redo** from the **Agent changes** window. Run `Antidian: Undo last agent change`, or open the window with `Antidian: Show agent change history`.

## Commands

| Command | What it does |
| --- | --- |
| `Antidian: Open sidebar` | Open the chat sidebar and focus the composer |
| `Antidian: New conversation` | Start a fresh conversation and focus the composer |
| `Antidian: New conversation tab` | Open another conversation next to the current one |
| `Antidian: Search conversations` | Open the conversation list with search focused |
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

## Vault instructions

To tell the agent how to work in your vault (how it is organized, naming and linking conventions, the language of your notes), write them in `AGENTS.md` at the vault root. Run `Antidian: Edit vault instructions` to create or open it. The agent reads it, or `GEMINI.md` and rules in `.agents/rules/`, at the start of every conversation. Each file is cut off after 24 KB.

Rules for one part of the vault go in an `AGENTS.md` (or `GEMINI.md`) inside that folder, for example `Journal/AGENTS.md`. When the open note is in that folder or below it, Antidian sends the file with your message, once per conversation and again when it changes.

The Antigravity CLI also loads lifecycle hooks (`.agents/hooks.json`) and agent plugins (`.agents/plugins/`) from the vault, and, when the vault is inside a Git repository, from the folders above it up to that repository's root. It runs the commands they define as soon as a conversation starts. Because a vault you download or sync could carry them, Antidian lists them and asks before the first conversation, and again whenever they change. You can stop trusting them in **Settings → Antidian → Agent hooks and plugins**. The agent cannot create, change, move, or delete these files itself.

## Hiding notes from the agent

To keep files and folders from the agent, list them in a file named `.antidianignore` at the vault root. Obsidian does not show files whose name starts with a dot, so edit it in **Settings → Antidian → Ignored files**, which also counts how many files your patterns hide, or in any text editor. It is written like a `.gitignore`, one pattern per line:

```gitignore
# A folder and everything in it
Journal/

# One file in every client's folder
Clients/*/contract.md

# Every PDF
*.pdf

# Everything in Private except one note
Private/*
!Private/Reading list.md
```

Upper and lower case count as the same. To make an exception inside a folder, write the folder as `Private/*`, as above: with `Private/`, nothing in it can be let back in.

The file follows your notes the way links do: when you rename or move a file or folder in Obsidian, or the agent moves one, the patterns that name it are updated and a notice says so. For example, renaming `Private` to `Personal` turns `Private/*` into `Personal/*`. Patterns that match by wildcard, such as `*.pdf`, stay as they are, and a note you move out of a hidden folder is no longer hidden, unless a pattern names the note itself. Obsidian does not report a rename made outside it, for example in your file manager, so update the file yourself then.

The agent cannot read, search, list, edit, move, or delete a hidden file, or create one that a pattern matches. If it asks for one by its path, it is told that you keep it hidden. Links to and from hidden notes are left out of what it sees about links.

Antidian does not send a hidden note for you either: when one is open, its name in the composer is struck through, and it is not used as context. Hidden notes are missing from the `@` menu, and adding a selection, attaching the file from the vault, or running an inline edit in it shows a notice instead.

Changes to the file apply from your next message, or from the agent's next tool call in a running turn. If the file exists but cannot be read, everything is hidden until it can be.

What it does not cover:

- **Content already sent** stays in that conversation. Start a new one after hiding a note.
- **Text in visible notes**: a note you did not hide is sent as written, including the name of a hidden note it links to or anything it quotes from it.
- **Links when a note moves**: if the agent moves a visible note, Obsidian updates the links to it in hidden notes too. The agent may be told how many notes link to it, but not which hidden ones.
- **Vault instructions, rules, and skills**: the Antigravity CLI reads the root `AGENTS.md` or `GEMINI.md`, and the rules and skills in `.agents/`, itself. If a pattern matches one of them, **Ignored files** in the settings names it.
- **Your own MCP servers and companion plugins** have their own access to files.
- **What you paste, or attach from outside Obsidian**, is sent, even if it is a copy of a hidden file.
- **Other devices**: Obsidian Sync does not sync this file, so create it on each device.

## Slash commands and skills

Every command and skill the agent offers shows up after `/`, and each command also appears in the command palette as `Antidian: Run /<name>`, so you can bind it to a hotkey. It runs on the selected text, if any.

A skill teaches the agent a workflow you repeat, such as a weekly review or a reading note template. Create a folder in `.agents/skills/` in your vault with a `SKILL.md` file inside:

```markdown
---
name: weekly-review
description: Summarize this week's daily notes into a weekly review.
---
Read the daily notes from the last 7 days, then write a review with three sections: Done, Open, and Next.
```

The skill appears after `/` and in the command palette as `Antidian: Run /weekly-review` right away, and runs in conversations that are already open. A skill you add, edit, or delete outside the settings shows up the next time you type `/`. Skills in `~/.agents/skills/` work in every vault; they show up in new conversations.

You can also manage the vault's skills in **Settings → Antidian → Skills**: add one, edit its name, description, and instructions, or delete it. Renaming moves the whole folder, other fields in the frontmatter are kept, and a deleted skill goes to the trash. A skill whose `SKILL.md` is broken shows the problem and, where it can, a **Repair** button.

The [`examples/skills/`](examples/skills/) folder has ready-made skills for Canvas, Bases, and Dataview, which teach the agent those formats, and workflow skills that only propose changes: `inbox-triage` sorts an inbox folder, `vault-doctor` checks for broken links, orphans, duplicate titles, and empty notes, `link-mentions` turns plain mentions of a note into links, `daily-catch-up` creates missed daily notes from your template, and `vault-onboarding` drafts your `AGENTS.md`. Copy the ones you want into `.agents/skills/`.

One skill comes with Antidian: `achart` teaches the agent the [chart](#chat) format, including charts that follow your notes. It is in every vault without adding files to it, and the agent reads it when you ask for a chart in a note, or run `/achart`. To change it, add a skill named `achart` to your vault: yours is used instead.

## MCP servers and companion plugins

Add more tools in **Settings → Antidian → MCP servers**:

- **Companion plugins**: Obsidian plugins made to work with Antidian, such as **Excalidraw MCP**, are found automatically once enabled, and show as **stopped** while their server is not running. Turn each one on or off in this list.
- **Your own MCP servers**: add, edit, turn on or off, or remove servers, whether they run on your computer or online. The Antigravity CLI uses the same list. Changes apply to new conversations.

## Buttons in notes and the plugin API

A code block such as ```` ```antidian ```` with `label:` and `prompt:` lines (and `new: true` for a fresh conversation) becomes a button that sends its prompt to the sidebar; the prompt is shown under it, and nothing runs until you click. Other plugins (QuickAdd, Templater, your own scripts) can send prompts and run commands through `app.plugins.plugins.antidian.api`.

## Settings

In **Settings → Antidian** you can:

- sign in with your Google account, and pick the default model and permission mode;
- turn off **Confirm risky changes in auto mode** to let Auto mode apply deletes, link-rewriting moves, removed properties, changed instructions, and large removals without asking;
- turn off **Inline editor diff** to review edits in the sidebar instead of inside the note;
- turn on **Include open tabs** (see [Privacy](#privacy-and-network-use));
- open or create your vault instructions;
- choose the **Ignored files** the agent cannot see (see [Hiding notes from the agent](#hiding-notes-from-the-agent));
- manage skills, MCP servers, and companion plugins, and check for updates to the Antigravity CLI;
- under **Advanced**: use your own copy of the Antigravity CLI (on this device only), trust a company certificate (for a corporate proxy or VPN), or show raw tool data for troubleshooting.

## How it works

<p align="center">
  <img src="assets/how-it-works.svg" alt="Your vault is reached only through Antidian. Antidian runs the Antigravity CLI, which asks Antidian for vault tools and sends requests to Google's Antigravity backend. Every edit is staged, checked, and waits for your review before it is applied with an undo snapshot." width="920">
</p>

Antidian runs Google's official Antigravity CLI (`agy`) in the background. The agent, its models, conversations, commands, and skills come from Antigravity. Antidian adds the chat sidebar and the only way the agent can reach your vault: tools that work through Obsidian itself, so every edit can be reviewed and undone. For the technical details, see [ARCHITECTURE.md](ARCHITECTURE.md).

## Privacy and network use

- **What is sent to Google**: Antidian signs in with your Google account and sends your prompts, attached media, and the notes and files read during a conversation to Google's Antigravity backend through `agy`. It never uploads your whole vault, and it leaves out the files you list in `.antidianignore` (see [Hiding notes from the agent](#hiding-notes-from-the-agent) for what that does not cover). To see exactly what a turn sent, open its trace (the eye icon under its answer): your message, the attached Obsidian context, attachments, and every tool result the model received, with their sizes. Antidian keeps its own conversation data in the `sessions/` folder of its plugin folder, not in `data.json`: custom titles, forks, side-thread titles, pinned and deleted conversations, and a little about each turn for its trace (times, tool names, permission mode; no note text). With **Include open tabs** turned on (off by default), the names, headings, and tags of your other open notes are sent too, but not their text.
- **What answers can do**: an answer or a proposed edit only shows code that other plugins would run in a note, such as `dataviewjs` blocks, inline Dataview queries, and Templater commands. Images from the web and embedded notes show as links there, so nothing loads until you click. In your notes they work as usual.
- **Web pages**: the agent asks before it opens a page, and shows the full address. **Allow for this session** covers that site only.
- **Backend binary**: if `agy` is not installed, Antidian downloads the official Antigravity CLI from Google's release endpoint and verifies it before running it. You can point to your own binary in **Settings → Antidian → Advanced**. That choice is kept on this device, not in the vault: when a vault's settings name a program (older versions saved it there), Antidian asks before it runs it, once per device.
- **Undo history**: so changes can be undone after a restart, copies of notes as they were before each change are kept in the plugin folder (`change-history.json`, at most about 5 MB). They stay on your computer unless you sync your `.obsidian` folder. Clear them from the **Agent changes** window.
- **Hooks and agent plugins in the vault**: these run commands on your computer outside Antidian's checks, so Antidian asks before a conversation starts whenever the vault, or the Git repository it is in, has any you have not trusted as they are (see [Vault instructions](#vault-instructions)). Your choice is kept on this device, not in the vault.
- **No telemetry**: Antidian has no analytics of its own. The only server it runs is the MCP server, which listens on `127.0.0.1` and requires a bearer token.

### Why it needs these permissions

Antidian drives a local agent process, so Obsidian's automated review lists these capabilities on the plugin page:

- **Shell execution** (`child_process`): starts the `agy` binary directly, without a shell, and runs `tar` to unpack its download. The agent gets no shell: its requests to run commands or write files with its built-in tools are rejected, and vault access goes through the MCP server, so its built-in file tools cannot open your vault. Without asking, it may read skill files (`<vault>/.agents/skills/`, `~/.agents/skills/`, `~/.gemini/config/skills/`, and the ones that come with Antidian in `~/.gemini/<app-data-dir>/skills/`), the MCP tool schemas `agy` keeps in `~/.gemini/<app-data-dir>/mcp/<server>/`, and offloaded tool outputs for the current session under `~/.gemini/<app-data-dir>/brain/<session>/.system_generated/`, and it may search the web. Opening a web page (`http` or `https` only), because the site receives the whole address, and anything else it wants to run, such as reading a file elsewhere on your computer, waits for you to choose **Allow once**, **Allow for this session**, or **Deny**. Calls to MCP servers you add yourself and enabled local `*-antidian` companion plugins are allowed. In Plan mode, only read-only tools run without asking: a companion plugin's tools whose names say they only read (such as `get_…` or `list_…`), and other servers' tools marked read-only. Anything else is asked about. When a tool is refused, `agy` ends the turn: Antidian says which tool and why, with a **Continue** button.
- **Filesystem access outside the vault** (`fs`): installs and updates `agy` in `~/.gemini/bin`, writes the skill that comes with Antidian to `~/.gemini/<app-data-dir>/skills/`, reads and deletes this plugin's conversations and logs under `~/.gemini`, and reads a certificate file you configure or files you attach by pasting or dropping.
- **Vault enumeration**: lists files so the agent can search your vault and you can `@`-mention notes. Searching happens locally; only the results the agent asked for are sent.
- **Clipboard**: copies a message when you press its copy button, and reads copied file paths when you paste into the prompt.
