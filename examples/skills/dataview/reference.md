# Dataview reference

From the [Dataview docs](https://blacksmithgu.github.io/obsidian-dataview/). Most functions are vectorized: given a list, they return a list (`lower(["A", "B"])`).

## Implicit page fields

| Field | Type | Notes |
| --- | --- | --- |
| `file.name` | text | Without extension |
| `file.folder`, `file.path`, `file.ext` | text | |
| `file.link` | link | |
| `file.size` | number | Bytes |
| `file.ctime`, `file.mtime` | date-time | Created, modified |
| `file.cday`, `file.mday` | date | Same, without time |
| `file.day` | date | Only when the name holds `YYYY-MM-DD` / `YYYYMMDD`, or the page has a `date` field |
| `file.tags` | list | All tags, nested ones broken out (`#a/b` → `#a`, `#a/b`) |
| `file.etags` | list | Tags exactly as written |
| `file.inlinks`, `file.outlinks` | list | Links into / out of the page |
| `file.aliases` | list | |
| `file.tasks`, `file.lists` | list | Tasks; all list items including tasks |
| `file.frontmatter` | list | Raw `key | value` text |
| `file.starred` | boolean | Bookmarked |

## Task fields

`status`, `checked`, `completed`, `fullyCompleted`, `text`, `visual`, `line`, `lineCount`, `path`, `section`, `tags`, `outlinks`, `link`, `children`, `task` (false for plain list items), `annotated`, `parent`, `blockId`, and when set: `due`, `scheduled`, `start`, `created`, `completion`.

## Literals

- Dates: `date(2026-01-31)`, `date(2026-01-31T09:30)`, `date(today)`, `date(now)`, `date(tomorrow)`, `date(yesterday)`, `date(sow)`, `date(eow)`, `date(som)`, `date(eom)`, `date(soy)`, `date(eoy)`.
- Date parts: `.year`, `.month`, `.weekyear`, `.week`, `.weekday`, `.day`, `.hour`, `.minute`, `.second`, `.millisecond`.
- Durations: `dur(30 s)`, `dur(10 min)`, `dur(2 hours)`, `dur(1 d)`, `dur(1 week)`, `dur(3 months)`, `dur(1 yr)`, combined `dur(1h 30m)`.
- Others: `"text"`, `12`, `[1, 2, 3]`, `{ a: 1 }`, `[[Note]]`, `[[]]` (this note).

## Functions

**Constructors:** `object(k, v, …)`, `list(…)`, `date(any)`, `date(text, "yyyy-MM-dd")` (Luxon tokens), `dur(any)`, `number(text)`, `string(any)`, `link(path, display?)`, `embed(link)`, `elink(url, display?)`, `typeof(x)` (`"number"`, `"string"`, `"array"`, `"object"`, `"date"`, `"duration"`, …).

**Numbers:** `round(n, digits?)`, `trunc`, `floor`, `ceil`, `min(…)`, `max(…)`, `sum(list)`, `product(list)`, `average(list)`, `minby(list, fn)`, `maxby(list, fn)`, `reduce(list, "+")`.

**Lists and objects:** `length`, `contains(x, v)` (case-sensitive), `icontains`, `econtains` (exact), `containsword` (whole words, ignores case), `extract(obj, k…)`, `sort`, `reverse`, `nonnull`, `firstvalue`, `all(list, fn?)`, `any(list, fn?)`, `none(list, fn?)`, `join(list, sep?)`, `filter(list, fn)`, `map(list, fn)`, `unique`, `flat(list, depth?)`, `slice(list, start?, end?)`.

**Text:** `lower`, `upper`, `replace(s, find, repl)` (plain text, all matches), `regextest(pattern, s)` (partial match), `regexmatch(pattern, s)` (whole string), `regexreplace(s, pattern, repl)`, `split(s, regex, limit?)`, `startswith`, `endswith`, `padleft(s, n, pad?)`, `padright`, `substring(s, start, end?)`, `truncate(s, n, suffix?)`.

**Utility:** `default(x, fallback)`, `ldefault` (non-vectorized), `choice(cond, a, b)`, `striptime(date)`, `dateformat(date, "yyyy-MM-dd")` (returns text), `durationformat(dur, "d 'days'")`, `localtime(date)`, `currencyformat(n, "EUR")`, `hash(seed, text?, variant?)`, `display(x)`, `meta(link)` → `.display`, `.embed`, `.path`, `.subpath`, `.type` (`"file"`, `"header"`, `"block"`).

## DataviewJS

- Source and pages: `dv.current()`, `dv.page(path)`, `dv.pages(source)`, `dv.pagePaths(source)`.
- Render: `dv.header(level, text)`, `dv.paragraph(text)`, `dv.span(text)`, `dv.el(tag, text, opts)`, `dv.list(items)`, `dv.taskList(tasks, groupByFile?)`, `dv.table(headers, rows)`.
- Markdown output: `dv.markdownTable(headers, rows)`, `dv.markdownList(items)`, `dv.markdownTaskList(tasks)`.
- Run queries: `dv.execute(dql)`, `await dv.query(dql)`, `dv.evaluate(expr)`.
- Helpers: `dv.array(x)`, `dv.fileLink(path, embed?, display?)`, `dv.date(text)`, `dv.duration(text)`, `dv.compare(a, b)`.
- Data arrays (from `dv.pages()`): `.where(fn)`, `.sort(fn, "asc" | "desc")`, `.map(fn)`, `.groupBy(fn)` (groups have `.key` and `.rows`), and swizzling such as `pages.file.tasks`.

## Recipes

````markdown
```dataview
LIST
FROM ""
WHERE file.mtime >= date(today) - dur(7 days)
SORT file.mtime DESC
```
````

````markdown
```dataview
TABLE WITHOUT ID file.link AS "Book", author, rating
FROM #book
WHERE status = "reading"
SORT rating DESC
```
````

````markdown
```dataview
TABLE length(rows) AS "Notes"
FROM "Journal"
GROUP BY dateformat(file.day, "yyyy-MM") AS "Month"
SORT key DESC
```
````

````markdown
```dataview
LIST
FROM [[]]
WHERE file.name != this.file.name
```
````
(Notes that link to the current note.)

````markdown
```dataview
TASK
WHERE !completed AND contains(tags, "#waiting")
GROUP BY file.link
```
````
