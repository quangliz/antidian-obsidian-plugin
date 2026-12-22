/**
 * Charts that follow note data: an `achart` block with a `source` instead of
 * `data` names where its values are (properties across notes, or a Markdown
 * table) and which columns to draw. This module checks that part of the block;
 * `rows.ts` and `table.ts` turn notes into rows, `build.ts` rows into Chart.js
 * data, and `src/obsidian/chart-source.ts` reads the vault. Pure.
 */
import { normalizeFolderPrefix } from '../link-graph';
import { parseNoteFilter, type NoteFilter } from '../note-filter';
import { CHART_PERIODS, parseWindow, type ChartPeriod, type ChartWindow } from './dates';

export const CHART_AGGREGATES = ['sum', 'avg', 'min', 'max', 'count'] as const;
export type ChartAggregate = (typeof CHART_AGGREGATES)[number];

/** Note facts usable as columns beside properties. */
export const FILE_COLUMNS = ['file.name', 'file.path', 'file.folder', 'file.ctime', 'file.mtime'];

export interface NotesChartSource {
	kind: 'notes';
	/** Lowercase folder without outer slashes; empty for the whole vault. */
	folder: string;
	/** Lowercase tag without `#`; nested tags match too. */
	tag?: string;
	filter: NoteFilter;
	/** Also read `key:: value` fields, which means reading the notes' text. */
	inlineFields?: boolean;
}

export interface TableChartSource {
	kind: 'table';
	/** Link path of the note; empty for the note the chart is in. */
	note: string;
	/** `^block-id` or a heading; the note's first table when absent. */
	subpath?: string;
}

/** One `y` column, and how it is drawn. */
export interface ChartSeries {
	/** Absent when counting rows. */
	column?: string;
	label?: string;
	type?: 'bar' | 'line';
	/** Overrides the chart's `aggregate`. */
	aggregate?: ChartAggregate;
	/** Adds a line with the average of this many points up to each one. */
	average?: number;
	/** Draws the total so far instead of each value. */
	running?: boolean;
	/** Drawn against a second axis on the right. */
	rightAxis?: boolean;
}

export interface ChartQuery {
	source: NotesChartSource | TableChartSource;
	/** Column giving the labels (for a scatter chart, the horizontal values). */
	x: string;
	y: ChartSeries[];
	aggregate?: ChartAggregate;
	/** Groups dates; every series then has an aggregate. */
	by?: ChartPeriod;
	/** Keeps only dates in a window ending today. */
	last?: ChartWindow;
}

export type ChartQueryResult = { ok: true; query: ChartQuery } | { ok: false; error: string };

export const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });
const isAggregate = (v: unknown): v is ChartAggregate => (CHART_AGGREGATES as readonly unknown[]).includes(v);

const NOTES_KEYS = ['folder', 'tag', 'where', 'hasProperties', 'modifiedAfter', 'modifiedBefore', 'inlineFields'];
const SERIES_KEYS = ['column', 'label', 'type', 'aggregate', 'average', 'running', 'axis'];
const MAX_AVERAGE = 1000;

function parseTableSource(raw: Record<string, unknown>): TableChartSource | string {
	const extra = Object.keys(raw).find((key) => key !== 'table');
	if (extra) return `"source" can't have "${extra}" beside "table".`;
	if (!nonEmpty(raw.table)) return '"table" must name a table, such as "Budget#^expenses" or "Budget#Expenses".';
	const link = raw.table.trim().replace(/^!?\[\[|\]\]$/g, '').split('|')[0] ?? '';
	const hash = link.indexOf('#');
	const note = (hash < 0 ? link : link.slice(0, hash)).trim();
	const subpath = hash < 0 ? '' : link.slice(hash + 1).trim();
	return { kind: 'table', note, ...(subpath ? { subpath } : {}) };
}

