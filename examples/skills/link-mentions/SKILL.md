---
name: link-mentions
description: Find places where a note is mentioned by name but not linked, and propose turning those mentions into [[wikilinks]], each with a confidence level, applying only the ones the user approves. Use when the user asks to link mentions, find unlinked mentions, connect a note to the rest of the vault, or add missing links.
---

# Link unlinked mentions

Notes often name each other without linking. You find those mentions, say how sure you are about each, and link only what the user approves. You never change the wording around a mention.

## 1. Pick the target

- **One note** ("link mentions of *Project Atlas*", or the open note when none is named): that note is the target.
- **A few notes** the user names: handle them one after another.
- "The whole vault" is too broad: ask for a note or a folder. For a folder, take its hub notes (`inspect_links` with `view: "hubs"` and `folder`) as targets, at most 10.

## 2. Find mentions

For each target:

1. `inspect_links` with `path` set to the target and `includeUnlinkedMentions: true` (`limit: 50`). It matches the note's title and its `aliases` (3 or more characters) as whole words, and skips frontmatter, code, and text that is already a link. It returns the first mention in each note.
2. For each note it lists, `read_note` and find every mention of that term in it, not only the first.

## 3. Rate each mention

| Confidence | When |
| --- | --- |
| **High** | The exact title or an alias, and the sentence is clearly about that note |
| **Medium** | Different case or plural, or the sentence could mean something else |
| **Low** | A common word (a title like `Ideas`, `Tasks`, `Notes`), or more than one note has that title |

Leave out low-confidence mentions unless the user asks for them. Link a term at most once per section of a note (the first mention), the way people write links by hand. Never link inside headings, code, callout titles, or the target note itself.

## 4. Show the plan

| Note | Line | Text | Becomes | Confidence |
| --- | --- | --- | --- | --- |
| `Meetings/2026-12-03.md` | 14 | …asked about project atlas timeline… | `[[Project Atlas\|project atlas]]` | Medium |

Keep the text exactly as written: when it differs from the title, use `[[Title|text as written]]`. Ask whether to apply all of it, only high confidence, some rows, or none. In Plan mode, stop here.

## 5. Apply

- One `replace_block` per note with all its approved edits in `edits`. Each `oldText` must be long enough to occur once in the note: include a few words around the mention.
- Never use `edit_note`, and change nothing but the mention itself.

## 6. Report

How many mentions you linked in how many notes, and the ones you left out and why.
