/**
 * Editing chart blocks without touching their JSON by hand: the form's fields
 * read from and written back to a block, finding the block in its note, and a
 * chart's values as a table. Pure.
 */
import { splitMarkdownBlocks } from '../transactions/markdown-blocks';
import type { ChartSpec, ChartType } from './spec';
import { CHART_FENCE } from './spec';
import { isRecord } from './source';

export interface ChartDraft {
	type: string;
	title: string;
	/** Where the values come from; `data` is a chart with fixed numbers. */
	kind: 'data' | 'notes' | 'table';
	folder: string;
	tag: string;
	inlineFields: boolean;
	table: string;
	x: string;
	y: string[];
	aggregate: string;
	by: string;
	last: string;
	/** Null when the block has several goals or a labeled one, which the form leaves alone. */
	goal: string | null;
}

/** What a new chart starts from. */
export const NEW_CHART: Record<string, unknown> = { type: 'line', source: { folder: '' }, x: 'file.name', y: [] };

const text = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');

/** The block's JSON object, or null when it isn't one. */
export function parseChartJson(source: string): Record<string, unknown> | null {
	try {
		const raw: unknown = JSON.parse(source);
		return isRecord(raw) ? raw : null;
	} catch {
		return null;
	}
}

const columnOf = (item: unknown): string => (isRecord(item) ? text(item.column) : text(item));
const listOf = (y: unknown): unknown[] => (y === undefined ? [] : Array.isArray(y) ? (y as unknown[]) : [y]);

export function draftOf(raw: Record<string, unknown>): ChartDraft {
	const source = isRecord(raw.source) ? raw.source : {};
	return {
		type: text(raw.type),
		title: text(raw.title),
		kind: raw.source === undefined ? 'data' : 'table' in source ? 'table' : 'notes',
		folder: text(source.folder),
		tag: text(source.tag),
		inlineFields: source.inlineFields === true,
		table: text(source.table),
		x: text(raw.x),
		y: listOf(raw.y).map(columnOf).filter(Boolean),
		aggregate: text(raw.aggregate),
		by: text(raw.by),
		last: text(raw.last),
		goal: raw.goal === undefined || typeof raw.goal === 'number' ? text(raw.goal) : null,
	};
}

/** Keys a chart block is written in, in order; others keep their place after them. */
const KEY_ORDER = ['type', 'title', 'height', 'source', 'x', 'y', 'aggregate', 'by', 'last', 'goal', 'data', 'options'];

/** Writes the form's fields into the block's JSON, keeping what the form doesn't show (`where`, `options`, series settings). */
export function applyDraft(raw: Record<string, unknown>, draft: ChartDraft): Record<string, unknown> {
	const next: Record<string, unknown> = { ...raw };
	const set = (target: Record<string, unknown>, key: string, value: unknown) => {
		if (value === '' || value === undefined || value === false) delete target[key];
		else target[key] = value;
	};
	next.type = draft.type;
	set(next, 'title', draft.title.trim());
	if (draft.goal !== null) {
		const goal = draft.goal.trim();
		set(next, 'goal', goal === '' || !Number.isFinite(Number(goal)) ? goal : Number(goal));
	}
	if (draft.kind !== 'data') {
		delete next.data;
		if (draft.kind === 'table') {
			next.source = { table: draft.table.trim() };
		} else {
			const source = isRecord(raw.source) && !('table' in raw.source) ? { ...raw.source } : {};
			set(source, 'folder', draft.folder.trim());
			set(source, 'tag', draft.tag.trim());
			set(source, 'inlineFields', draft.inlineFields);
			next.source = source;
		}
		set(next, 'x', draft.x.trim());
		// A column that stays keeps its settings; entries without a column (row counts) stay too.
		const before = listOf(raw.y);
		const y = [
			...draft.y.map((column) => before.find((item) => columnOf(item) === column) ?? column),
			...before.filter((item) => isRecord(item) && columnOf(item) === ''),
		];
		set(next, 'y', y.length === 0 ? undefined : y);
		const scatter = draft.type === 'scatter';
		set(next, 'aggregate', scatter ? '' : draft.aggregate);
		set(next, 'by', scatter ? '' : draft.by);
		set(next, 'last', scatter ? '' : draft.last.trim());
	}
	return next;
}

