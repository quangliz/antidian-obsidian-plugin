# Antidian Architecture & Technical Reference

This document covers the internal architecture, MCP tool surface, mutation pipeline, session storage, backend management, and development workflow for **Antidian**.

For a user-facing overview, see [README.md](./README.md). For setup and pull requests, see [CONTRIBUTING.md](./CONTRIBUTING.md); for coding rules, see [AGENTS.md](./AGENTS.md).

## Runtime & Transport Architecture

Antidian delegates reasoning to the official **Antigravity CLI (`agy`)** over ACP (Agent Client Protocol) while enforcing Obsidian vault boundaries through a local loopback HTTP MCP server (`antidian-vault` with bearer token authentication):

```text
AntidianView (Obsidian Sidebar UI)
  → Agent (src/core/agent/)
      → ContextCompiler (active note outline/selection, mode notice)
      → AntigravityProvider / AntigravityAcpClient (spawns `agy acp`)
      → McpToolServer (127.0.0.1 HTTP MCP server `antidian-vault`)
          → ToolRegistry (16 vault tools + `update_focus`)
              → ObsidianVaultAdapter / StagedVaultOverlay / ChangeStagingManager
```

## Module Layout & Boundaries

Antidian enforces a strict one-way dependency boundary (`src/main.ts` → `src/obsidian/` → `src/core/`):

