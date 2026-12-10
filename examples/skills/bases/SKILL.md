---
name: bases
description: Create or edit Obsidian Bases, the built-in database views of notes (.base files and ```base code blocks) with filters, formulas, and table, cards, list, or kanban views. Use when the user asks for a base, a dashboard, a table or board of notes, or changes to an existing .base file.
---

# Obsidian Bases

A base is YAML that Obsidian (1.9 or later) turns into a live view of notes. It lives either in a `.base` file or in a ```` ```base ```` code block inside a note. You write the YAML; Obsidian runs it when the user opens it. **You cannot see the results**, so if the user asks a question ("which projects are overdue?"), answer it with `list_notes` and `search_notes`, and offer a base only as a view they can keep.

The full function list is in `reference.md` next to this file. Read it when you need a function not shown here.

## Workflow

1. **Learn the properties.** Run `get_vault_overview` (property names and types) or `list_notes` with a `where` / `hasProperties` filter on the notes the base should show. Use the property names as they really are in the vault; never invent them.
2. **Look for existing bases** with `search_notes` (it matches file names, try `.base`) and `read_note` one. Reuse its style, and copy any view keys it has that this skill does not document (see Unknown keys).
3. **Choose the place:**
   - A dashboard the user opens on its own → a `.base` file via `create_note` (path ending in `.base`).
   - A view inside one note (a project page listing its tasks or meetings) → a ```` ```base ```` block via `append_note` or `replace_block`.
4. **Edit** an existing base with `replace_block`; use `edit_note` only to restructure it.
5. Tell the user which notes the base should show and why, so they can check it when they open it.

## File shape

```yaml
filters:                      # which notes; ANDed with each view's filters
  and:
    - file.hasTag("project")
    - 'status != "archived"'
formulas:                     # computed columns, referenced as formula.<name>
  due_in: 'if(due, due.relative())'
  overdue: 'due && due < today()'
properties:                   # display names only; never used in filters
  formula.due_in:
    displayName: Due
views:
  - type: table
    name: Active
    filters:
      not:
        - 'status == "done"'
    order:                    # columns, in this order
      - file.name
      - status
      - due
      - formula.due_in
      - formula.overdue
    limit: 50
    summaries:
      due: Earliest
      formula.overdue: Checked
  - type: kanban
    name: Board
    groupBy:
      property: note.status
      direction: ASC
    groupOrder:
      - Planned
      - In progress
      - Done
```

Top-level keys: `filters`, `formulas`, `properties`, `summaries`, `views`. **With no filters, a base shows every file in the vault**, so always filter.

## Filters

- A filter is one expression string, or an object with exactly one of `and`, `or`, `not` holding a list of expressions or nested objects. `not` hides a note when any listed condition is true.
- Useful starts: `file.hasTag("tag")` (includes nested tags), `file.inFolder("Projects")` (includes subfolders), `file.hasLink("Note")`, `file.hasProperty("due")`, `file.ext == "md"`.
- **Quote YAML strings that contain `"`, `:`, `#`, or start with `!`.** Wrap the expression in single quotes and use double quotes for text inside it: `'status == "done"'`.

## Expressions

- **Properties:** bare `status` or `note.status` (frontmatter), `note["my prop"]` for names with spaces; `file.name`, `file.basename`, `file.path`, `file.folder`, `file.ext`, `file.size`, `file.ctime`, `file.mtime`, `file.tags`, `file.links`, `file.backlinks` (slow in big vaults), `file.properties`; `formula.<name>`.
- **`this`:** in a `.base` file opened on its own, the base file; in a ```` ```base ```` block or an embed, the note (or canvas) that contains it; in the sidebar, the active note. `file.hasLink(this.file)` lists the notes linking to the current note.
- **Operators:** `+ - * / %`, `== != > < >= <=`, `! && ||`, parentheses.
- **Literals:** text in quotes, numbers, `true` / `false`, lists `[1, 2]`, regex `/abc/`.
- **Dates:** `today()` (midnight), `now()`, `date("2026-01-31")`. Add or subtract a duration string: `today() + "7d"`, `file.mtime > now() - "1 week"`. Units: `y` `M` (month) `w` `d` `h` `m` (minute) `s`, or words (`days`, `months`). Date minus date is a duration.
- **Conditionals:** `if(cond, then, else)`; the `else` part is optional (null).
- **Methods** chain with `.`: `title.lower().contains("draft")`, `tags.containsAny("a", "b")`, `price.toFixed(2)`, `due.format("YYYY-MM-DD")`, `due.relative()`. `list.filter(value > 2)` and `list.map(value + 1)` use the implicit `value` and `index`.
- Formulas may use other formulas, never in a cycle.

## Views

Each item in `views:` is one view of the same notes. Documented keys: `type`, `name`, `filters`, `order` (column list), `limit`, `groupBy` (`property` + `direction` `ASC`/`DESC`; one per view), `groupOrder` (group values to show, in order; `null` for notes without a value), `summaries` (property → summary name).

| `type` | Obsidian | Use for |
| --- | --- | --- |
| `table` | 1.9 | Rows of notes with property columns |
| `cards` | 1.9 | Gallery with cover images (books, people, places) |
| `list` | 1.10 | Simple bulleted or numbered list |
| `map` | 1.10 | Pins on a map (needs the Maps plugin) |
| `kanban` | 1.14 | Columns from `groupBy` + `groupOrder` |

**Summaries** (view level): Number `Average` `Min` `Max` `Sum` `Range` `Median` `Stddev`; Date `Earliest` `Latest` `Range`; Boolean `Checked` `Unchecked`; any `Empty` `Filled` `Unique`. A custom one goes in the top-level `summaries:` map as a formula over `values`, e.g. `total_hours: 'values.reduce(acc + value, 0)'`, then is named in the view.

## Unknown keys

Sorting, card image, card size, image fit, row height, column widths, and list markers are set from the view's menu in Obsidian, and their YAML keys are not documented. Do not guess them. If an existing `.base` in the vault has such keys, keep and copy them exactly; otherwise leave them out and tell the user where to set them (the view's toolbar).

## Embedding

- `![[Projects.base]]` shows the first view; `![[Projects.base#Board]]` shows the view named `Board`.
- A ```` ```base ```` block takes the same YAML as a `.base` file. Combine it with `this` for per-note views, e.g. a person note that lists `file.hasLink(this.file)`.

## Avoid

- A base with no `filters` (it lists the whole vault).
- Unquoted expressions containing `"` or `:`, which break the YAML.
- `upper()` on text (it does not exist; `title()` and `lower()` do).
- Writing `2 * duration("5h")`; put the duration first: `duration("5h") * 2`.
- Changing a base's filters when asked only to add a view or column.
