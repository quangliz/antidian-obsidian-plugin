/** Turns rows into Chart.js data: windows, groups, ordering, averages, and running totals. Pure. */
import { addPeriods, parseDay, periodLabel, periodStart, windowStart } from './dates';
import type { ChartOrigin, ChartRow } from './rows';
import type { ChartAggregate, ChartQuery, ChartSeries } from './source';
import { columnNumberReader, isEmptyValue, labelsOf } from './values';

export interface ChartPoint {
	x: number;
	y: number;
}

/** A Chart.js dataset. Colors come from the theme, by `colorIndex`. */
export interface BuiltDataset {
	label: string;
	data: (number | null)[] | ChartPoint[];
	/** Shared by a series and its average line. */
	colorIndex: number;
	type?: 'bar' | 'line';
	/** An average line drawn over the bars of its series. */
	overBars?: boolean;
	yAxisID?: string;
	order?: number;
	borderDash?: number[];
	pointRadius?: number;
	[key: string]: unknown;
}

export interface ChartData {
	labels?: string[];
	datasets: BuiltDataset[];
}

export type ChartDataResult =
	| {
			ok: true;
			data: ChartData;
			/** The rows behind each value: by dataset, then by point. Empty for average lines. */
			origins: ChartOrigin[][][];
			/** Values left out because they aren't numbers. */
			skipped: number;
			/** Rows left out because `last` or `by` needs a date and theirs has none. */
			undated: number;
	  }
	| { ok: false; error: string };

const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });

const nameOf = (series: ChartSeries): string => series.label ?? series.column ?? 'Count';

const NUMBER_LABEL = /^-?\d+(\.\d+)?$/;

/**
 * Dates and numbers run upwards. Other labels keep the order of a table's
 * rows, and go by name for notes, which have no order of their own.
 */
function labelOrder(labels: readonly string[], keepRowOrder: boolean): ((a: string, b: string) => number) | null {
	if (labels.every((l) => parseDay(l) !== null)) {
		return (a, b) => (parseDay(a) ?? 0) - (parseDay(b) ?? 0) || (a < b ? -1 : a > b ? 1 : 0);
	}
	if (keepRowOrder) return null;
	if (labels.every((l) => NUMBER_LABEL.test(l))) return (a, b) => Number(a) - Number(b);
	return (a, b) => a.localeCompare(b, undefined, { numeric: true });
}

/** What one series has in one group. */
interface Cell {
	numbers: number[];
	/** Values filled in, numbers or not. */
	filled: number;
	origins: ChartOrigin[];
}

interface Entry {
	label: string;
	cells: Cell[];
}

function reduceCell(cell: Cell, aggregate: ChartAggregate | undefined): number | null {
	const { numbers } = cell;
	if (aggregate === 'count') return cell.filled;
	if (numbers.length === 0) return null;
	const sum = () => numbers.reduce((a, b) => a + b, 0);
	switch (aggregate) {
		case 'sum':
			return sum();
		case 'avg':
			return sum() / numbers.length;
		case 'min':
			return numbers.reduce((a, b) => Math.min(a, b));
		case 'max':
			return numbers.reduce((a, b) => Math.max(a, b));
		default:
			return numbers[0] ?? null;
	}
}

function runningTotal(values: readonly (number | null)[]): (number | null)[] {
	let total: number | null = null;
	return values.map((v) => (total = v === null ? total : (total ?? 0) + v));
}

/** Average of the `size` points up to each one; empty until there are that many. */
function movingAverage(values: readonly (number | null)[], size: number): (number | null)[] {
	return values.map((_, i) => {
		if (i < size - 1) return null;
		const window = values.slice(i - size + 1, i + 1).filter((v): v is number => v !== null);
		return window.length > 0 ? window.reduce((a, b) => a + b, 0) / window.length : null;
	});
}

export interface BuildOptions {
	chartType: string;
	maxPoints: number;
	/** Today, in days as `localDay` counts them; `last` ends here. */
	today: number;
}