/** Strict where `list_notes` is lenient: a dropped filter would silently chart the wrong notes. */
function parseNotesSource(raw: Record<string, unknown>): NotesChartSource | string {
	const unknown = Object.keys(raw).find((key) => !NOTES_KEYS.includes(key));
	if (unknown) return `"source" has an unknown key "${unknown}". Use "table", or: ${NOTES_KEYS.join(', ')}.`;
	for (const key of ['folder', 'tag'] as const) {
		if (raw[key] !== undefined && typeof raw[key] !== 'string') return `"${key}" must be text.`;
	}
	const { where, hasProperties, inlineFields } = raw;
	if (
		where !== undefined &&
		!(isRecord(where) && Object.values(where).every((v) => ['string', 'number', 'boolean'].includes(typeof v)))
	) {
		return '"where" must map properties to a text, number, or true/false value.';
	}
	if (hasProperties !== undefined && !(Array.isArray(hasProperties) && hasProperties.every(nonEmpty))) {
		return '"hasProperties" must be a list of property names.';
	}
	if (inlineFields !== undefined && typeof inlineFields !== 'boolean') return '"inlineFields" must be true or false.';
	let filter: NoteFilter;
	try {
		filter = parseNoteFilter(raw);
	} catch (err) {
		return err instanceof Error ? err.message : String(err);
	}
	const tag = typeof raw.tag === 'string' ? raw.tag.trim().replace(/^#/, '').toLowerCase() : '';
	return {
		kind: 'notes',
		folder: normalizeFolderPrefix(typeof raw.folder === 'string' ? raw.folder : ''),
		...(tag ? { tag } : {}),
		filter,
		...(inlineFields ? { inlineFields } : {}),
	};
}

/** Reads one `y` entry: a column name, or an object with drawing settings. */
function parseSeries(raw: unknown, chartType: string): ChartSeries | string {
	if (nonEmpty(raw)) return { column: raw.trim() };
	if (!isRecord(raw)) return '"y" must name one or more columns with numbers.';
	const unknown = Object.keys(raw).find((key) => !SERIES_KEYS.includes(key));
	if (unknown) return `"y" has an unknown key "${unknown}". Use: ${SERIES_KEYS.join(', ')}.`;
	const { column, label, type, aggregate, average, running, axis } = raw;
	if (aggregate !== undefined && !isAggregate(aggregate)) return `"aggregate" must be one of: ${CHART_AGGREGATES.join(', ')}.`;
	if (!nonEmpty(column) && !(column === undefined && aggregate === 'count')) return 'Each "y" entry needs a "column".';
	if (label !== undefined && !nonEmpty(label)) return '"label" must be text.';
	if (running !== undefined && typeof running !== 'boolean') return '"running" must be true or false.';
	if (average !== undefined && !(Number.isInteger(average) && (average as number) >= 2 && (average as number) <= MAX_AVERAGE)) {
		return `"average" must be a whole number of points, from 2 to ${MAX_AVERAGE}.`;
	}
	if (type !== undefined && type !== 'bar' && type !== 'line') return 'The "type" of a "y" entry must be bar or line.';
	if (axis !== undefined && axis !== 'left' && axis !== 'right') return '"axis" must be left or right.';
	if (chartType !== 'bar' && chartType !== 'line') {
		const own = ['type', 'average', 'running', 'axis'].find((key) => raw[key] !== undefined);
		if (own) return `"${own}" in "y" works in bar and line charts only.`;
	}
	return {
		...(nonEmpty(column) ? { column: column.trim() } : {}),
		...(nonEmpty(label) ? { label: label.trim() } : {}),
		...(type ? { type } : {}),
		...(aggregate ? { aggregate } : {}),
		...(average ? { average: average as number } : {}),
		...(running ? { running } : {}),
		...(axis === 'right' ? { rightAxis: true } : {}),
	};
}

/** Checks a `source` alone; text says what is wrong with it. */
export function parseChartSource(raw: unknown): NotesChartSource | TableChartSource | string {
	if (!isRecord(raw)) return '"source" must be an object, such as {"folder": "Daily"} or {"table": "Budget#^expenses"}.';
	return 'table' in raw ? parseTableSource(raw) : parseNotesSource(raw);
}

/** Checks the `source`, `x`, `y`, `aggregate`, `by`, and `last` of a chart block. */
export function parseChartQuery(raw: Record<string, unknown>, chartType: string): ChartQueryResult {
	if (chartType === 'bubble') return fail('A bubble chart can\'t use "source"; use a scatter chart, or "data".');
	const source = parseChartSource(raw.source);
	if (typeof source === 'string') return fail(source);

	const { aggregate, by } = raw;
	if (aggregate !== undefined && !isAggregate(aggregate)) {
		return fail(`"aggregate" must be one of: ${CHART_AGGREGATES.join(', ')}.`);
	}
	if (by !== undefined && !(CHART_PERIODS as readonly unknown[]).includes(by)) {
		return fail(`"by" must be one of: ${CHART_PERIODS.join(', ')}.`);
	}
	const last = raw.last === undefined ? undefined : parseWindow(raw.last);
	if (last === null) return fail('"last" must be a time span, such as "30 days", "12 weeks", or "6 months".');

	const columns = source.kind === 'table' ? 'a table column' : 'a property, or "file.name"';
	if (!nonEmpty(raw.x)) return fail(`"x" must name ${columns}.`);
	const list = raw.y === undefined ? [] : Array.isArray(raw.y) ? (raw.y as unknown[]) : [raw.y];
	const y: ChartSeries[] = [];
	for (const item of list) {
		const series = parseSeries(item, chartType);
		if (typeof series === 'string') return fail(series);
		y.push(series);
	}
	if (y.length === 0) {
		if (aggregate !== 'count') return fail('"y" must name one or more columns with numbers.');
		y.push({ aggregate: 'count' });
	}

	const grouped = aggregate !== undefined || by !== undefined || y.some((s) => s.aggregate);
	if (chartType === 'scatter' && (grouped || last)) {
		return fail('A scatter chart can\'t use "aggregate", "by", or "last".');
	}
	if (grouped && !y.every((s) => s.aggregate ?? aggregate)) {
		return fail(`Grouping needs an "aggregate" (${CHART_AGGREGATES.join(', ')}) for every "y" column.`);
	}
	const x = raw.x.trim();
	if (source.kind === 'notes') {
		const bad = [x, ...y.map((s) => s.column ?? '')].find((c) => c.startsWith('file.') && !FILE_COLUMNS.includes(c));
		if (bad) return fail(`Unknown column "${bad}". Use a property, or one of: ${FILE_COLUMNS.join(', ')}.`);
	}
	return {
		ok: true,
		query: {
			source,
			x,
			y,
			...(aggregate ? { aggregate } : {}),
			...(by ? { by: by as ChartPeriod } : {}),
			...(last ? { last } : {}),
		},
	};
}
