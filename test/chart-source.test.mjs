import test from 'node:test';
import assert from 'node:assert/strict';
import { buildChartData } from '../src/core/charts/build.ts';
import { localDay, parseDay, parseWindow, periodLabel, periodStart, windowStart } from '../src/core/charts/dates.ts';
import {
	applyDraft,
	chartValues,
	draftOf,
	formatChartJson,
	markdownTable,
	parseChartJson,
	replaceChartBlock,
} from '../src/core/charts/edit.ts';
import { inlineFieldRows, noteMatchesSource, noteRow, parseInlineFields, withInlineFields } from '../src/core/charts/rows.ts';
import { parseChartSpec } from '../src/core/charts/spec.ts';
import { findChartTable } from '../src/core/charts/table.ts';
import { columnNumberReader } from '../src/core/charts/values.ts';

const today = parseDay('2026-12-22');
const live = { type: 'line', source: { folder: 'Daily' }, x: 'date', y: 'sleep' };
const parse = (over) => parseChartSpec(JSON.stringify({ ...live, ...over }));
const queryOf = (over) => {
	const r = parse(over);
	assert.equal(r.ok, true, r.error);
	return r.spec.query;
};
const note = (path, frontmatter = {}, over = {}) => ({
	path,
	basename: path.split('/').pop().replace(/\.md$/, ''),
	frontmatter,
	tags: [],
	ctime: 0,
	mtime: 0,
	...over,
});
const build = (over, rows, max = 5000) => buildChartData(queryOf(over), rows, { chartType: over.type ?? live.type, maxPoints: max, today });
/** Labels and values only, without drawing settings. */
const plain = ({ labels, datasets }) => ({ ...(labels ? { labels } : {}), datasets: datasets.map(({ label, data }) => ({ label, data })) });
const fromNotes = (over, notes, max) => build(over, notes.map(noteRow), max);
const fromTable = (over, text, subpath) => {
	const table = findChartTable(text, subpath);
	assert.ok(!('error' in table), table.error);
	return build({ source: { table: 'T' }, ...over }, table.rows);
};

test('reads a chart that follows note properties', () => {
	const r = parse({ title: 'Sleep', height: 200, source: { folder: '/Daily/', tag: '#Log', where: { done: true }, hasProperties: ['sleep'] } });
	assert.equal(r.ok, true);
	assert.equal(r.spec.title, 'Sleep');
	assert.equal(r.spec.height, 200);
	assert.equal('data' in r.spec, false);
	assert.deepEqual(r.spec.query, {
		source: { kind: 'notes', folder: 'daily', tag: 'log', filter: { where: { done: true }, hasProperties: ['sleep'] } },
		x: 'date',
		y: [{ column: 'sleep' }],
	});
});

test('reads a chart that follows a table', () => {
	const table = (text) => queryOf({ source: { table: text } }).source;
	assert.deepEqual(table('Budget.md#^exp'), { kind: 'table', note: 'Budget.md', subpath: '^exp' });
	assert.deepEqual(table('[[Money/Budget#May]]'), { kind: 'table', note: 'Money/Budget', subpath: 'May' });
	assert.deepEqual(table('#^exp'), { kind: 'table', note: '', subpath: '^exp' });
	assert.deepEqual(table('Budget'), { kind: 'table', note: 'Budget' });
});

