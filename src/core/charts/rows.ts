/** Turns notes into chart rows, from properties and Dataview-style inline fields. Pure. */
import { isPathInFolder } from '../link-graph';
import { lookupProperty, matchesNoteFilter } from '../note-filter';
import { splitMarkdownBlocks } from '../transactions/markdown-blocks';
import { formatDay, localDay } from './dates';
import type { ChartQuery, NotesChartSource } from './source';

/** Where a value comes from, to open it from the chart. `line` is 0-based. */
export interface ChartOrigin {
	path: string;
	line?: number;
}

/** One note or table row. `get` gives undefined for a column it doesn't have. */
export interface ChartRow {
	get(column: string): unknown;
	origin: ChartOrigin;
}

export interface ChartNote {
	path: string;
	basename: string;
	/** Properties; with inline fields read, also the fields (see `withInlineFields`). */
	frontmatter?: Record<string, unknown>;
	tags: readonly string[];
	ctime: number;
	mtime: number;
}

export function noteMatchesSource(note: ChartNote, source: NotesChartSource): boolean {
	if (!isPathInFolder(note.path, source.folder)) return false;
	const { tag } = source;
	if (tag) {
		const tagged = note.tags.some((raw) => {
			const own = raw.replace(/^#/, '').toLowerCase();
			return own === tag || own.startsWith(`${tag}/`);
		});
		if (!tagged) return false;
	}
	return matchesNoteFilter(note, source.filter);
}

export function noteRow(note: ChartNote): ChartRow {
	return rowOf(note, note.frontmatter);
}

/** A row with the note's own facts and the given fields. */
function rowOf(note: ChartNote, fields: Record<string, unknown> | undefined, line?: number): ChartRow {
	return {
		origin: { path: note.path, ...(line === undefined ? {} : { line }) },
		get(column) {
			switch (column) {
				case 'file.name':
					return note.basename;
				case 'file.path':
					return note.path;
				case 'file.folder':
					return note.path.includes('/') ? note.path.slice(0, note.path.lastIndexOf('/')) : '/';
				case 'file.ctime':
					return formatDay(localDay(note.ctime));
				case 'file.mtime':
					return formatDay(localDay(note.mtime));
				default:
					return lookupProperty(fields, column);
			}
		},
	};
}

/* ------------------------------------------------------------------ */
/* Inline fields                                                      */
/* ------------------------------------------------------------------ */

export interface InlineFieldLine {
	line: number;
	fields: { key: string; value: string }[];
}

/** `key:: value` filling a line, also in a list item, task, or quote. */
const LINE_FIELD = /^\s*(?:>\s*)*(?:(?:[-*+]|\d+[.)])\s+(?:\[.\]\s+)?)?[*_]{0,3}([\p{L}\p{N}][\p{L}\p{N} _/-]*?)[*_]{0,3}\s*::\s*(.+)$/u;
/** `[key:: value]` or `(key:: value)` inside a line. */
const BRACKET_FIELD = /\[([^[\]():]+?)::\s*((?:\[\[[^\]]*\]\]|[^[\]])*)\]|\(([^[\]():]+?)::\s*((?:\([^()]*\)|[^()])*)\)/g;

/** Finds the inline fields in a note, skipping properties, code, math, and comments. */
export function parseInlineFields(content: string): InlineFieldLine[] {
	const out: InlineFieldLine[] = [];
	if (!content.includes('::')) return out;
	for (const block of splitMarkdownBlocks(content)) {
		if (['frontmatter', 'fence', 'math', 'comment', 'indented'].includes(block.kind)) continue;
		block.text.split('\n').forEach((raw, i) => {
			if (!raw.includes('::')) return;
			const text = raw.replace(/`[^`]*`/g, '');
			const fields = [...text.matchAll(BRACKET_FIELD)].map((m) => ({
				key: (m[1] ?? m[3] ?? '').trim(),
				value: (m[2] ?? m[4] ?? '').trim(),
			}));
			if (fields.length === 0) {
				const m = LINE_FIELD.exec(text);
				if (m) fields.push({ key: (m[1] ?? '').trim(), value: (m[2] ?? '').trim() });
			}
			const filled = fields.filter((f) => f.key && f.value);
			if (filled.length > 0) out.push({ line: block.startLine + i, fields: filled });
		});
	}
	return out;
}

/** The note with its fields beside its properties; a property wins over a field of the same name, repeated fields form a list. */
export function withInlineFields(note: ChartNote, lines: readonly InlineFieldLine[]): ChartNote {
	const values = new Map<string, { key: string; values: string[] }>();
	for (const { key, value } of lines.flatMap((l) => l.fields)) {
		if (lookupProperty(note.frontmatter, key) !== undefined) continue;
		const entry = values.get(key.toLowerCase());
		if (entry) entry.values.push(value);
		else values.set(key.toLowerCase(), { key, values: [value] });
	}
	const fields = Object.fromEntries([...values.values()].map((e) => [e.key, e.values.length === 1 ? e.values[0] : e.values]));
	return { ...note, frontmatter: { ...fields, ...note.frontmatter } };
}

/**
 * A note's rows when inline fields are read. A line holding both the label and
 * a value (`- [item:: Lunch] [cost:: 12]`) is a row of its own, so a log in
 * one note keeps its pairs; the other fields belong to the note's row.
 */
export function inlineFieldRows(note: ChartNote, lines: readonly InlineFieldLine[], query: ChartQuery): ChartRow[] {
	const has = (line: InlineFieldLine, column: string) => line.fields.some((f) => f.key.toLowerCase() === column.toLowerCase());
	const isRow = (line: InlineFieldLine) =>
		has(line, query.x) && query.y.some((s) => s.column !== undefined && has(line, s.column));
	const own = lines.filter(isRow);
	return [
		...own.map((line) => rowOf(note, Object.fromEntries(line.fields.map((f) => [f.key, f.value])), line.line)),
		noteRow(withInlineFields(note, lines.filter((line) => !isRow(line)))),
	];
}