/** One label per row (or group), one dataset per series, plus its average line. */
export function buildChartData(query: ChartQuery, rows: readonly ChartRow[], options: BuildOptions): ChartDataResult {
	const { x, y, by, last } = query;
	const { chartType, maxPoints, today } = options;
	const readers = y.map(({ column }) => columnNumberReader(column === undefined ? [] : rows.map((row) => row.get(column))));
	const names = y.map((s) => `"${s.column ?? nameOf(s)}"`).join(', ');
	let skipped = 0;
	const tooMany = (points: number) =>
		fail(`The chart has ${points} values; at most ${maxPoints} can be drawn. Narrow it with "last" or "source", or group it.`);

	if (chartType === 'scatter') {
		const readX = columnNumberReader(rows.map((row) => row.get(x)));
		const read = (reader: ((v: unknown) => number | null) | undefined, value: unknown): number | null => {
			const n = isEmptyValue(value) ? null : (reader?.(value) ?? null);
			if (n === null && !isEmptyValue(value)) skipped++;
			return n;
		};
		const xs = rows.map((row) => read(readX, row.get(x)));
		const origins: ChartOrigin[][][] = [];
		const datasets = y.map((series, i): BuiltDataset => {
			const data: ChartPoint[] = [];
			const from: ChartOrigin[][] = [];
			rows.forEach((row, r) => {
				const px = xs[r] ?? null;
				const py = read(readers[i], row.get(series.column ?? ''));
				if (px === null || py === null) return;
				data.push({ x: px, y: py });
				from.push([row.origin]);
			});
			origins.push(from);
			return { label: nameOf(series), data, colorIndex: i };
		});
		const points = datasets.reduce((n, d) => n + d.data.length, 0);
		if (points === 0) return fail(`Nothing has a number in both "${x}" and ${names}.`);
		return points > maxPoints ? tooMany(points) : { ok: true, data: { datasets }, origins, skipped, undated: 0 };
	}

	const aggregates = y.map((s) => s.aggregate ?? query.aggregate);
	const grouped = aggregates.some((a) => a !== undefined);
	const from = last ? windowStart(last, today, by) : -Infinity;
	let undated = 0;
	let outside = 0;
	/** First day of each period in use. */
	const starts = new Map<string, number>();
	/** The label a row goes under; null when it is left out. */
	const place = (label: string): string | null => {
		if (!by && !last) return label;
		const day = parseDay(label);
		if (day === null) {
			undated++;
			return null;
		}
		if (last && (day < from || day > today)) {
			outside++;
			return null;
		}
		if (!by) return label;
		const start = periodStart(day, by);
		const period = periodLabel(start, by);
		starts.set(period, start);
		return period;
	};

	let entries: Entry[] = [];
	const groups = new Map<string, Entry>();
	let labeled = 0;
	for (const row of rows) {
		const found = labelsOf(row.get(x));
		labeled += found.length;
		const labels = [...new Set(found.map(place).filter((l): l is string => l !== null))];
		if (labels.length === 0) continue;
		const cells = y.map((series, i): Cell => {
			if (series.column === undefined) return { numbers: [], filled: 1, origins: [row.origin] };
			const value = row.get(series.column);
			// Grouped, a list gives each of its numbers; alone, it isn't one value.
			const values = (grouped && Array.isArray(value) ? (value as unknown[]) : [value]).filter((v) => !isEmptyValue(v));
			if (aggregates[i] === 'count') return { numbers: [], filled: values.length, origins: values.length > 0 ? [row.origin] : [] };
			const numbers = values.map((v) => readers[i]?.(v) ?? null).filter((n): n is number => n !== null);
			skipped += values.length - numbers.length;
			return { numbers, filled: 0, origins: numbers.length > 0 ? [row.origin] : [] };
		});
		for (const label of labels) {
			const group = grouped ? groups.get(label) : undefined;
			if (!group) {
				const entry: Entry = { label, cells: cells.map((c) => ({ ...c, numbers: [...c.numbers], origins: [...c.origins] })) };
				groups.set(label, entry);
				entries.push(entry);
				continue;
			}
			group.cells.forEach((cell, i) => {
				const add = cells[i];
				if (!add) return;
				cell.numbers.push(...add.numbers);
				cell.origins.push(...add.origins);
				cell.filled += add.filled;
			});
		}
	}
	if (labeled === 0) return fail(`Nothing has a value in "${x}".`);
	if (entries.length === 0) {
		return fail(outside > 0 ? 'Nothing is dated in this time range.' : `"${x}" has no dates such as 2026-12-22, which "last" and "by" need.`);
	}
	const onlyCounts = aggregates.every((a) => a === 'count');
	if (!onlyCounts) {
		entries = entries.filter((e) => e.cells.some((c) => c.numbers.length > 0 || c.filled > 0));
		if (entries.length === 0) return fail(`There are no numbers in ${names}.`);
	}

	const perLabel = y.length + y.filter((s) => s.average).length;
	if (by) {
		// Every period in the range is on the axis, also those without a note.
		const byLabel = new Map(entries.map((e) => [e.label, e]));
		const used = entries.map((e) => starts.get(e.label) ?? 0).sort((a, b) => a - b);
		const start = last ? from : (used[0] ?? 0);
		const end = last ? periodStart(today, by) : (used[used.length - 1] ?? 0);
		entries = [];
		for (let at = start; at <= end; at = addPeriods(at, by, 1)) {
			if ((entries.length + 1) * perLabel > maxPoints) return fail(`Grouping by ${by} gives more than ${maxPoints} values. Use a longer period, or "last".`);
			const label = periodLabel(at, by);
			entries.push(
				byLabel.get(label) ?? {
					label,
					// Nothing written down adds up to 0, but has no average.
					cells: aggregates.map((a) => ({ numbers: a === 'sum' ? [0] : [], filled: 0, origins: [] })),
				},
			);
		}
	} else {
		const order = labelOrder(entries.map((e) => e.label), query.source.kind === 'table');
		if (order) entries.sort((a, b) => order(a.label, b.label));
	}
	const points = entries.length * perLabel;
	if (points > maxPoints) return tooMany(points);

	const mixed = y.some((s) => s.average || (s.type && s.type !== chartType));
	const datasets: BuiltDataset[] = [];
	const origins: ChartOrigin[][][] = [];
	y.forEach((series, i) => {
		const own = entries.map((e) => (e.cells[i] ? reduceCell(e.cells[i], aggregates[i]) : null));
		const values = series.running ? runningTotal(own) : own;
		const type = series.type ?? chartType;
		const axis = series.rightAxis ? { yAxisID: 'y2' } : {};
		datasets.push({
			label: nameOf(series),
			data: values,
			colorIndex: i,
			...(series.type ? { type: series.type } : {}),
			// Lines go in front of bars.
			...(mixed ? { order: type === 'line' ? 1 : 2 } : {}),
			...axis,
		});
		origins.push(entries.map((e) => e.cells[i]?.origins ?? []));
		if (!series.average) return;
		datasets.push({
			label: `${nameOf(series)} (${series.average}-point average)`,
			data: movingAverage(values, series.average),
			colorIndex: i,
			type: 'line',
			order: 0,
			...(type === 'bar' ? { overBars: true } : {}),
			borderDash: [6, 4],
			pointRadius: 0,
			...axis,
		});
		origins.push(entries.map(() => []));
	});
	return { ok: true, data: { labels: entries.map((e) => e.label), datasets }, origins, skipped, undated };
}