test('explains what is wrong with a source', () => {
	const err = (over) => {
		const r = parse(over);
		assert.equal(r.ok, false);
		return r.error;
	};
	assert.match(err({ data: { datasets: [{ data: [1] }] } }), /not both/);
	assert.match(err({ source: 'Daily' }), /must be an object/);
	assert.match(err({ source: { foldr: 'Daily' } }), /unknown key "foldr"/);
	assert.match(err({ source: { folder: 1 } }), /"folder" must be text/);
	assert.match(err({ source: { where: { a: [1] } } }), /"where"/);
	assert.match(err({ source: { hasProperties: 'a' } }), /"hasProperties"/);
	assert.match(err({ source: { modifiedAfter: 'soon' } }), /not a date/);
	assert.match(err({ source: { table: '' } }), /must name a table/);
	assert.match(err({ source: { table: 'A', folder: 'B' } }), /can't have "folder"/);
	assert.match(err({ x: undefined }), /"x"/);
	assert.match(err({ y: undefined }), /"y"/);
	assert.match(err({ y: ['a', 1] }), /"y"/);
	assert.match(err({ y: { colum: 'a' } }), /unknown key "colum"/);
	assert.match(err({ y: { label: 'a' } }), /needs a "column"/);
	assert.match(err({ y: { column: 'a', average: 1 } }), /"average"/);
	assert.match(err({ y: { column: 'a', type: 'pie' } }), /bar or line/);
	assert.match(err({ type: 'pie', y: { column: 'a', running: true } }), /bar and line/);
	assert.match(err({ y: ['a', { column: 'b', aggregate: 'sum' }] }), /Grouping needs/);
	assert.match(err({ by: 'week' }), /Grouping needs/);
	assert.match(err({ by: 'fortnight' }), /"by"/);
	assert.match(err({ last: 'a while' }), /"last"/);
	assert.match(err({ type: 'scatter', last: '3 days' }), /scatter/);
	assert.match(err({ goal: 'high' }), /"goal"/);
	assert.match(err({ type: 'pie', goal: 3 }), /"goal"/);
	assert.match(err({ x: 'file.size' }), /Unknown column "file.size"/);
	assert.match(err({ aggregate: 'median' }), /"aggregate"/);
	assert.match(err({ type: 'scatter', aggregate: 'sum' }), /scatter/);
	assert.match(err({ type: 'bubble' }), /bubble/);
});

test('picks notes by folder, tag, and properties', () => {
	const { source } = queryOf({ source: { folder: 'Daily', tag: 'log', where: { kind: 'day' } } });
	const day = { kind: 'Day' };
	assert.equal(noteMatchesSource(note('Daily/2026/a.md', day, { tags: ['#Log/food'] }), source), true);
	assert.equal(noteMatchesSource(note('Daily2/a.md', day, { tags: ['log'] }), source), false);
	assert.equal(noteMatchesSource(note('Daily/a.md', day, { tags: ['logs'] }), source), false);
	assert.equal(noteMatchesSource(note('Daily/a.md', {}, { tags: ['log'] }), source), false);
});

test('sorts dates and leaves gaps where a note has no value', () => {
	const r = fromNotes({ x: 'file.name', y: ['sleep', 'mood'] }, [
		note('Daily/2026-12-03.md', { sleep: 8, mood: 4 }),
		note('Daily/2026-12-01.md', { Sleep: '7.5 h' }),
		note('Daily/2026-12-02.md', {}),
	]);
	assert.deepEqual(plain(r.data), {
		labels: ['2026-12-01', '2026-12-03'],
		datasets: [
			{ label: 'sleep', data: [7.5, 8] },
			{ label: 'mood', data: [null, 4] },
		],
	});
	assert.equal(r.skipped, 0);
});

test('groups values with the same label', () => {
	const notes = [
		note('a.md', { cat: 'Food', cost: 10, ok: true }),
		note('b.md', { cat: '[[Lists/Food]]', cost: 20, ok: false }),
		note('c.md', { cat: ['Fun', 'Food'], cost: 5 }),
	];
	const data = (over) => plain(fromNotes({ x: 'cat', y: 'cost', ...over }, notes).data);
	assert.deepEqual(data({ aggregate: 'sum' }).labels, ['Food', 'Fun']);
	assert.deepEqual(data({ aggregate: 'sum' }).datasets[0].data, [35, 5]);
	assert.deepEqual(data({ aggregate: 'avg', y: 'ok' }), { labels: ['Food'], datasets: [{ label: 'ok', data: [0.5] }] });
	assert.deepEqual(data({ aggregate: 'count', y: undefined }).datasets, [{ label: 'Count', data: [3, 1] }]);
	assert.deepEqual(data({ aggregate: 'count', y: 'ok' }).datasets[0].data, [2, 0]);
	// Without grouping, each note keeps its own point.
	assert.deepEqual(data({}).labels, ['Food', 'Food', 'Food', 'Fun']);
});

test('says why there is nothing to draw, and counts values it left out', () => {
	assert.match(fromNotes({}, [note('a.md', { sleep: 1 })]).error, /value in "date"/);
	assert.match(fromNotes({}, [note('a.md', { date: '2026-01-01', sleep: 'well' })]).error, /no numbers in "sleep"/);
	const two = [note('a.md', { date: '2026-01-01', sleep: 'well' }), note('b.md', { date: '2026-01-02', sleep: 7 })];
	const r = fromNotes({}, two);
	assert.equal(r.skipped, 1);
	assert.deepEqual(r.data.labels, ['2026-01-02']);
	assert.match(fromNotes({ aggregate: 'count' }, two, 1).error, /at most 1/);
});

test('a scatter chart pairs two number columns', () => {
	const r = fromNotes({ type: 'scatter', x: 'sleep', y: 'mood' }, [
		note('a.md', { sleep: 7, mood: 3 }),
		note('b.md', { sleep: 8 }),
	]);
	assert.deepEqual(plain(r.data), { datasets: [{ label: 'mood', data: [{ x: 7, y: 3 }] }] });
	assert.match(fromNotes({ type: 'scatter', x: 'date', y: 'mood' }, [note('a.md', { date: '2026-01-01', mood: 1 })]).error, /both/);
});

test('reads numbers as people write them', () => {
	const read = (...values) => values.map(columnNumberReader(values));
	assert.deepEqual(read('$1,200', '-$5.50', '**85%**', '72 kg', '200k', 'USD 3'), [1200, -5.5, 85, 72, 200000, 3]);
	assert.deepEqual(read('1 200', '−4', '.5'), [1200, -4, 0.5]);
	assert.deepEqual(read('2026-12-22', '7:30', 'n/a', '1,2,3', '1/2', [1]), [null, null, null, null, null, null]);
	// `200.000` alone is 200, but beside `1.200.000` the points group thousands.
	assert.deepEqual(read('200.000'), [200]);
	assert.deepEqual(read('200.000 ₫', '1.200.000 ₫'), [200000, 1200000]);
	assert.deepEqual(read('3,5', '1.200,25 €', '2'), [3.5, 1200.25, 2]);
});

const budget = `---
a: 1
---
| Skip | Me |
| --- | --- |
| x | 1 |

# Budget

## May: food & fun
Spending:
| Category | Amount | Who |
|:---|---:|---|
| [[Shops/Food\\|Food]] | $1,200 | An |
| **Fun** | 300 | Bo |
| Rent | tbd | |

^may

## June

\`\`\`md
| Category | Amount |
|---|---|
| Fake | 1 |
\`\`\`

Category | Amount
--- | ---
Food | 5
^june

## Empty
`;

test('finds a table by block ID, heading, or position', () => {
	const cols = (subpath) => findChartTable(budget, subpath).columns;
	assert.deepEqual(cols(), ['Skip', 'Me']);
	assert.deepEqual(cols('^may'), ['Category', 'Amount', 'Who']);
	assert.deepEqual(cols('^June'), ['Category', 'Amount']);
	assert.deepEqual(cols('May food fun'), ['Category', 'Amount', 'Who']);
	assert.deepEqual(cols('Budget#June'), ['Category', 'Amount']);
	assert.deepEqual(cols('Budget'), ['Category', 'Amount', 'Who']);
	assert.match(findChartTable(budget, '^nope').error, /block ID/);
	assert.match(findChartTable(budget, 'Nope').error, /no heading/);
	assert.match(findChartTable(budget, 'Empty').error, /no table under/);
	assert.match(findChartTable('text').error, /no table/);
	assert.equal(findChartTable(budget, '^june').rows.length, 1);
});

test('charts a table in its row order', () => {
	const r = fromTable({ type: 'bar', x: 'category', y: 'Amount' }, budget, '^may');
	assert.deepEqual(plain(r.data), { labels: ['Food', 'Fun'], datasets: [{ label: 'Amount', data: [1200, 300] }] });
	assert.equal(r.skipped, 1);
	const rows = '| D | N |\n|---|---|\n| 2026-02-01 | 2 |\n| 2026-01-01 | 1 |';
	assert.deepEqual(fromTable({ x: 'D', y: 'N' }, rows).data.labels, ['2026-01-01', '2026-02-01']);
	const words = '| D | N |\n|---|---|\n| Tue | 2 |\n| Mon | 1 |';
	assert.deepEqual(fromTable({ x: 'D', y: 'N' }, words).data.labels, ['Tue', 'Mon']);
});

test('finds dates, windows, and periods', () => {
	const day = (text) => parseDay(text);
	assert.equal(day('2026-12-22 Tuesday'), today);
	assert.equal(day('2026-12-22T08:00'), today);
	assert.equal(day('2026-12-22-standup'), today);
	assert.equal(day('20261222'), today);
	assert.equal(day('2026-12'), day('2026-12-01'));
	for (const bad of ['2026-02-30', '2026-13-01', '2026', 'Tuesday', '2026-1-2']) assert.equal(day(bad), null, bad);
	assert.equal(localDay(new Date(2026, 11, 22, 23, 59).getTime()), today);

	assert.deepEqual(parseWindow('30 days'), { count: 30, unit: 'day' });
	assert.deepEqual(parseWindow('6M'), { count: 6, unit: 'month' });
	for (const bad of ['0 days', 'days', 30, '3 fortnights']) assert.equal(parseWindow(bad), null);
	assert.equal(windowStart({ count: 1, unit: 'day' }, today), today);
	assert.equal(windowStart({ count: 1, unit: 'month' }, today), day('2026-11-23'));
	assert.equal(windowStart({ count: 1, unit: 'month' }, day('2026-03-31')), day('2026-03-01'));
	assert.equal(windowStart({ count: 6, unit: 'month' }, today, 'month'), day('2026-07-01'));
	assert.equal(windowStart({ count: 10, unit: 'day' }, today, 'week'), day('2026-12-07'));

	const label = (text, by) => periodLabel(periodStart(day(text), by), by);
	assert.equal(label('2026-12-22', 'week'), '2026-W52');
	assert.equal(label('2027-01-01', 'week'), '2026-W53');
	assert.equal(label('2024-12-30', 'week'), '2025-W01');
	assert.equal(label('2026-12-22', 'quarter'), '2026-Q4');
	assert.equal(label('2026-12-22', 'year'), '2026');
});

const spend = [
	note('a.md', { date: '2026-09-30', cost: 5 }),
	note('b.md', { date: '2026-10-02', cost: 10 }),
	note('c.md', { date: '2026-10-30', cost: 20 }),
	note('d.md', { date: '2026-12-22', cost: 40 }),
	note('e.md', { date: '2027-01-05', cost: 80 }),
	note('f.md', { date: 'someday', cost: 1 }),
];

test('groups dates into periods, with the empty ones', () => {
	const by = (over) => fromNotes({ y: 'cost', by: 'month', aggregate: 'sum', ...over }, spend);
	assert.deepEqual(plain(by({}).data), {
		labels: ['2026-09', '2026-10', '2026-11', '2026-12', '2027-01'],
		datasets: [{ label: 'cost', data: [5, 30, 0, 40, 80] }],
	});
	assert.equal(by({}).undated, 1);
	assert.deepEqual(by({ aggregate: 'avg' }).data.datasets[0].data, [5, 15, null, 40, 80]);
	assert.deepEqual(by({ aggregate: 'max' }).data.datasets[0].data, [5, 20, null, 40, 80]);
	assert.deepEqual(by({ aggregate: 'count', y: undefined }).data.datasets[0].data, [1, 2, 0, 1, 1]);
	assert.deepEqual(by({ last: '3 months' }).data, { ...by({ last: '3 months' }).data, labels: ['2026-10', '2026-11', '2026-12'] });
	assert.match(fromNotes({ y: 'cost', by: 'day', aggregate: 'sum' }, spend, 20).error, /more than 20/);
});

test('a time range ends today and moves with it', () => {
	const last = (text) => fromNotes({ y: 'cost', last: text }, spend);
	assert.deepEqual(last('60 days').data.labels, ['2026-10-30', '2026-12-22']);
	assert.deepEqual(last('1 day').data.labels, ['2026-12-22']);
	assert.match(fromNotes({ y: 'cost', last: '1 day' }, spend.slice(0, 2)).error, /time range/);
	assert.match(fromNotes({ y: 'cost', last: '1 day' }, spend.slice(5)).error, /no dates/);
});

test('draws series their own way', () => {
	const r = fromNotes(
		{
			type: 'bar',
			y: [
				{ column: 'cost', label: 'Spent', average: 2, aggregate: 'sum' },
				{ column: 'cost', label: 'Total', type: 'line', running: true, axis: 'right', aggregate: 'sum' },
				{ aggregate: 'count' },
			],
			by: 'month',
			last: '3 months',
		},
		spend,
	);
	const [spent, average, total, count] = r.data.datasets;
	assert.deepEqual(spent.data, [30, 0, 40]);
	assert.deepEqual([average.label, average.type, average.data], ['Spent (2-point average)', 'line', [null, 15, 20]]);
	assert.equal(average.colorIndex, spent.colorIndex);
	assert.deepEqual([total.data, total.type, total.yAxisID], [[30, 30, 70], 'line', 'y2']);
	assert.ok(total.order < spent.order);
	assert.deepEqual([count.label, count.data], ['Count', [2, 0, 1]]);
});

test('knows the notes and lines behind each value', () => {
	const r = fromNotes({ y: { column: 'cost', average: 2 }, by: 'month', aggregate: 'sum', last: '3 months' }, spend);
	assert.deepEqual(r.origins, [[[{ path: 'b.md' }, { path: 'c.md' }], [], [{ path: 'd.md' }]], [[], [], []]]);
	const table = findChartTable(budget, '^may', 'Budget.md');
	const lines = budget.split('\n');
	assert.equal(table.rows[0].origin.path, 'Budget.md');
	['Food', 'Fun', 'Rent'].forEach((name, i) => assert.ok(lines[table.rows[i].origin.line].includes(name)));
});

const journal = `---
mood: 3
---
Mood:: 9
**Sleep**:: 7.5 h
- [x] run:: 5 km
- Lunch [item:: [[Food|Eating]]] (cost:: 12) today
- [item:: Fun] [cost:: 8]
\`code:: 1\` and text
\`\`\`js
fake:: 1
\`\`\`
> tip:: 2
https://example.com/a::b
`;

test('reads inline fields', () => {
	const lines = parseInlineFields(journal);
	assert.deepEqual(
		lines.map((l) => l.fields.map((f) => `${f.key}=${f.value}`).join(';')),
		['Mood=9', 'Sleep=7.5 h', 'run=5 km', 'item=[[Food|Eating]];cost=12', 'item=Fun;cost=8', 'tip=2'],
	);
	const n = note('Daily/2026-12-22.md', { mood: 3 });
	const merged = withInlineFields(n, lines).frontmatter;
	assert.equal(merged.mood, 3);
	assert.equal(merged.Mood, undefined);
	assert.deepEqual(merged.cost, ['12', '8']);

	const chart = (over) => {
		const query = queryOf({ source: { inlineFields: true }, ...over });
		return buildChartData(query, inlineFieldRows(n, lines, query), { chartType: 'bar', maxPoints: 100, today });
	};
	// A line with a label and a value is a row, and opens at that line.
	const items = chart({ x: 'item', y: 'cost', aggregate: 'sum' });
	assert.deepEqual(plain(items.data), { labels: ['Eating', 'Fun'], datasets: [{ label: 'cost', data: [12, 8] }] });
	assert.match(journal.split('\n')[items.origins[0][1][0].line], /Fun/);
	// By note, repeated fields add up.
	assert.deepEqual(chart({ x: 'file.name', y: ['cost', 'sleep', 'mood'], aggregate: 'sum' }).data.datasets.map((d) => d.data[0]), [20, 7.5, 3]);
	assert.equal(chart({ x: 'file.name', y: ['cost', 'sleep'] }).skipped, 1);
});

test('the form keeps what it does not show', () => {
	const raw = {
		type: 'line',
		options: { spanGaps: true },
		y: ['sleep', { column: 'mood', average: 7 }],
		x: 'file.name',
		source: { folder: 'Daily', where: { done: true } },
		goal: { value: 8, label: 'Target' },
	};
	const draft = draftOf(raw);
	assert.deepEqual([draft.kind, draft.y, draft.goal], ['notes', ['sleep', 'mood'], null]);
	assert.deepEqual(applyDraft(raw, draft), raw);
	const next = applyDraft(raw, { ...draft, title: ' Rest ', y: ['mood', 'steps'], last: '30 days', folder: '' });
	assert.deepEqual(next.y, [{ column: 'mood', average: 7 }, 'steps']);
	assert.deepEqual(next.source, { where: { done: true } });
	assert.deepEqual(next.goal, raw.goal);
	assert.equal(parseChartSpec(formatChartJson(next)).ok, true);
	assert.deepEqual(parseChartJson(formatChartJson(next)), next);
	assert.match(formatChartJson(next), /^\{\n {2}"type": "line",\n {2}"title": "Rest",\n {2}"source"/);

	const table = applyDraft(raw, { ...draft, kind: 'table', table: 'Budget#^may', aggregate: 'sum', type: 'scatter' });
	assert.deepEqual(table.source, { table: 'Budget#^may' });
	assert.equal('aggregate' in table, false);
	const fixed = { type: 'bar', data: { datasets: [{ data: [1] }] } };
	assert.deepEqual(applyDraft(fixed, { ...draftOf(fixed), type: 'pie', goal: '' }), { ...fixed, type: 'pie' });
	assert.equal(applyDraft(fixed, { ...draftOf(fixed), goal: '5' }).goal, 5);
	assert.equal(parseChartJson('[1]'), null);
});

test('replaces the right chart block in a note', () => {
	const chart = '```achart\n{"a": 1}\n```';
	const two = `Top\n\n${chart}\n\nMid\n\n${chart}\nEnd`;
	assert.equal(replaceChartBlock(two, '{"a": 1}\n', '{\n"b": 2\n}', 6), `Top\n\n${chart}\n\nMid\n\n\`\`\`achart\n{\n"b": 2\n}\n\`\`\`\nEnd`);
	assert.equal(replaceChartBlock(two, '{"a": 2}', '{}', 0), null);
	assert.equal(replaceChartBlock(`> ${chart.replace(/\n/g, '\n> ')}`, '{"a": 1}', '{}', 0), null);
	assert.equal(replaceChartBlock('a\r\n```achart\r\n{"a": 1}\r\n```\r\nb', '{"a": 1}', '{}', 0), 'a\r\n```achart\r\n{}\r\n```\r\nb');
	assert.equal(replaceChartBlock('```achart\n{"a": 1}', '{"a": 1}', '{}', 0), '```achart\n{}');
});

test('shows chart values as a table', () => {
	const table = chartValues({ labels: ['a|b', 'c'], datasets: [{ label: 'n', data: [0.1 + 0.2, null] }] }, 'bar', 'Item');
	assert.equal(markdownTable(table), '| Item | n |\n| --- | ---: |\n| a\\|b | 0.3 |\n| c |  |');
	assert.deepEqual(chartValues({ datasets: [{ data: [{ x: 1, y: 2 }] }] }, 'scatter').rows, [['Series 1', '1', '2']]);
});