- `src/core/` — Pure harness runtime with **no Obsidian SDK imports**:
  - `agent/` — Agent orchestration loop and default system prompt.
  - `context/` — `ContextCompiler` (deduplicated active note outline/selection and selected Canvas cards, Plan Mode notice, forked context handling); `PromptHistoryNavigator` for ↑/↓ recall in the composer; `TurnQueueManager`, the single-slot queue for messages sent while a turn runs).
  - `link-graph.ts` — Pure vault link graph traversal, backlink context extraction, 2-hop neighborhood BFS, vault topology views (`unresolved`, `orphans`, `hubs`), and opt-in unlinked mention matching.
  - `search.ts` — `rankSearchResults`: one `search_notes` result per file (its best match, scored up for further matches, `matches` count), at most 50.
  - `vault-overview.ts` — Pure zero-disk-I/O vault taxonomy rollup (depth-capped folder direct/recursive counts, normalized nested tag frequencies, and frontmatter property types with privacy-safe repeated-only sample values).
  - `inline-edit/` — Inline edit prompt/response formatting, position mapping and preview diffs, plus a lazy auxiliary ACP runtime. Its read-only Plan context remains in force between turns, and prompts, resets and cleanup cannot overlap.
  - `conversation-runtime.ts` — `ConversationRuntime`: what one conversation tab runs on (its own `AntigravityProvider` and `agy` process, `McpToolServer`, `ChangeStagingManager` and overlay, tool registry from `tools/vault-registry.ts`, `MutationGate`, `ContextCompiler`, `Agent`, and `SideChatService`), so tabs can run turns at the same time. The validator, diff generator, and applicator (with the undo history) are shared. MCP call IDs are numbered across all servers, since inline review in notes is keyed by them.
  - `side-chat/` — Side questions, asked from **Side question** on a selected passage of a response or with `/btw`: `parseSideQuestion`, the prompt that carries the main conversation (`buildSideQuestionPrompt`, capped at 16k characters) and the selected passage (`formatSideQuestion`, capped at 4k characters), and `SideChatService`, a separate read-only (Plan) `agy` process under its own app-data dir (`<app-data-dir>-aux`) whose thread is never added to the sidebar session. `threads.ts` (pure) keeps the saved side threads: `recordSideThread` / `forgetSideThreads` maintain `settings.sideThreads` (side session ids by main session id, newest first, at most 20 each; dropped ones have their `agy` data deleted), and `sideThreadTurns` / `parseSideQuestionPrompt` turn a `session/load` replay back into the questions as typed. `SideChatService.resume` loads a saved thread into the side process so follow-ups continue it, and a process restarted for new settings reloads the open thread.
  - `prompt-button.ts` — Parses ```` ```antidian ```` note blocks (`label:`, `new:`, multi-line `prompt:`) into prompt buttons.
  - `models/` — ACP client (`antigravity-acp.ts`), tool permission policy (`tool-permissions.ts`), ACP form elicitation parser/encoder (`elicitation.ts`), plan/focus progress parser (`plan.ts`), provider wrapper (`antigravity-provider.ts`), local HTTP MCP server (`mcp-tool-server.ts`), managed binary downloader/updater (`agy-binary-manager.ts`), and diagnostics (`agy-diagnostics.ts`).
  - `sessions/` — Trace recording and replay merging (`trace.ts`, including rebuilding image-only turns the CLI does not replay), `agy` transcript loading (`transcript.ts`), conversation export (`export.ts`), and response-to-note helpers (`response-note.ts`).
  - `skills/` — Recognizes skill reads in tool traces. `vault-skills.ts` manages vault-local SKILL.md files through a storage port, validating folder boundaries and revisions and preserving YAML metadata.
  - `tools/` — `ToolRegistry` and the tool definitions.
  - `transactions/` — `ChangeStagingManager`, `StagedVaultOverlay`, `ChangeSetValidator`, `ChangeSetDiffGenerator`, `MutationGate`, `ChangeSetApplicator`, `ChangeHistory` (with content hashing, conflict-aware undo, and redo snapshots), pending review queue helpers (`pending-review.ts`), and Markdown structural helpers (including atomic multi-hunk `applyMultiBlockReplace`).
  - `types/` — Core domain and service interfaces (`vault`, `context`, `changes`, `model`, `sessions`, `elicitation`, `plan`, `permissions`, `companion-mcp`).
- `src/obsidian/` — Obsidian SDK integration:
  - `adapters/` — `Vault`, `MetadataCache`, `Workspace`, and `Editor` adapters.
  - `commands/` — Command palette registrations and editor context menu hooks.
  - `editor/` — CodeMirror 6 `InlineDiffController` for inline write approvals and `revealPendingReview` navigation in open Markdown views. `inline-edit.ts` keeps proposed edit anchors per CodeMirror editor; Accept checks the original file, current selection and permission mode before applying through Obsidian’s editor undo history.
  - `api.ts` — `createAntidianApi`, the frozen public API at `app.plugins.plugins.antidian.api` (`prompt`, `runCommand`, `listCommands`, `isRunning`, `stop`). Prompts run in the sidebar like typed ones and follow the permission mode.
  - `prompt-button.ts` — Renders ```` ```antidian ```` blocks as buttons that send their prompt through the API; the prompt text is always shown and nothing runs until clicked.
  - `response-actions.ts` — Insert-at-cursor (via `editor.replaceSelection` with native undo) and create-note handlers for assistant responses.
  - `views/` — Sidebar view (with sticky auto-scroll state in `scroll-anchor.ts` and permission mode cycling in `mode-cycle.ts`), sign-in screen shown instead of the prompt bar until the backend is usable (`sign-in-view.ts`), prompt bar (autocomplete chips, selection chips, drag-and-drop/clipboard media attachments, media preview modal), docked pending-changes review bar (`pending-changes-bar-view.ts`), docked interactive question/poll card (`elicitation-card-view.ts`), docked side question card (`side-chat-card-view.ts`; the selected passage shows as the prompt bar's quote chip; the list shown by `/btw` alone reopens the conversation's earlier side threads; answers are selectable, with Copy and Insert on hover, and a second `ResponseQuotePopover` over the card's slot gives their selections Quote, Side question, and Insert), tool permission card (`permission-card-view.ts`), floating response selection popover (`response-quote-popover.ts`: Quote, Side question, Insert; over main answers or, with its `bodySelector`, side answers), thinking trace, diff renderer, model menu, conflict-aware change history modal, and resizable recency-grouped session drawer (`session-menu-view.ts`; under each conversation, a **Forks** folder with its fork tree and a **Side threads** folder with its saved side threads, which open the conversation and reopen the thread).
- `src/main.ts` — Thin composition root that wires services, registers tools/views/commands, and handles lifecycle cleanup. It hands each conversation tab (`AntidianView` leaf) a runtime: the first tab gets the primary one, started with the plugin, which also answers account-wide questions (sign-in, models, quota, slash commands); further tabs get their own, stopped when the tab closes. A closed tab frees the primary runtime after resetting its session. Commands and the plugin API act on the tab used last, and opening a conversation already open in another tab shows that tab instead, so two `agy` processes never continue one session.
- `src/settings.ts` — Persisted plugin settings and `AntidianSettingTab`.

## MCP Tools (`antidian-vault`)

Note access goes through `ToolRegistry` exposed over `McpToolServer` so the model never bypasses Obsidian's vault boundaries:

| Category | Tools |
| --- | --- |
| **Read & Explore** | `get_vault_overview`, `list_notes`, `get_note_outline`, `inspect_links`, `search_notes`, `read_note`, `get_daily_note`, `get_template` |
| **Structural Mutations** | `replace_block`, `patch_note`, `append_note`, `update_frontmatter`, `create_note`, `edit_note` |
| **File Operations** | `move_note` (move or rename; Obsidian updates links per the user's settings), `delete_note` (text files only, to the trash) |
| **Progress Tracking** | `update_focus` (intercepted into live focus UI; hidden from trace rows) |

`get_vault_overview` is a zero-disk-I/O discovery tool backed by `src/core/vault-overview.ts`, `Vault.getMarkdownFiles()`, and `MetadataCache.getFileCache()`. It accepts optional `folder` (vault-boundary checked, excluding hidden paths), `depth` (`1`–`5`, default `2`), `sections` (`folders`, `tags`, `properties`), and `limit` (`1`–`100`, default `30`), returning folder direct/recursive note counts, normalized nested tag rollups (without double-counting per note), and discovered frontmatter property types with privacy-safe sample values emitted only when exact values repeat across `>= 2` distinct notes (capped at 8 values, `<= 60` chars each).

`list_notes` filters by folder, tag, frontmatter properties (`where`: wanted values, compared as text ignoring case, matching one item of a list and the target of a `[[link]]`; `hasProperties`: non-empty keys), and modification dates (`modifiedAfter` inclusive, `modifiedBefore` exclusive, `YYYY-MM-DD` as local midnight). The matching is pure (`src/core/note-filter.ts`); each listed note carries the values of the properties it was filtered on.

`inspect_links` is a read-only link-graph tool backed by `src/core/link-graph.ts` and Obsidian's `MetadataCache` (`resolvedLinks`, `unresolvedLinks`, `getFileCache`). In **note mode** (`path`), it returns resolved and unresolved outgoing links, embeds (`![[...]]`), contextual backlinks (enclosing heading, 1-based line, and snippet via capped lazy `cachedRead`, default `limit` 20, max 50), optional `depth: 2` neighborhood, and opt-in `includeUnlinkedMentions` (word-boundary matches of note title and frontmatter aliases ≥3 chars, skipping frontmatter, code, and existing links, within bounded file/time limits). In **vault/folder mode** (`view: "unresolved" | "orphans" | "hubs"`, optional `folder`), it audits dangling links, orphan notes, and hub notes with zero disk reads.

`replace_block` accepts either a single `oldText`/`newText` pair or `edits: Array<{ oldText, newText }>` (up to 25 non-overlapping edits) applied atomically against the original note content (`applyMultiBlockReplace`), rejecting ambiguous inputs and overlapping spans (`operation_conflict`). Multi-hunk calls generate full-file grouped hunks (`oldStartLine` omitted) so `InlineDiffController` renders every hunk under a single Accept/Reject approval and one atomic Undo snapshot in `ChangeHistory` (avoiding Ask-mode's per-file pending lock and unnecessary `edit_note` rewrites).

`read_note` reads any vault file; asked for a heading the note does not have, it returns the whole note with `headingNotFound: true`. Non-text files (`src/core/files.ts`) return a `FileToolResult`, which `McpToolServer` sends as an MCP image/resource block; the bytes never reach the UI or traces. `agy` passes small files straight to the model and offloads larger ones to its own session folder, where the model opens them with the built-in `read_file` (no permission request, no vault access). `agy` has no Office reader (its CLI falls back to shell scripts, which Antidian rejects), so `read_note` returns the text of Office documents itself (`src/core/office.ts`). `ChangeSetValidator` rejects text edits to these files.

`get_daily_note` and `get_template` (`src/core/tools/templates.ts`) read the settings of Obsidian's core Daily notes and Templates plugins through `NoteTemplateService` (`src/obsidian/adapters/note-templates.ts`, which reads the untyped `app.internalPlugins` registry and formats dates with Obsidian's `moment`). `get_daily_note` resolves `today`, `yesterday`, `tomorrow`, a day offset, or `YYYY-MM-DD` (`src/core/templates.ts`, pure) to the note's path and whether it exists, and for a missing note returns `initialContent`: the daily-note template with `{{title}}`, `{{date}}`, `{{time}}`, and `{{date:FORMAT}}` filled in. `get_template` lists the templates folder or renders one template the same way. Neither writes: the model creates notes with `create_note` and the rest of the staged pipeline. Templater tags (`<% %>`) are left as written and flagged with `usesTemplater`.

`McpToolServer` binds a per-turn `ToolContext` (active context, `permissionMode`, read `mtime` tracking, and `reviewMutation` callback) and blocks mutating tools (`tool.mutates === true`) at the MCP boundary when in `plan` mode.

## Slash Commands & Skills

`agy` owns skills: it discovers `.agents/skills/<name>/SKILL.md` in the vault plus the user's global skills (`~/.gemini/config/skills/` and `~/.agents/skills/`), and the model reads a skill with the built-in `read_file`. For files outside a workspace, such as the vault's skills, `agy` asks permission first (see [Tool Permissions](#tool-permissions)). Antidian surfaces skills and provides a local settings panel:

- **Skills settings**: `VaultSkillSettings` (`src/obsidian/views/skills-settings-view.ts`) lists skills as ordinary setting rows, like the MCP servers, and edits `.agents/skills/<name>/SKILL.md` through `VaultSkillStore` and Obsidian's `DataAdapter`. Name changes move the whole folder (using a temporary sibling for case-only renames); a failed save attempts to restore the original folder and document. Deletion uses system or vault trash, never permanent removal. The panel does not execute skills.
- `agy acp` advertises commands and skills with `available_commands_update` after a session starts. `AntigravityAcpClient` keeps the list for the prompt bar's `/` menu, minus `HIDDEN_COMMANDS` (built-ins that spawn subagents, run on timers, or write files directly). `/clear` is Antidian's own.
- The CLI runs a command or skill that starts the prompt; attached context (below) does not get in its way.
- **Obsidian commands**: `SlashCommandRegistry` (`src/obsidian/commands/slash-commands.ts`) keeps one `Run /<name>` command per advertised command or skill, so each can get a hotkey. `planSlashCommandSync` (pure) adds and removes commands as the list changes; names whose command ids collide keep the first. The list is saved in `cachedMetadata.commands` (and validated again on load), so the commands exist, and the `/` menu is filled, before a session starts. Running one opens the sidebar and sends `/<name>`, followed by the editor's selection as a quoted block (`slashCommandPrompt`), since the CLI only runs a command that starts the prompt. While an answer is coming, it shows a notice instead.
- `/compact` is sent without context, and the active note is re-sent on the next turn. The CLI completes it without a reply, so replay inserts one to keep it apart from the next prompt.

## MCP Servers & Companion Plugins

Besides `antidian-vault`, the agent can use two kinds of extra MCP servers:

- **User servers**: `agy` reads them itself from `~/.gemini/config/mcp_config.json`, the same file the terminal CLI uses. The **MCP servers** settings rows and `McpServerModal` list, add, edit, toggle (`disabled`), and remove entries through `src/core/models/mcp-config.ts` (`stdio` with command, args, and env, or HTTP with URL and headers). Changes apply to new conversations.
- **Companion plugins**: `discoverCompanionMcpServers` (`src/obsidian/adapters/companion-mcp.ts`) looks for enabled Obsidian plugins whose id ends in `-antidian` and that expose `getAntidianMcpServer()`. `normalizeCompanionMcpServer` (`src/core/types/companion-mcp.ts`, pure) accepts only a valid server name that is not reserved, and a plain `http:` URL on `127.0.0.1` or `localhost` (or a stopped descriptor with `status: 'stopped'` / `running: false`, and, when `getAntidianMcpServer()` returns `null`/`undefined`, the plugin's optional `getAntidianMcpServerStatus()` descriptor or else `stoppedCompanionMcpServer`). Stopped companions are surfaced in Settings with their stopped state, while only running, enabled servers (`isCompanionMcpServerRunning`) are added to `session/new` as HTTP servers (`toAcpHttpMcpServer`); names already used by a running companion are skipped. Each can be turned off in settings (`disabledCompanionMcps`).

Both kinds are allowed without asking, except mutating tools in Plan mode (see [Tool Permissions](#tool-permissions)).

## Vault Instructions

`agy` loads always-on rules from its working directory, the vault: `AGENTS.md` and `GEMINI.md` at the root and rules in `.agents/rules/`, each cut to 24,000 bytes. Antidian never sends these files itself, which would duplicate them. It only helps the user find and edit them (`src/core/vault-instructions.ts`, `src/obsidian/vault-instructions.ts`): the `Edit vault instructions` command and the **Vault instructions** settings row open `AGENTS.md` (else `GEMINI.md`), or create `AGENTS.md` from a template whose guidance sits in an HTML comment. The settings row warns when a file is over the size limit.


- **Folder instructions**: `agy` reads rule files only from its working directory and its parents, so an `AGENTS.md` or `GEMINI.md` inside a vault folder is never loaded by it. `ContextCompiler` sends those of the active note's folders (`folderInstructionCandidates`, outermost first, vault root and dot-folders left out, each cut to 24 KB on a line boundary) with the turn context, as `Folder instructions` blocks. A file is sent once per session and again when its text changes (`sentFolderRules`, keyed by a content hash); `/compact`, a new session, or a fork by text sends them again.
- **Executable customizations**: `agy` also loads `hooks.json`, `plugins.json`, `mcp_config.json`, and `plugins/<name>/{hooks.json,mcp_config.json,mcp.json}` from `.agents/` (or `.agent/`, `_agents/`, `_agent/`) in the vault and runs what they define (hook commands through `sh -c`, plugin MCP servers as processes) on `session/new` and before model calls, without asking and outside `classifyToolPermission`. Verified with `agy` 1.5.27 in both `-p` and `acp` mode; `enableJsonHooks: false` in its `settings.json` does not turn them off. `findExecutableCustomizations` (`src/core/workspace-customizations.ts`, pure) lists them, and `createWorkspaceTrustGuard` (`src/obsidian/workspace-trust.ts`) runs as the client's `guardWorkspace` option before every `session/new`, `session/load`, `session/resume`, `session/fork`, and `session/prompt` (agy reads hooks when a prompt runs, so a session created before the files appeared must not slip through) (in the sidebar, inline edit, and side question clients): when the files' fingerprint (paths and contents) is not the trusted one, it asks with `ConfirmActionModal` and throws if the user declines. The trusted fingerprint is kept in `window.localStorage`, not in the vault's `data.json`, so a vault cannot ship its own trust. **Settings → Agent hooks and plugins** shows the files and can revoke the trust. The agent cannot write them: `ChangeSetValidator` refuses any change that creates, edits, moves, deletes, or moves a file onto one of these paths (`isExecutableCustomizationPath`, case-insensitive: the root `hooks.json`, `plugins.json`, `mcp_config.json`, and everything under `plugins/` of each root) with `protected_path`, in every permission mode.
## Tool Permissions

`agy` sends `session/request_permission` before a built-in tool or MCP call runs, and **ends the turn when one is refused**. `classifyToolPermission` (`src/core/models/tool-permissions.ts`, pure) decides each request from the tool name (`toolCall.name`, else the raw name its `tool_call` update gave, else the title) and its arguments:

| Verdict | Requests |
| --- | --- |
| **Allow** | The vault server (`mcp_antidian-vault_*`, or `call_mcp_tool` to it), which enforces the permission mode itself. Other MCP tools (`call_mcp_tool`, `mcp_<server>_<tool>`: servers from `mcp_config.json` and companion plugins), plus read-only MCP tools in Plan mode (`isReadOnlyMcpTool`: annotated `readOnlyHint: true`, ACP `kind` `read`/`search`, or, for companion servers only, read-only tool names; never with write-target arguments). Built-ins that touch no local file (`search_web`, `read_url_content`, `view_content_chunk`, `ask_question`, `update_steps`, `update_focus`). File reads (`read_file`, `view_file`) of files inside a subfolder of a `readFileRoots` root, and folder reads (`list_dir`, `find_by_name`, `grep_search`) at or below one. |
| **Refuse** | Built-in file tools that reach into the vault (including relative paths and `..`), built-in file writes (`write_to_file`, `replace_file_content`, …), and shell tools (`run_command`, …). |
| **Ask** | Everything else: reads elsewhere on disk, other built-ins (browser, image generation, …), and mutating or ambiguous MCP tools in Plan mode. |

`readFileRoots` lists `<vault>/.agents/skills/`, `~/.agents/skills/`, `~/.gemini/config/skills/`, `~/.gemini/<appDataDir>/mcp/` (one schema file per MCP tool, which the model reads before calling it), and `~/.gemini/<appDataDir>/brain/<sessionId>/.system_generated/` (large tool outputs such as `steps/<n>/output.txt`). Paths may be `file://` URIs, as `agy` names offloaded outputs (`toAbsolutePath`).

- **Asking**: `AntigravityAcpClient` puts requests to `onPermissionRequest` one at a time (`permissionQueue`); the view shows `PermissionCardView` above the prompt bar with **Allow once**, **Allow for this session**, and **Deny** (keys `1`–`3`). A session allowance covers the same tool in the same folder (or the same MCP tool, or the same other built-in) until the session changes (`resetSession`). The client answers with `allow_once`, never `allow_always`, which `agy` would keep. Stop, a session switch, or the end of the turn cancels the question. Once a request was refused in a turn, later ones are refused without asking, because `agy` ends the turn anyway.
- **Reporting**: refusals are kept per turn with their reason (`BlockedTool`: `vault`, `write`, `shell`, `user`, `unanswered`) and returned as `blockedTools`. `agy` may end such a turn as `cancelled`; that is not taken for the user's Stop. The view shows `describeBlockedTools` under the answer with a **Continue** button that sends `blockedContinuePrompt`, and a turn with no text keeps `blockedToolsReply` in its history.

## Turn Context

`ContextCompiler` builds the active note, selection, Plan Mode notice, forked history, and (with **Include open tabs** on, off by default) other open tabs as one text. Open tabs come from `ObsidianWorkspaceAdapter` (main-area Markdown leaves, including ones not loaded since startup) and are sent as outlines only: at most 8, each with its tags and first headings. Like the active note, they are sent again only when the set of open notes changes; switching between tabs already open sends nothing new. `AntigravityAcpClient` sends it beside the user's text as an embedded `resource` block named by `CONTEXT_RESOURCE_URI`:

- The URI is a `file:` one that names no real file. `agy` inlines resources with other schemes into the user's text, but keeps a `file:` resource apart: replay shows it as a `resource_link`, which Antidian ignores.
- `agy` transcripts mark it as `@[...]` mentions in the request text (removed by `transcript.ts`) and store its body in the metadata that follows, where forked history is read from.
- `stripCompiledContext` is only for sessions from before this, when the blocks were prepended to the prompt.

The workspace adapter reads local Markdown, Canvas, and Excalidraw selections from the current content view; the active file is that view's file of any type (a canvas, Excalidraw drawing, or PDF too), and only a Markdown editor supplies a text selection and cursor. The selection, canvas, and Excalidraw pills share the active note pill's look and its included/excluded states. The composer only attaches selections it displayed and that are still current; toggles exclude them from that turn. Queued sends also require the selection to match what was displayed when the message was queued. Canvas and Excalidraw summaries are deduplicated by path, IDs and summary text, so editing a selected card or element can send its updated summary. No web content is collected. Editor marks use a registered CM6 extension and Reading View highlights use each note's own window registry. The adapter cleans up document listeners, timers and pending highlight retries with the windows and plugin.

## Model & Thinking Level

Model choices come from ACP `configOptions` (`model` and `thought_level`), kept as `ModelConfig` and cached in settings for startup. `session/set_config_option` changes them, and `config_option_update` keeps them current:

- `agy` only reports the thinking levels of the current model, and resets both options when a session is loaded, so the client re-applies the wanted values to every session, and starts one when a choice is made without it (such as right after **New session**).
- The levels of each model are cached as they are reported, so the menu can show them before a session has started.
- A wanted level the model does not offer is skipped, and used again with a model that does.
- The model menu shows the levels as a draggable bar (`effort-slider.ts`): a transparent range input inside a native `Menu` item, sent on release. A click on a model keeps the menu open and `refresh()` shows its levels in place. The menu turns off native (macOS) menus for it.
- A model ID saved by an older version (such as `gemini-3.8-flash-low`) is a valid `model` value that also sets the level.

## Interactive Questions (ACP Elicitation)

During ACP `initialize`, `AntigravityAcpClient` advertises `clientCapabilities.elicitation.form: {}`. When the model invokes `agy`'s built-in `ask_question` tool (or another form elicitation), `agy acp` sends a JSON-RPC `elicitation/create` request (`mode: "form"`):

- `src/core/models/elicitation.ts` parses `requestedSchema` into typed fields, pairing `<key>` + `<key>_other` into single-select or multi-select questions with an integrated write-in `"Other"` option and `(Recommended)` badge extraction (while also supporting generic text, number, and boolean fields).
- `ElicitationCardView` renders the interactive card docked above the prompt bar with numbered shortcuts (`1`–`9`), keyboard navigation (`←`/`→`, `↑`/`↓`, `Enter`), stepper tabs for multi-question polls, and **Skip** / **Submit** actions.
- Responses are returned over ACP (`accept` with encoded `content`, `decline`, or `cancel` on turn abort/session switch), and the Q&A summary is recorded on the `ask_question` step in `ThinkingStateView` and reconstructed on session replay.

## Live Step Checklist & Progress Tracking

On multi-step turns, `AntigravityAcpClient` translates `agy`'s built-in `update_steps` / `update_focus` calls (as well as standard ACP `sessionUpdate: "plan"` entries) via `src/core/models/plan.ts` into `plan_update` and `focus_update` step events instead of cluttering the tool trace:

- `ThinkingStateView` renders a live checklist card below the collapsible thinking trace showing `pending`, `in_progress` (animated 4-dot loader), `done`, `skipped`, and `failed` step states, plus a live elapsed timer next to the active focus summary.
- Because `agy`'s transcript logs preserve `update_steps` calls, reopening a stored conversation automatically restores its final checklist state.

## Staged Mutation Pipeline

Write tools do not mutate the vault directly. Every write passes through a transactional pipeline:

```text
tool call
  → ChangeStagingManager (stages operation into a ChangeSet)
  → StagedVaultOverlay (provides read-your-own-writes within the turn)
  → ChangeSetValidator (checks vault path boundaries, protected agy files, stale baseMtime, target uniqueness)
  → ChangeSetDiffGenerator (computes line/hunk diffs)
  → MutationGate (invoked via ToolContext.reviewMutation):
      • ask  → asks for Approve / Reject in the sidebar trace and InlineDiffController,
               and the tool returns `pendingApproval` at once (see below)
      • auto → approves automatically when validation succeeds
      • plan → never staged (blocked at the MCP boundary)
  → ChangeSetApplicator (captures before-state snapshot & applies via ObsidianVaultAdapter)
  → outcome (`applied`, `rejectedByUser`, or an error) reaches the model (UI-only fields stripped)
```

In Ask mode the gate does not hold the MCP request open while the user decides: `agy`'s MCP client gives up after about a minute without response headers. The tool returns `pendingApproval: true` right away, and the approval runs on:

- **Lock**: until decided, the gate refuses further writes to that file, so two pending changes never build on each other. The lock is keyed by the file the path resolves to (`VaultService.resolveFilePath`), so "Foo" and "Projects/Foo.md" are one file.
- **Decision**: on Approve, the gate validates again (the note may have changed meanwhile) and applies; on Reject it discards. `onDecided` sends the final output to the tool row as a second `tool_end`, which enables Undo.
- **Review queue & jump-to-next**: Whenever Ask-mode writes await approval (including across turns), `PendingChangesBarView` docks above the prompt bar with clickable file pills (`+add/-del` and `New`/`Move`/`Delete` tags), **Review next**, **Approve all**, and **Reject all**, and `ThinkingStateView` keeps settled turns with pending approvals expanded and badged (`N waiting approval`). `Jump to next pending change` (and **Review next**) cycles pending items using `src/core/transactions/pending-review.ts` and `InlineDiffController.revealPendingReview(path)` to open the note and scroll to its first inline diff hunk; pending `create_note`, `move_note`, disabled inline diff, or Reading-view targets expand and highlight the sidebar diff row instead.
- **Deciding in bulk**: With two or more changes waiting in a turn, `ThinkingStateView` also shows an **Approve all** / **Reject all** bar under its rows. The commands `Approve all pending changes` and `Reject all pending changes` (and the docked bar buttons) decide every waiting change in the view (`AntidianView.resolveAllPendingApprovals`). Each change is still validated again and applied on its own.
- **Reporting**: `MutationGate.takeReviewNotes()` reports each decision to the model once. `McpToolServer` appends it to the next tool result of the turn; otherwise `Agent.run` adds it, with the files still waiting, to the next turn's context.
- **Lifetime**: an approval can outlast its turn. Leaving the session (new, load, fork, rewind) or closing the view rejects every pending approval, and `forgetDecisions()` drops unreported decisions. Stop rejects only the running turn's approvals.

Applied operations keep before-state snapshots in `ChangeHistory` (`src/core/transactions/history.ts`), so they can be reverted individually, via `Undo last agent change`, or from the **Agent changes** window (history button in the sidebar, or `Show agent change history`):

- **Persistence**: `ObsidianChangeHistoryStorage` writes the history to `change-history.json` in the plugin folder after every change, so undo works after Obsidian restarts. Entries recorded before the file finishes loading are kept. Stored entries are parsed as untrusted data (backwards-compatible with older entries lacking post-apply hashes, `diffSummary`, or `redoSnapshot`); malformed entries or snapshots are skipped.
- **Limits**: the newest 200 entries are kept. Past 5 million characters of combined undo and redo snapshot content, the oldest snapshots are pruned while keeping entries listed as too old to undo/redo.
- **Conflict-aware undo & redo**: `ChangeSetApplicator.apply()` records deterministic 64-bit `afterHash` (and `move.afterHashes` for link-rewritten notes) plus optional `+N/-M` `diffSummary`. Before reverting, `Undo last agent change`, sidebar trace undo, and **Agent changes** (`ChangeHistoryModal`) run `inspectRollback(id)` via exact-path `ObsidianVaultAdapter.readCurrentFile` and present a `ConfirmActionModal` listing any modified, deleted, recreated, or moved files before force-undoing. Undoing captures the pre-undo state into `redoSnapshot` (when within the size cap) and exposes a conflict-checked **Redo** button (`inspectRedo` / `redo`) in **Agent changes** that restores the reverted state and refreshes the undo snapshot so changes can be undone again.

**Read times (stale base)**: `read_note` and `get_note_outline` record the file's `mtime` under the path the read resolved to; `Agent` keeps these for the whole session (cleared on new, load, and fork), and an applied change records the file's new `mtime`. When a write tool's call names the file another way, `MutationGate.review` fills the change's `baseMtime` from the resolved path, so the validator's stale check still applies. An `edit_note` (whole-file rewrite) of an existing file with no read time is refused: the model must read the file first.

Moves and deletes follow the same pipeline:

- **Move** (`move_note`): validation checks both paths without reading the file, since it may be a large attachment. The diff names both paths and how many notes link to the file. The snapshot records the move plus the notes linking to it (`ChangeSetSnapshot.moves`); undo moves the file back first, then restores those notes, and stops if the file cannot be moved back. A `newPath` ending in `/` keeps the file's name, and an extensionless one keeps the source's extension (`withSourceExtension`).
- **Delete** (`delete_note`): goes through `FileManager.trashFile`, which follows the user's trash setting. Only text files can be deleted, because undo recreates the file from its text snapshot.

## Sessions, Traces & Forking

- **Isolated ACP data dir**: `agy acp` is spawned with `--app-data-dir antigravity-antidian` (`~/.gemini/antigravity-antidian/`). Vault conversations stay separate from terminal `agy` CLI `/resume` history while sharing Google authentication. When the data dir of the former plugin id (`antigravity-anti-dian`) exists and the new one does not, `resolveAppDataDir()` keeps using it in place, because `agy` stores absolute paths there.
- **Former plugin id**: `src/core/legacy-names.ts` lists the names stored before the rename from `anti-dian`: old transcripts use the old MCP tool prefix and context path, and `loadLegacySettings()` imports settings from the old plugin folder once.
- **Session discovery & replay**: The session drawer lists vault-scoped sessions via ACP `session/list` and resumes them via `session/load`. Both a chosen model and thinking level are re-applied after a load.
- **Reconnecting**: When the CLI process goes away (crash, changed binary path or certificates, stuck cancel), the next request picks the open conversation up with `session/resume`, which has no replay. If that fails the user gets an error; the client never goes on in a new session, where the agent would have forgotten the conversation. `session/load` stays for opening stored sessions, because an interrupted answer is missing from the CLI's transcript.
- **Local trace enrichment**: Because the CLI does not persist reasoning text, MCP tool outputs, durations, or per-turn usage, `TurnTraceRecorder` saves compacted per-turn traces locally and merges them on replay.
- **Saving to a note**: `Save conversation to note` (command or sidebar button) writes the open conversation to the user's default folder for new notes and opens it. `buildConversationNote` (`src/core/sessions/export.ts`, pure) puts each prompt in a `[!question]` callout, keeps replies as Markdown, and lists the notes the turns used (`ThinkingStateView.notePaths()`: the active note, reads, and applied writes; rejected changes and deletions are left out). Only files that still exist are linked. Frontmatter holds `created` and `antidian-session`.
- **Response-to-note actions**: Each assistant message footer provides **Insert into active note** (inserts raw Markdown at the active editor's cursor/selection via `editor.replaceSelection()` with native `Ctrl+Z` undo, resolving the most recent Markdown leaf even while the sidebar has focus) and **Create note** (creates a clean standalone note in `fileManager.getNewFileParent` using a heading/prompt-derived title with collision numbering and no injected frontmatter). Highlighting text inside an assistant response opens `ResponseQuotePopover` with **Quote | Side question | Insert**. Command palette commands `Insert last response into active note` and `Create note from last response` run the same helpers (`src/core/sessions/response-note.ts` and `src/obsidian/response-actions.ts`) against `AntidianView.getLastAgentResponse()`.
- **Rewinding**: `Undo to before this message` reverts that turn's and later turns' changes and continues in a new session. When earlier turns remain, the new session is seeded with them like a fork (and recorded as one), so the agent still knows what stays on screen.
- **Native forks**: `agy acp` advertises `sessionCapabilities.fork`. Forking from the last turn of an idle conversation calls `session/fork` (`AntigravityAcpClient.forkCurrentSession`), which copies the whole history without replay, continues in the child, and closes the parent; the fork is recorded with `native: true` in `sessionForks`. On replay the child's own history already starts with the parent's turns, so `resolveForkPrefixMessages` adds none and the divider goes after `parentTurnCount` turns (`nativeForkDividerIndex`). Forking from an earlier turn, after a stopped turn, or when the CLI cannot fork falls back to a fresh session seeded with the kept turns' text.
- **Forking & organization**: Forked sessions preserve prior conversation context and store parent–child metadata, custom titles, pinned order, deleted IDs, and drawer width in plugin settings. Unpinned conversations are grouped by recency (`Today`, `Yesterday`, `Previous 7 days`, `Previous 30 days`, `Older`) via `groupSessionTreeByRecency` while keeping fork trees intact, and pressing `/` inside the drawer reveals and focuses search.
- **Sticky auto-scroll & keyboard workflows**: `ScrollAnchor` (`src/obsidian/views/scroll-anchor.ts`) keeps the message feed pinned only while near the bottom; scrolling up detaches and surfaces a floating **Jump to latest** button (`prefers-reduced-motion`-aware smooth scroll). `Open sidebar` focuses the composer, `Shift+Tab` in the composer cycles permission mode (`Ask → Plan → Auto` via `mode-cycle.ts`), and command palette commands expose `New conversation`, `Search conversations`, `Cycle permission mode`, and `Toggle active note context`.

## Backend Management & Enterprise Settings

- **Auto-managed binary**: `agy-binary-manager.ts` downloads, SHA-verifies, and installs the `agy` binary on demand, with sidecar version tracking (`agy.version.json`) and background/manual update staging (`.next` swap on restart when locked).
- **Advanced settings** (**Settings → Antidian → Advanced**):
  - **Custom binary path**: Override the managed `agy` binary path.
  - **Custom root certificates**: Path to a PEM CA bundle trusted when downloading or running the backend behind a corporate TLS/VPN proxy.
  - **Show raw tool data**: Display raw tool arguments and outputs in the thinking trace for debugging.

## Development

Setup commands, how to try a build, and the pull request checklist are in [CONTRIBUTING.md](./CONTRIBUTING.md).