/** A chart's JSON with one key per line, so it stays readable in the note. */
export function formatChartJson(raw: Record<string, unknown>): string {
	const keys = [...KEY_ORDER.filter((k) => k in raw), ...Object.keys(raw).filter((k) => !KEY_ORDER.includes(k))];
	return `{\n${keys.map((k) => `  ${JSON.stringify(k)}: ${JSON.stringify(raw[k])}`).join(',\n')}\n}`;
}

export const chartBlock = (json: string): string => `\`\`\`${CHART_FENCE}\n${json}\n\`\`\``;

/**
 * The lines between a chart block's fences, `to` excluded: of the block that
 * still holds `source`, the one nearest `line` when there are several. Null
 * when the note changed, or the block is inside a list or quote.
 */
export function findChartLines(note: string, source: string, line: number): { from: number; to: number } | null {
	const wanted = source.trim();
	const block = splitMarkdownBlocks(note)
		.filter((b) => b.kind === 'fence' && b.lang === CHART_FENCE && b.body?.trim() === wanted)
		.sort((a, b) => Math.abs(a.startLine - line) - Math.abs(b.startLine - line))[0];
	if (!block) return null;
	const lines = block.text.split('\n');
	// An unclosed block runs to the end of the note.
	const closed = lines.length > 1 && /^\s*(`{3,}|~{3,})\s*$/.test(lines[lines.length - 1] ?? '');
	return { from: block.startLine + 1, to: closed ? block.endLine : block.endLine + 1 };
}

/** The note with a chart block's JSON replaced, or null when `findChartLines` finds no block. */
export function replaceChartBlock(note: string, source: string, next: string, line: number): string | null {
	const at = findChartLines(note, source, line);
	if (!at) return null;
	const lines = note.split(/\r\n?|\n/);
	lines.splice(at.from, at.to - at.from, ...next.split('\n'));
	return lines.join(note.includes('\r\n') ? '\r\n' : '\n');
}

/* ------------------------------------------------------------------ */
/* Values as a table                                                  */
/* ------------------------------------------------------------------ */

export interface ValueTable {
	columns: string[];
	rows: string[][];
}

function cellText(value: unknown): string {
	// Averages have long tails nobody reads.
	if (typeof value === 'number') return String(Number(Math.abs(value) >= 1 ? value.toFixed(4) : value.toPrecision(6)));
	return typeof value === 'string' || typeof value === 'boolean' ? String(value) : '';
}

/** The values a chart draws: a row per label, or per point for scatter and bubble charts. */
export function chartValues(data: ChartSpec['data'], type: ChartType, xName = 'x'): ValueTable {
	const labelOf = (i: number) => cellText(data.datasets[i]?.label) || `Series ${i + 1}`;
	if (type === 'scatter' || type === 'bubble') {
		const keys = type === 'bubble' ? ['x', 'y', 'r'] : ['x', 'y'];
		return {
			columns: ['Series', xName, ...keys.slice(1)],
			rows: data.datasets.flatMap((d, i) => d.data.map((p) => [labelOf(i), ...keys.map((k) => (isRecord(p) ? cellText(p[k]) : ''))])),
		};
	}
	const count = Math.max(data.labels?.length ?? 0, ...data.datasets.map((d) => d.data.length));
	return {
		columns: [xName === 'x' ? 'Label' : xName, ...data.datasets.map((_, i) => labelOf(i))],
		rows: Array.from({ length: count }, (_, r) => [
			cellText(data.labels?.[r]) || String(r + 1),
			...data.datasets.map((d) => {
				const v = d.data[r];
				return cellText(isRecord(v) ? v.y : v);
			}),
		]),
	};
}

export function markdownTable({ columns, rows }: ValueTable): string {
	const row = (cells: string[]) => `| ${cells.map((c) => c.replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ')).join(' | ')} |`;
	return [row(columns), row(columns.map((_, i) => (i === 0 ? '---' : '---:'))), ...rows.map(row)].join('\n');
}
