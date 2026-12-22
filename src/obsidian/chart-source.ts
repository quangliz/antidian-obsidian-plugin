import { type App, TFile } from 'obsidian';
import { buildChartData, type ChartDataResult } from '../core/charts/build';
import { localDay } from '../core/charts/dates';
import {
	type ChartNote,
	type ChartRow,
	type InlineFieldLine,
	inlineFieldRows,
	noteMatchesSource,
	noteRow,
	parseInlineFields,
	withInlineFields,
} from '../core/charts/rows';
import { FILE_COLUMNS, type NotesChartSource, parseChartSource, type TableChartSource } from '../core/charts/source';
import { type LiveChartSpec, MAX_CHART_POINTS } from '../core/charts/spec';
import { type ChartTable, findChartTable } from '../core/charts/table';
import { columnNumberReader, isEmptyValue } from '../core/charts/values';
import { isPathInFolder } from '../core/link-graph';
import { extractNoteTags } from '../core/vault-overview';

/** Notes read at the same time for their inline fields. */
const READ_BATCH = 50;

/** Inline fields already read, until the note changes. */
const fieldCache = new WeakMap<TFile, { mtime: number; lines: InlineFieldLine[] }>();

/** The note a chart's table is in. Links resolve like in the note the chart is in. */
function tableFile(app: App, source: TableChartSource, sourcePath: string): TFile | null {
	if (source.note) return app.metadataCache.getFirstLinkpathDest(source.note, sourcePath);
	const own = app.vault.getAbstractFileByPath(sourcePath);
	return own instanceof TFile ? own : null;
}

function chartNote(app: App, file: TFile): ChartNote {
	const cache = app.metadataCache.getFileCache(file);
	const frontmatter: Record<string, unknown> | undefined = cache?.frontmatter;
	return {
		path: file.path,
		basename: file.basename,
		frontmatter,
		tags: extractNoteTags(cache?.tags?.map((t) => t.tag), frontmatter),
		ctime: file.stat.ctime,
		mtime: file.stat.mtime,
	};
}

async function inlineFieldsOf(app: App, file: TFile): Promise<InlineFieldLine[]> {
	const { mtime } = file.stat;
	const cached = fieldCache.get(file);
	if (cached?.mtime === mtime) return cached.lines;
	const lines = parseInlineFields(await app.vault.cachedRead(file));
	fieldCache.set(file, { mtime, lines });
	return lines;
}

/** The notes a source picks, with their inline fields when it asks for them. */
async function loadNotes(app: App, source: NotesChartSource): Promise<{ note: ChartNote; lines: InlineFieldLine[] }[]> {
	const { modifiedAfter, modifiedBefore } = source.filter;
	// Property filters also see inline fields, so they wait until those are read.
	const before = source.inlineFields ? { ...source, filter: { modifiedAfter, modifiedBefore } } : source;
	const picked = app.vault
		.getMarkdownFiles()
		.filter((file) => isPathInFolder(file.path, source.folder))
		.map((file) => ({ file, note: chartNote(app, file) }))
		.filter(({ note }) => noteMatchesSource(note, before));
	if (!source.inlineFields) return picked.map(({ note }) => ({ note, lines: [] }));
	const out: { note: ChartNote; lines: InlineFieldLine[] }[] = [];
	for (let i = 0; i < picked.length; i += READ_BATCH) {
		const batch = picked.slice(i, i + READ_BATCH);
		out.push(...(await Promise.all(batch.map(async ({ file, note }) => ({ note, lines: await inlineFieldsOf(app, file) })))));
	}
	return out.filter(({ note, lines }) => noteMatchesSource(withInlineFields(note, lines), source));
}

async function loadTable(app: App, source: TableChartSource, sourcePath: string): Promise<ChartTable | { error: string }> {
	const file = tableFile(app, source, sourcePath);
	if (!file) return { error: source.note ? `The note "${source.note}" was not found.` : '"table" must name the note it is in.' };
	const table = findChartTable(await app.vault.cachedRead(file), source.subpath, file.path);
	return 'error' in table ? { error: `${table.error} (${file.path})` } : table;
}

/** Reads a live chart's values from the vault. Read-only, and nothing goes to the model. */
export async function loadChartData(app: App, spec: LiveChartSpec, sourcePath: string): Promise<ChartDataResult> {
	const { query } = spec;
	const { source } = query;
	let rows: ChartRow[];
	if (source.kind === 'notes') {
		const notes = await loadNotes(app, source);
		if (notes.length === 0) return { ok: false, error: 'No notes match its "source".' };
		rows = notes.flatMap(({ note, lines }) => (source.inlineFields ? inlineFieldRows(note, lines, query) : [noteRow(note)]));
	} else {
		const table = await loadTable(app, source, sourcePath);
		if ('error' in table) return { ok: false, error: table.error };
		const names = new Set(table.columns.map((c) => c.toLowerCase()));
		const missing = [query.x, ...query.y.map((s) => s.column ?? query.x)].find((name) => !names.has(name.toLowerCase()));
		if (missing !== undefined) {
			return { ok: false, error: `The table has no column "${missing}". Its columns: ${table.columns.join(', ')}.` };
		}
		rows = table.rows;
	}
	return buildChartData(query, rows, { chartType: spec.type, maxPoints: MAX_CHART_POINTS, today: localDay(Date.now()) });
}

/** Whether a changed note can change the chart. */
export function chartReadsFile(app: App, spec: LiveChartSpec, sourcePath: string, path: string): boolean {
	const { source } = spec.query;
	if (source.kind === 'notes') return isPathInFolder(path, source.folder);
	const file = tableFile(app, source, sourcePath);
	return !file || file.path === path;
}

export interface ChartColumn {
	name: string;
	/** Has a value that reads as a number. */
	numeric: boolean;
}

/** The columns a source offers, most used first, for the chart form. */
export async function chartColumns(app: App, rawSource: unknown, sourcePath: string): Promise<ChartColumn[]> {
	const source = parseChartSource(rawSource);
	if (typeof source === 'string') return [];
	const isNumeric = (values: unknown[]) => {
		const read = columnNumberReader(values);
		return values.flat().some((v) => !isEmptyValue(v) && read(v) !== null);
	};
	if (source.kind === 'table') {
		const table = await loadTable(app, source, sourcePath);
		if ('error' in table) return [];
		return table.columns.filter(Boolean).map((name) => ({ name, numeric: isNumeric(table.rows.map((row) => row.get(name))) }));
	}
	const values = new Map<string, unknown[]>();
	for (const { note, lines } of await loadNotes(app, source)) {
		for (const [key, value] of Object.entries(withInlineFields(note, lines).frontmatter ?? {})) {
			if (isEmptyValue(value)) continue;
			const list = values.get(key);
			if (list) list.push(value);
			else values.set(key, [value]);
		}
	}
	return [
		...FILE_COLUMNS.map((name) => ({ name, numeric: false })),
		...[...values].sort((a, b) => b[1].length - a[1].length).map(([name, list]) => ({ name, numeric: isNumeric(list) })),
	];
}
