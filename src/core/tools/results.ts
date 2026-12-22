/**
 * Shapes read tool results for the model. Every result stays in the context
 * for the rest of the turn (and is sent again with each later model call), so
 * fields the model cannot use are left out: epoch-millisecond times (one token
 * per digit), names derivable from the path, ranking scores, and empty lists.
 * Pure, so it is unit-testable without Obsidian.
 */
import type { NoteHeading, NoteListItem, NoteOutline, SearchResult } from '../types/vault';

/** `YYYY-MM-DD` in local time, as the user reads dates. */
export function localDate(ms: number): string {
	const d = new Date(ms);
	const pad = (n: number) => String(n).padStart(2, '0');
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** A `list_notes` entry as the model sees it. */
export interface ListedNote {
	path: string;
	/** Last modified, `YYYY-MM-DD`. */
	modified?: string;
	tags?: string[];
	properties?: Record<string, unknown>;
}

export function toListedNote(item: NoteListItem): ListedNote {
	const listed: ListedNote = { path: item.path };
	if (Number.isFinite(item.mtime)) listed.modified = localDate(item.mtime);
	if (item.tags?.length) listed.tags = item.tags;
	if (item.properties && Object.keys(item.properties).length > 0) listed.properties = item.properties;
	return listed;
}

/** A heading as one Markdown-like line: `## Risks (line 18)`. */
export function formatHeading(h: NoteHeading): string {
	return `${'#'.repeat(Math.min(Math.max(h.level, 1), 6))} ${h.heading} (line ${h.line})`;
}

/** Reads a heading written by `formatHeading` (or the older object form) back. */
export function parseHeading(value: unknown): { heading: string; level: number } | null {
	if (typeof value === 'string') {
		const m = /^(#{1,6}) (.*?)(?: \(line \d+\))?$/.exec(value);
		return m ? { heading: m[2] ?? '', level: m[1]!.length } : null;
	}
	if (typeof value === 'object' && value !== null) {
		const h = value as Record<string, unknown>;
		if (typeof h.heading === 'string') {
			return { heading: h.heading, level: typeof h.level === 'number' ? h.level : 1 };
		}
	}
	return null;
}

/** A `get_note_outline` result as the model sees it. */
export type OutlineResult = WithoutEmptyLists<Omit<NoteOutline, 'headings' | 'mtime'>> & { headings: string[] };

export function compactOutline(outline: NoteOutline): OutlineResult {
	const { headings, mtime: _mtime, ...rest } = outline;
	const result: OutlineResult = { ...withoutEmptyLists(rest), headings: headings.map(formatHeading) };
	if (result.frontmatter && Object.keys(result.frontmatter).length === 0) delete result.frontmatter;
	return result;
}

export type SearchHit = Omit<SearchResult, 'score'>;

/** Results come best first, so the score itself tells the model nothing more. */
export function toSearchHit(result: SearchResult): SearchHit {
	const { score: _score, ...hit } = result;
	return hit;
}

/** `T` with its list fields optional: an empty list is left out. */
export type WithoutEmptyLists<T> = {
	[K in keyof T as T[K] extends readonly unknown[] ? never : K]: T[K];
} & {
	[K in keyof T as T[K] extends readonly unknown[] ? K : never]?: T[K];
};

/** The object without its empty-list fields (top level only). */
export function withoutEmptyLists<T extends object>(value: T): WithoutEmptyLists<T> {
	return Object.fromEntries(
		Object.entries(value).filter(([, v]) => !(Array.isArray(v) && v.length === 0)),
	) as WithoutEmptyLists<T>;
}
