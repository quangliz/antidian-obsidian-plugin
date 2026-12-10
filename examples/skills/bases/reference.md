# Bases function reference

From the official Obsidian help ([Bases syntax](https://obsidian.md/help/bases/syntax), [Functions](https://obsidian.md/help/bases/functions)). Bases expressions follow JavaScript behavior. `format()` uses Moment.js tokens.

## Global functions

| Function | Returns | Notes |
| --- | --- | --- |
| `date(text)` | date | `"YYYY-MM-DD"` or `"YYYY-MM-DD HH:mm:ss"` |
| `duration(text)` | duration | Only needed for arithmetic on durations: `duration("5h") * 2` |
| `today()` | date | Midnight today |
| `now()` | date | Current date and time |
| `if(cond, then, else?)` | any | `else` defaults to null |
| `link(path, display?)` | link or URL | `link("Projects/Alpha", "Alpha")` |
| `file(path)` | file | `file(link("[[Note]]"))` |
| `image(path)` | image | Path, link, or URL |
| `icon(name)` | icon | Lucide icon name, e.g. `icon("check")` |
| `html(text)` | html | |
| `escapeHTML(text)` | string | |
| `list(value)` | list | Wraps a single value; a list stays as is |
| `number(value)` | number | Dates → ms since epoch, booleans → 1/0 |
| `max(a, b, …)`, `min(a, b, …)` | number | |
| `random()` | number | 0–1, changes when the view loads |

## Any value

`isTruthy()`, `isType("string")`, `toString()`

## Date

Fields: `year`, `month` (1–12), `day`, `hour`, `minute`, `second`, `millisecond`.
Methods: `date()` (drop the time), `format("YYYY-MM-DD")`, `time()` (`"23:59:59"`), `relative()` (`"3 days ago"`), `isEmpty()` (always false).
Arithmetic: `date + "1M"`, `date - "2h"`, chains like `date("2024-12-01") + "1M" + "4h"`; `date - date` is a duration.
Duration units: `y`/`year(s)`, `M`/`month(s)`, `w`/`week(s)`, `d`/`day(s)`, `h`/`hour(s)`, `m`/`minute(s)`, `s`/`second(s)`. `M` is month, `m` is minute.

## String

Field: `length`.
`contains(s)`, `containsAll(…s)`, `containsAny(…s)`, `startsWith(s)`, `endsWith(s)`, `isEmpty()`, `lower()`, `title()`, `trim()`, `reverse()`, `repeat(n)`, `slice(start, end?)` (end exclusive), `split(sep | /regex/, n?)`, `replace(pattern | /regex/g, replacement)` (`$1` for groups). There is no `upper()`.

## Number

`abs()`, `ceil()`, `floor()`, `round(digits?)`, `toFixed(precision)` (returns text), `isEmpty()`

## List

Field: `length`. Index with `list[0]`.
`contains(v)`, `containsAll(…v)`, `containsAny(…v)`, `isEmpty()`, `join(sep)`, `flat()`, `reverse()`, `slice(start, end?)`, `sort()`, `unique()`,
`filter(expr)` and `map(expr)` with implicit `value` and `index`: `[1,2,3,4].filter(value > 2)`,
`reduce(expr, initial)` with `value`, `index`, `acc`: `[1,2,3].reduce(acc + value, 0)`.

## Link

`asFile()`, `linksTo(file)`. Make one with `link()` or `file.asLink()`.

## File

Fields: `name`, `basename`, `path`, `folder`, `ext`, `size` (bytes), `properties`, `tags` (includes inline tags), `links`, `embeds`, `backlinks` (slow; does not refresh live), `ctime`, `mtime`.
Methods: `asLink(display?)`, `hasLink(file | "path")`, `hasProperty("name")`, `hasTag(…tags)` (matches nested tags), `inFolder("folder")` (includes subfolders).

## Object

`isEmpty()`, `keys()`, `values()`. Access members with `obj.key` or `obj["key"]`.

## Regular expression

Literal `/abc/i`. `matches(text)`: `/^\d{4}/.matches(file.name)`.

## Summaries

Built-in names for a view's `summaries` map:

- Number: `Average`, `Min`, `Max`, `Sum`, `Range`, `Median`, `Stddev`
- Date: `Earliest`, `Latest`, `Range`
- Boolean: `Checked`, `Unchecked`
- Any: `Empty`, `Filled`, `Unique`

Custom: top-level `summaries: { name: 'expression over values' }`, where `values` is the list of the column's values and the result is one value.

## Recipes

```yaml
# Notes edited in the last 7 days, newest columns first
filters: 'file.mtime > now() - "7d"'
views:
  - type: table
    name: Recent
    order: [file.name, file.folder, file.mtime]
```

```yaml
# Backlinks of the current note, as a block inside that note
filters:
  and:
    - file.hasLink(this.file)
    - 'file.ext == "md"'
views:
  - type: list
    name: Mentions
```

```yaml
# Reading list grouped by status, with a rating badge
filters:
  and:
    - file.hasTag("book")
formulas:
  stars: 'if(rating, "★".repeat(rating), "")'
views:
  - type: table
    name: Books
    groupBy: {property: note.status, direction: ASC}
    order: [file.name, author, formula.stars]
  - type: cards
    name: Gallery
```

```yaml
# Overdue notes (a due property in the past, not done)
filters:
  and:
    - file.hasProperty("due")
    - 'due < today()'
    - 'status != "done"'
views:
  - type: table
    name: Overdue
    order: [file.name, due, status]
    summaries: {due: Earliest}
```
