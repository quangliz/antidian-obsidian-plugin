/**
 * Property and date filters for listing notes. Pure: the adapter supplies each
 * note's frontmatter and mtime.
 */

export type PropertyMatch = string | number | boolean;

export interface NoteFilter {
	/** Property → wanted value. A list property matches when one of its items does. */
	where?: Record<string, PropertyMatch>;
	/** Properties that must be present with a non-empty value. */
	hasProperties?: string[];
	/** Epoch ms; notes modified at or after this time. */
	modifiedAfter?: number;
	/** Epoch ms; notes modified before this time. */
	modifiedBefore?: number;
}

export interface NoteFilterInput {
	where?: unknown;
	hasProperties?: unknown;
	modifiedAfter?: unknown;
	modifiedBefore?: unknown;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
	typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Reads a date bound: `YYYY-MM-DD` (local midnight) or an ISO date-time.
 * Throws on anything else so the model hears about a typo instead of getting
 * an unfiltered list.
 */
export function parseDateBound(value: unknown, name: string): number | undefined {
	if (value === undefined || value === null || value === '') return undefined;
	if (typeof value !== 'string') throw new Error(`${name} must be a date string such as "2026-11-28".`);
	const text = value.trim();
	const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
	const ms = day
		? new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])).getTime()
		: /^\d{4}-\d{2}-\d{2}T/.test(text)
			? Date.parse(text)
			: NaN;
	if (Number.isNaN(ms)) {
		throw new Error(`${name} "${text}" is not a date; use YYYY-MM-DD or an ISO date-time.`);
	}
	return ms;
}

/** Validates model-supplied filter arguments, keeping only well-formed parts. */
export function parseNoteFilter(input: NoteFilterInput): NoteFilter {
	const filter: NoteFilter = {};
	if (isRecord(input.where)) {
		const where: Record<string, PropertyMatch> = {};
		for (const [key, value] of Object.entries(input.where)) {
			if (!key.trim()) continue;
			if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
				where[key] = value;
			}
		}
		if (Object.keys(where).length > 0) filter.where = where;
	}
	if (Array.isArray(input.hasProperties)) {
		const keys = input.hasProperties.filter(
			(k): k is string => typeof k === 'string' && k.trim().length > 0,
		);
		if (keys.length > 0) filter.hasProperties = keys;
	}
	const after = parseDateBound(input.modifiedAfter, 'modifiedAfter');
	const before = parseDateBound(input.modifiedBefore, 'modifiedBefore');
	if (after !== undefined) filter.modifiedAfter = after;
	if (before !== undefined) filter.modifiedBefore = before;
	return filter;
}

export function isEmptyNoteFilter(filter: NoteFilter): boolean {
	return (
		!filter.where &&
		!filter.hasProperties &&
		filter.modifiedAfter === undefined &&
		filter.modifiedBefore === undefined
	);
}

/** A property's value, matching the key exactly or else ignoring case. */
export function lookupProperty(
	frontmatter: Record<string, unknown> | undefined,
	key: string,
): unknown {
	if (!frontmatter) return undefined;
	if (key in frontmatter) return frontmatter[key];
	const lower = key.toLowerCase();
	const match = Object.keys(frontmatter).find((k) => k.toLowerCase() === lower);
	return match === undefined ? undefined : frontmatter[match];
}

const isEmptyValue = (v: unknown): boolean =>
	v === undefined ||
	v === null ||
	(typeof v === 'string' && v.trim() === '') ||
	(Array.isArray(v) && v.length === 0);

/** Compares as text, ignoring case; a link value `[[Note|Alias]]` compares as `Note`. */
function normalizeValue(v: unknown): string | undefined {
	if (typeof v === 'number' || typeof v === 'boolean') return String(v).toLowerCase();
	if (typeof v !== 'string') return undefined;
	const text = v.trim();
	const link = /^\[\[([^\]|#]+)(?:[#|][^\]]*)?\]\]$/.exec(text);
	return (link?.[1] ?? text).trim().toLowerCase();
}

function matchesValue(actual: unknown, wanted: PropertyMatch): boolean {
	if (Array.isArray(actual)) return actual.some((item) => matchesValue(item, wanted));
	const a = normalizeValue(actual);
	return a !== undefined && a === normalizeValue(wanted);
}

export function matchesNoteFilter(
	note: { frontmatter?: Record<string, unknown>; mtime: number },
	filter: NoteFilter,
): boolean {
	if (filter.modifiedAfter !== undefined && note.mtime < filter.modifiedAfter) return false;
	if (filter.modifiedBefore !== undefined && note.mtime >= filter.modifiedBefore) return false;
	for (const key of filter.hasProperties ?? []) {
		if (isEmptyValue(lookupProperty(note.frontmatter, key))) return false;
	}
	for (const [key, wanted] of Object.entries(filter.where ?? {})) {
		if (!matchesValue(lookupProperty(note.frontmatter, key), wanted)) return false;
	}
	return true;
}

/** The values of the properties a filter names, to show beside each listed note. */
export function filteredProperties(
	frontmatter: Record<string, unknown> | undefined,
	filter: NoteFilter,
): Record<string, unknown> | undefined {
	const keys = [...Object.keys(filter.where ?? {}), ...(filter.hasProperties ?? [])];
	const out: Record<string, unknown> = {};
	for (const key of keys) {
		const value = lookupProperty(frontmatter, key);
		if (value !== undefined) out[key] = value;
	}
	return Object.keys(out).length > 0 ? out : undefined;
}
