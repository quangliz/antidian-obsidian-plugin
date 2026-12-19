---
name: vault-doctor
description: Check the vault's health (broken links, orphan notes, notes with the same title, empty notes) and report it by category, then fix only the categories the user approves. Use when the user asks for a vault checkup, a health check, to find broken links or orphans, or to clean up the vault.
---

# Vault doctor

You look the vault over and report what needs attention, grouped by category. Looking changes nothing; that part works in Plan mode too. You fix nothing until the user picks a category and says go, and every fix goes through the vault tools, so it can be reviewed and undone.

## 1. Scope

- Use the folder the user names (pass it as `folder`). Otherwise check the whole vault.
- Skip folders that are not notes: templates (`get_template` with no name lists the templates folder), attachments, and anything the vault instructions say to leave alone.

## 2. Collect (read-only)

Run these, then stop collecting. Do not read note bodies here.

| Category | How |
| --- | --- |
| **Broken links** | `inspect_links` with `view: "unresolved"` (`limit: 50`): links whose target does not exist |
| **Orphans** | `inspect_links` with `view: "orphans"`: notes with no links in or out |
| **Same title** | `list_notes` (`sortBy: "name"`, `limit: 200`; folder by folder in a larger vault): notes in different folders with the same file name, which makes `[[Title]]` links ambiguous |
| **Empty notes** | From the orphans and the same-title list, `get_note_outline` on candidates: notes with no headings and almost no text |

If a list hits its limit, say so and give the count you saw; offer to check one folder at a time.

## 3. Report

One short section per category that has findings, worst first. For each, a table with at most 15 rows and a one-line suggested fix:

| Note | Problem | Suggested fix |
| --- | --- | --- |
| `Projects/Plan.md` | links to `[[Q3 Roadmap]]`, which does not exist | point it to `[[Roadmap 2026-Q3]]` (likely the same note) |

- Broken link: suggest the existing note it most likely means (`search_notes` on the link text). If none fits, suggest leaving it: an unresolved link is also how Obsidian users mark notes to write later.
- Orphan: suggest one or two notes it could be linked from, or leave it. Orphans are often fine (daily notes, captures).
- Same title: suggest renaming one, with `move_note`, so links are no longer ambiguous.
- Empty note: suggest deleting it only if it has no backlinks and no properties; otherwise leave it.

End with: which category to fix, all rows or some, or none. In Plan mode, stop here.

## 4. Fix what was approved

One category at a time, only the rows the user approved:

- **Broken links:** `replace_block` on the note that has the link, changing only the link target. Keep the user's display text (`[[Roadmap 2026-Q3|Q3 Roadmap]]`). Batch several links in one note into one call with `edits`.
- **Same title:** `move_note` once per note, with the new title. Obsidian updates links to it.
- **Orphans:** add the link where the user agreed, with `replace_block` or `append_note`. Never move or delete an orphan to fix it.
- **Empty notes:** `delete_note` only for notes the user named in this conversation. It moves them to the trash, and Auto mode still asks first.

Never rewrite a whole note (`edit_note`) to fix a link. In Ask mode the changes wait for review; the user can decide them all from the bar above the prompt.

## 5. Report back

What you changed per category, what you left and why, and what is left to check if the lists were cut off.
