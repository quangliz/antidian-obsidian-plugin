---
name: achart
description: Write or change `achart` code blocks, the charts Antidian draws in notes and answers. Use when the user wants a chart, graph, plot, or tracker in a note, a chart that updates from note properties, Dataview fields, or a table, or a change or fix to an existing achart block.
---

# Charts in Obsidian (`achart`)

An `achart` code block holds one JSON object that Antidian draws with Chart.js, in notes and in answers. It must be strict JSON: double quotes, no comments, no trailing commas, no functions.

There are two kinds:

- **Fixed chart** (`"data"`): the numbers are in the block, in Chart.js's own format. Use it for answers in chat, one-off numbers, and results you worked out yourself.
- **Live chart** (`"source"`): the block says where the numbers are, and the chart is redrawn when those notes change. Use it when a chart in a note should stay up to date. This format is Antidian's own, not Chart.js's.

A block has `data` or `source`, never both.

## Workflow

1. **Look at the data first.** For a live chart, read one or two of the notes, or the table, and copy the exact property or column names. Never guess a name: a wrong one gives an error, or a chart with values missing.
2. Pick the kind and the chart type: change over time → `line`, comparing amounts → `bar`, parts of a whole with few parts → `pie` or `doughnut`, two numbers against each other → `scatter`.
3. Write the block. To change an existing chart, read the note, change only the keys that need it with `replace_block`, and keep the others.
4. Check it against **Rules that cause errors** below. You can't see the drawn chart, and a write result doesn't report chart errors. If the block is wrong, the note shows "Can't draw this chart" with the reason; ask the user for that text if they say it failed.

Leave colors out: they follow the user's theme.

## Keys for both kinds

| Key | Value |
| --- | --- |
| `type` | Required: `bar`, `line`, `pie`, `doughnut`, `radar`, `polarArea`, `scatter`, `bubble` |
| `title` | Heading above the chart |
| `height` | Pixels, 120 to 800 |
| `goal` | A line at a value: `8`, `{"value": 8, "label": "Target"}`, or a list of up to 10. Only `bar`, `line`, `scatter`, `bubble` |
| `options` | Chart.js options, such as `{"indexAxis": "y"}` for horizontal bars or `{"scales": {"y": {"beginAtZero": true}}}` |

## Fixed chart

```json
{"type": "bar", "title": "Spending", "data": {"labels": ["Food", "Rent"], "datasets": [{"label": "June", "data": [320, 900]}]}}
```

`data` is Chart.js data. Scatter points are `{"x": 1, "y": 2}`; bubble points also have `"r"`. Datasets may use Chart.js settings such as `"type"`, `"tension"`, `"fill"`, or `"stack"`.

## Live chart

```json
{"type": "line", "title": "Sleep", "source": {"folder": "Daily"}, "x": "file.name", "y": ["sleep", "mood"], "last": "30 days"}
```

### `source`: where the numbers are

**Note properties**: each matching note is one point. Any of these, combined:

| Key | Value |
| --- | --- |
| `folder` | `"Daily"`, subfolders included; leave out for the whole vault |
| `tag` | `"book"`, without `#`; nested tags match too |
| `where` | Properties with a given value: `{"status": "done"}` |
| `hasProperties` | Properties that must be filled in: `["rating"]` |
| `modifiedAfter`, `modifiedBefore` | `"2026-01-31"` |
| `inlineFields` | `true` also reads Dataview fields in the text (`key:: value`, `[key:: value]`). A line with both the `x` and a `y` field, such as `- [item:: Lunch] [cost:: 12]`, is a point of its own |

**A Markdown table**: `{"table": "Budget#^expenses"}` (block ID), `{"table": "Budget#Expenses"}` (first table under that heading), or `{"table": "Budget"}` (first table in the note). Leave the note out for a table in the same note: `{"table": "#^expenses"}`. `table` can't be combined with other keys. If the table has no block ID and its note has several tables, use the heading.

### `x` and `y`: which columns

- `x`: one property or table column, for the labels. Dates are put in order.
- `y`: one column with numbers, or a list. `$1,200`, `72 kg`, and `85%` are read as numbers.
- With note properties, these work too: `file.name`, `file.path`, `file.folder`, `file.ctime`, `file.mtime`. Daily notes named by date use `"x": "file.name"`.

### Grouping and time

| Key | Value |
| --- | --- |
| `aggregate` | `sum`, `avg`, `min`, `max`, or `count`: combines points with the same label. `count` works without `y` |
| `by` | `day`, `week`, `month`, `quarter`, or `year`: groups dates. Needs an `aggregate`. Weeks start on Monday, and empty periods stay on the axis |
| `last` | A span ending today: `"30 days"`, `"12 weeks"`, `"6 months"`, `"1 year"` |

### Settings for one series

A `y` entry can be an object instead of a name:

| Key | Value |
| --- | --- |
| `column` | The column; needed unless its `aggregate` is `count` |
| `label` | Name in the legend |
| `aggregate` | Overrides the chart's `aggregate` for this series |
| `type` | `bar` or `line`, to mix them |
| `average` | Adds a line with the average of the last N points: `7`. It counts points, not days; add `"by": "day"` for calendar days. With `by`, it counts periods, so `7` with `"by": "week"` is 7 weeks: when you change `by`, change or remove `average` too |
| `running` | `true` draws the total so far |
| `axis` | `"right"` for a second scale, when the units differ |

## Examples

Steps with a 7-point average, sleep on its own scale, and a goal line:

```json
{"type": "bar", "source": {"folder": "Daily"}, "x": "file.name", "y": [{"column": "steps", "average": 7}, {"column": "sleep", "type": "line", "axis": "right"}], "last": "30 days", "goal": {"value": 10000, "label": "Goal"}}
```

Spending per month, from a table:

```json
{"type": "bar", "source": {"table": "Budget#^expenses"}, "x": "Date", "y": "Amount", "aggregate": "sum", "by": "month", "last": "6 months"}
```

Spending per category, from Dataview fields:

```json
{"type": "doughnut", "source": {"folder": "Daily", "inlineFields": true}, "x": "category", "y": "cost", "aggregate": "sum"}
```

Books finished per month:

```json
{"type": "bar", "source": {"tag": "book", "where": {"status": "done"}}, "x": "finished", "aggregate": "count", "by": "month"}
```

Savings so far:

```json
{"type": "line", "source": {"table": "#^savings"}, "x": "Date", "y": {"column": "Saved", "running": true}}
```

## Rules that cause errors

- `by` without an `aggregate`. Once anything is grouped, every `y` entry needs an `aggregate`, its own or the chart's.
- `type`, `average`, `running`, or `axis` in a `y` entry of a chart that is not `bar` or `line`.
- Chart.js dataset settings (`borderColor`, `tension`, `fill`, `stack`) in a `y` entry. They work only in a fixed chart's `datasets`.
- `source` in a `bubble` chart, or `aggregate`, `by`, or `last` in a `scatter` chart.
- An unknown key in `source` or in a `y` entry.
- `last` or `by` when the `x` values don't start with a date such as `2026-12-22` (or `20261222`, or `2026-12`). Written-out dates such as `22 Dec` don't count.
