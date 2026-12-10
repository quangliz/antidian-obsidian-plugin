---
name: dataview
description: Write Dataview queries (```dataview DQL blocks, inline `= ` queries, and ```dataviewjs) and Dataview inline fields in Obsidian notes. Use when the vault uses the Dataview plugin and the user asks for a query, a dynamic list or table of notes or tasks, or help fixing a Dataview query.
---

# Dataview

Dataview is a community plugin that renders queries written in notes. You write the query; Dataview runs it when the user views the note. **You cannot see the result**, so answer the user's own questions with `list_notes` and `search_notes`, and write a query when they want a view that stays current.

Functions, implicit fields, and DataviewJS methods are in `reference.md` next to this file.

## Before writing

1. **Check the vault uses Dataview:** look for existing ```` ```dataview ```` blocks with `search_notes` (`dataview`). If there are none and the user did not mention Dataview, ask, or suggest the `bases` skill (built into Obsidian) instead.
2. **Learn the fields:** `get_vault_overview` for frontmatter properties and types; `read_note` a few target notes for inline fields (`key:: value`). Use real names; never invent fields.
3. **Copy local style:** if the vault already has queries, match their sources, field names, and formatting.
4. **Insert** with `append_note` or `replace_block` where the user wants the query. Fix a broken query with `replace_block` on that block only.

## DQL shape

````markdown
```dataview
TABLE status, due, file.mtime AS "Edited"
FROM "Projects" AND #active
WHERE status != "done" AND due
SORT due ASC
LIMIT 20
```
````

- **One query type**, first: `LIST`, `TABLE`, `TASK`, or `CALENDAR`.
  - `LIST` or `LIST expr`; `TABLE col1, expr AS "Header", …`; `TASK` (returns tasks, not pages); `CALENDAR datefield`.
  - `WITHOUT ID` (`LIST WITHOUT ID …`, `TABLE WITHOUT ID …`) removes the file/group column.
- **`FROM` at most once, right after the type.** Sources: `#tag` (with subtags), `"Folder"` (with subfolders), `"Folder/Note"`, `[[Note]]` (pages linking *to* Note), `outgoing([[Note]])` (pages Note links to). Combine with `AND` / `OR` and parentheses; exclude with `-`: `FROM #book AND -"Archive"`.
- **Then any of** `WHERE`, `SORT field [ASC|DESC], …`, `GROUP BY expr [AS name]`, `FLATTEN expr [AS name]`, `LIMIT n`, **run in the order written**: `LIMIT 5` before `SORT` sorts only those five.
- **`GROUP BY`** makes one row per group with `key` and `rows`; reach into the rows with `rows.file.link`, `length(rows)`, `sum(rows.hours)`.
- **`FLATTEN`** turns one row per list item: `FLATTEN file.tasks AS t`.

## Expressions

- Equality is a single `=` (also `!=`); `<`, `>`, `<=`, `>=`, `AND`, `OR`, `!`; `+ - * / %`; text with `+`.
- **Fields:** frontmatter keys and inline fields by name, `file.*` implicit fields (`file.name`, `file.link`, `file.folder`, `file.mtime`, `file.ctime`, `file.day`, `file.tags`, `file.inlinks`, `file.outlinks`, `file.tasks`, …). `this` is the note containing the query; `[[Other]].field` reads another note.
- **Names with spaces or capitals** are normalized: `Due Date::` becomes `due-date`. Or use `row["Due Date"]`. A field named like a keyword: `row["where"]`.
- **Dates:** `date(today)`, `date(now)`, `date(tomorrow)`, `date(yesterday)`, `date(sow)` / `date(eow)` (week), `som`/`eom`, `soy`/`eoy`, `date(2026-01-31)`. Durations: `dur(3 days)`, `dur(1 week)`, `dur(2h 30m)`. `date + dur` is a date; `date - date` is a duration.
- **Lambdas:** `filter(file.tasks, (t) => !t.completed)`, `any(file.tasks, (t) => t.due < date(today))`.
- Text literals use double quotes. Lists `[1, 2]`, links `[[Note]]`, the current note `[[]]`.

## Tasks

````markdown
```dataview
TASK
FROM "Projects"
WHERE !completed AND due AND due <= date(today) + dur(7 days)
SORT due ASC
GROUP BY file.link
```
````

- Task fields: `text`, `status` (character in the brackets), `checked`, `completed`, `fullyCompleted`, `due`, `scheduled`, `start`, `created`, `completion`, `tags`, `section`, `path`, `line`, `children`, `parent`. Tasks also see their page's fields.
- Dates on a task: an inline field `[due:: 2026-01-31]`, or the emoji shorthands 🗓 due, ⏳ scheduled, 🛫 start, ➕ created, ✅ completion, each followed by `YYYY-MM-DD`.
- A child task shows under its parent when the parent matches.
- In a `LIST` or `TABLE`, test tasks through the page: `WHERE any(file.tasks, (t) => !t.completed)`.
- Checking a box in a `TASK` result edits the original note; say so when it matters.

## Inline fields (writing metadata)

- Own line: `Status:: in progress`. Inside a sentence or a list item: `[due:: 2026-01-31]`; with the key hidden in Reading view: `(rating:: 4)`.
- Values are typed: numbers, `true`/`false`, ISO dates `2026-01-31`, durations `3 hours`, links `[[Note]]`. An inline list needs quoted text: `tags:: "a", "b"`.
- In frontmatter, quote links: `parent: "[[Project X]]"`. Unquoted, the YAML breaks.
- Prefer frontmatter (`update_frontmatter`) for page-level fields the user also wants in Obsidian's Properties view; use inline fields for per-item data (tasks, list items, log lines).

## Inline queries

`` `= this.status` `` prints one value; `` `= date(today) - this.started` `` computes one. No query type or `FROM` inline. `` `$= dv.current().file.mtime` `` is inline DataviewJS.

## DataviewJS

Use ```` ```dataviewjs ```` only when DQL cannot do it (custom formatting, loops, cross-note math). The user may have JavaScript queries turned off in Dataview's settings, so prefer DQL and say when a query needs JS.

```js
const pages = dv.pages('"Projects" and #active').where(p => p.status !== "done");
dv.table(["Project", "Due"], pages.sort(p => p.due, "asc").map(p => [p.file.link, p.due]));
```

`dv.pages()` takes a `FROM` source string; folders need inner quotes (`'"Projects"'`).

## Pitfalls

- **Missing fields are null, and null compares as small:** `WHERE due <= date(today)` also matches notes *without* `due`. Guard with `WHERE due AND due <= date(today)` or `typeof(due) = "date"`.
- `contains()` is case-sensitive; use `icontains()` or `lower()`.
- `dateformat()` returns text; do not compare it with a date.
- Putting field tests in `FROM`, or a second `FROM` later in the query.
- A `TABLE` column header with spaces needs double quotes: `AS "Last edited"`.
- `file.day` exists only when the file name holds a date (`2026-01-31`) or the note has a `date` field.
