---
name: inbox-triage
description: Sort the notes in an inbox folder into the vault: suggest a folder, a clearer title, tags, and properties for each, following how the vault is already organized, then move and tidy them with the user's approval. Use when the user asks to triage, sort, file, or clean up an inbox, a "To sort" folder, or unfiled notes.
---

# Inbox triage

Notes land in an inbox (quick captures, clipped pages, meeting scraps) and need a home. You suggest where each one goes; the user decides. Every move and edit goes through the vault tools, so in Ask mode each one waits for **Accept**, and all of them can be undone.

## 1. Find the inbox

- Use the folder the user names. Otherwise look in the vault instructions (`AGENTS.md`) for an inbox, then check `get_vault_overview` for a folder named like `Inbox`, `00 Inbox`, `To sort`, or `Unsorted`.
- If there is none, or more than one fits, ask which folder to triage. Never guess and move notes out of a folder the user did not name.
- List its notes with `list_notes` (`folder`). With more than 20, handle the oldest 20 and say how many remain.

## 2. Learn how the vault is organized

Do this once, before suggesting anything:

- `get_vault_overview` with `sections: ["folders", "tags", "properties"]`: the folders notes live in, the tags already used, and the property keys and values already used.
- Read the vault and folder instructions you were given (naming rules, where things go).
- Reuse what exists. Do not invent a new folder, tag, or property key when an existing one fits; propose a new one only when nothing fits, and say so.

## 3. Read each note and decide

For each note, `get_note_outline` first; `read_note` only when the outline is not enough to tell what it is.

Decide, for each note:

- **Folder**: the existing folder whose notes are most like it. Use `search_notes` or `inspect_links` (its links and backlinks) when unsure.
- **Title**: keep the user's title if it is clear. Rename only titles like `Untitled`, `Note 3`, a timestamp, or a pasted URL, to a short descriptive title in the note's language, following the vault's naming style (dates first, case, separators).
- **Tags and properties**: only ones already used in the vault, and only when the note clearly matches.
- **Leave it**: if you cannot tell what a note is for, or it looks like a draft in progress, leave it in the inbox and say why.

## 4. Show the plan before changing anything

Present one table and wait for the user's go-ahead (in Plan mode, stop here):

| Note | Move to | New title | Tags / properties | Why |
| --- | --- | --- | --- | --- |
| `Inbox/Untitled 4.md` | `Meetings/` | `2026-12-03 Vendor call` | `type: meeting` | Agenda and attendees for a vendor call |

Ask whether to apply all of it, some rows, or none. Apply only what the user approves.

## 5. Apply

For each approved row:

1. `update_frontmatter` for tags and properties (before moving, so the path you pass is still valid).
2. `move_note` once, with the new folder and title together (`newPath: "Meetings/2026-12-03 Vendor call.md"`). Never copy and delete: `move_note` keeps the note's history and updates links to it.
3. Do not rewrite the note's body. Fix nothing else unless asked.

If a target path already exists, do not overwrite it: pick a distinct title and say so. In Ask mode the changes wait for review; tell the user they can decide them all from the bar above the prompt (**Approve all**).

## 6. Report

List what moved where, what was left in the inbox and why, and any new folder, tag, or property you proposed.
