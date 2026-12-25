import { isMap, isScalar, parseDocument, stringify } from 'yaml';
import type { BlockReplaceEdit } from '../types/changes';
import type { NoteHeading } from '../types/vault';

export const MAX_MULTI_BLOCK_EDITS = 25;

export interface HeadingSpan extends NoteHeading {
	startOffset: number;
	endOffset: number;
}

export type BlockReplaceResult =
	| { ok: true; content: string }
	| { ok: false; reason: 'empty_target' | 'not_found' | 'ambiguous'; matchCount: number };

export type MultiBlockReplaceErrorReason =
	| 'empty_edits'
	| 'too_many_edits'
	| 'invalid_edit'
	| 'empty_target'
	| 'not_found'
	| 'ambiguous'
	| 'overlap';

export type MultiBlockReplaceResult =
	| { ok: true; content: string }
	| {
			ok: false;
			reason: MultiBlockReplaceErrorReason;
			/** 1-based index of the edit that failed (when applicable). */
			editIndex?: number;
			/** 1-based index of the conflicting edit (for 'overlap'). */
			conflictEditIndex?: number;
			matchCount?: number;
			message: string;
	  };

export function normalizeHeadingText(heading: string): string {
	return heading.trim().toLowerCase().replace(/^#+\s*/, '');
}

/**
 * Extracts ATX markdown headings while ignoring YAML frontmatter and fenced code blocks.
 */
export function extractMarkdownHeadings(content: string): HeadingSpan[] {
	const headings: HeadingSpan[] = [];
	const lines = content.split('\n');
	let offset = 0;
	let inFence: string | null = null;
	let inFrontmatter = false;

	for (let i = 0; i < lines.length; i++) {
		const rawLine = lines[i] ?? '';
		const lineLen = rawLine.length;
		const trimmed = rawLine.trim();

		if (i === 0 && trimmed === '---') {
			inFrontmatter = true;
			offset += lineLen + 1;
			continue;
		}
		if (inFrontmatter) {
			if (trimmed === '---' || trimmed === '...') {
				inFrontmatter = false;
			}
			offset += lineLen + 1;
			continue;
		}

		const fenceMatch = trimmed.match(/^(`{3,}|~{3,})/);
		if (fenceMatch && fenceMatch[1]) {
			const marker = fenceMatch[1].charAt(0);
			if (!inFence) {
				inFence = marker;
			} else if (inFence === marker) {
				inFence = null;
			}
			offset += lineLen + 1;
			continue;
		}

		if (!inFence) {
			const hMatch = rawLine.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
			if (hMatch && hMatch[1] && hMatch[2]) {
				headings.push({
					level: hMatch[1].length,
					heading: hMatch[2].trim(),
					line: i,
					startOffset: offset,
					endOffset: content.length,
				});
			}
		}

		offset += lineLen + 1;
	}

	for (let i = 0; i < headings.length; i++) {
		const cur = headings[i]!;
		for (let j = i + 1; j < headings.length; j++) {
			const next = headings[j]!;
			if (next.level <= cur.level) {
				cur.endOffset = next.startOffset;
				break;
			}
		}
	}

	return headings;
}

/** Every heading with this text, ignoring case and level. */
export function findHeadingSpans(content: string, heading: string): HeadingSpan[] {
	const target = normalizeHeadingText(heading);
	if (!target) return [];
	return extractMarkdownHeadings(content).filter(
		(h) => normalizeHeadingText(h.heading) === target,
	);
}

export function findHeadingSpan(
	content: string,
	heading: string,
): HeadingSpan | null {
	return findHeadingSpans(content, heading)[0] ?? null;
}

export function extractSection(content: string, heading: string): string | null {
	const span = findHeadingSpan(content, heading);
	if (!span) return null;
	return content.slice(span.startOffset, span.endOffset).trim();
}

/**
 * Replaces what is under a heading. The heading line itself stays as it is,
 * whether or not `newContent` starts by repeating it.
 */
export function applySectionPatch(
	fullContent: string,
	heading: string,
	newContent: string,
): string {
	const span = findHeadingSpan(fullContent, heading);
	if (span) {
		const headingLine = fullContent.slice(span.startOffset).split('\n', 1)[0]!.trimEnd();
		const text = newContent.trim();
		const first = extractMarkdownHeadings(text)[0];
		const repeatsHeading =
			first?.line === 0 &&
			normalizeHeadingText(first.heading) === normalizeHeadingText(span.heading);
		const replacement = repeatsHeading
			? `${headingLine}${text.slice(text.split('\n', 1)[0]!.length)}\n\n`
			: `${headingLine}\n\n${text}\n\n`;

		const tail = fullContent.slice(span.endOffset).trimStart();
		if (!tail) {
			return `${fullContent.slice(0, span.startOffset)}${replacement.trimEnd()}\n`;
		}
		return `${fullContent.slice(0, span.startOffset)}${replacement}${tail}`;
	}

	const prefix = fullContent.endsWith('\n') ? fullContent : `${fullContent}\n`;
	return `${prefix}\n## ${heading}\n\n${newContent.trim()}\n`;
}

export function applyBlockReplace(
	content: string,
	oldText: string,
	newText: string,
): BlockReplaceResult {
	if (!oldText) {
		return { ok: false, reason: 'empty_target', matchCount: 0 };
	}

	let matchCount = 0;
	let searchFrom = 0;
	let firstIndex = -1;

	while (true) {
		const idx = content.indexOf(oldText, searchFrom);
		if (idx === -1) break;
		if (firstIndex === -1) firstIndex = idx;
		matchCount++;
		searchFrom = idx + oldText.length;
		if (matchCount > 1) break;
	}

	if (matchCount === 0) {
		return { ok: false, reason: 'not_found', matchCount: 0 };
	}
	if (matchCount > 1) {
		return { ok: false, reason: 'ambiguous', matchCount };
	}

	const updated =
		content.slice(0, firstIndex) +
		newText +
		content.slice(firstIndex + oldText.length);
	return { ok: true, content: updated };
}

/**
 * Applies multiple exact-text replacements atomically against the original `content`.
 * Every `oldText` is matched against `content` (not intermediate results), verified
 * to occur uniquely, checked for non-overlapping spans, and spliced end-to-start.
 */
export function applyMultiBlockReplace(
	content: string,
	edits: readonly BlockReplaceEdit[],
): MultiBlockReplaceResult {
	if (!Array.isArray(edits) || edits.length === 0) {
		return {
			ok: false,
			reason: 'empty_edits',
			message: 'edits must be a non-empty array of { oldText, newText } objects.',
		};
	}

	if (edits.length > MAX_MULTI_BLOCK_EDITS) {
		return {
			ok: false,
			reason: 'too_many_edits',
			message: `Too many edits (${edits.length}); maximum is ${MAX_MULTI_BLOCK_EDITS} per replace_block call.`,
		};
	}

	const spans: Array<{
		editIndex: number;
		start: number;
		end: number;
		newText: string;
	}> = [];

	for (let i = 0; i < edits.length; i++) {
		const editIndex = i + 1;
		const edit = edits[i] as unknown;
		if (
			!edit ||
			typeof edit !== 'object' ||
			Array.isArray(edit) ||
			typeof (edit as Record<string, unknown>).oldText !== 'string' ||
			typeof (edit as Record<string, unknown>).newText !== 'string'
		) {
			return {
				ok: false,
				reason: 'invalid_edit',
				editIndex,
				message: `Edit #${editIndex}: oldText and newText must be strings.`,
			};
		}

		const oldText = (edit as BlockReplaceEdit).oldText;
		const newText = (edit as BlockReplaceEdit).newText;
		if (!oldText) {
			return {
				ok: false,
				reason: 'empty_target',
				editIndex,
				matchCount: 0,
				message: `Edit #${editIndex}: oldText must not be empty.`,
			};
		}

		let matchCount = 0;
		let searchFrom = 0;
		let firstIndex = -1;

		while (true) {
			const idx = content.indexOf(oldText, searchFrom);
			if (idx === -1) break;
			if (firstIndex === -1) firstIndex = idx;
			matchCount++;
			searchFrom = idx + 1;
			if (matchCount > 1) break;
		}

		if (matchCount === 0) {
			return {
				ok: false,
				reason: 'not_found',
				editIndex,
				matchCount: 0,
				message: `Edit #${editIndex}: oldText was not found.`,
			};
		}
		if (matchCount > 1) {
			return {
				ok: false,
				reason: 'ambiguous',
				editIndex,
				matchCount,
				message: `Edit #${editIndex}: oldText matched multiple locations. Provide more surrounding context.`,
			};
		}

		spans.push({
			editIndex,
			start: firstIndex,
			end: firstIndex + oldText.length,
			newText,
		});
	}

	const sorted = [...spans].sort((a, b) => a.start - b.start || a.end - b.end);
	for (let k = 1; k < sorted.length; k++) {
		const prev = sorted[k - 1]!;
		const curr = sorted[k]!;
		if (curr.start < prev.end) {
			const first = Math.min(prev.editIndex, curr.editIndex);
			const second = Math.max(prev.editIndex, curr.editIndex);
			return {
				ok: false,
				reason: 'overlap',
				editIndex: second,
				conflictEditIndex: first,
				message: `Edit #${second} overlaps with Edit #${first}.`,
			};
		}
	}

	let updated = content;
	for (let k = sorted.length - 1; k >= 0; k--) {
		const span = sorted[k]!;
		updated =
			updated.slice(0, span.start) + span.newText + updated.slice(span.end);
	}

	return { ok: true, content: updated };
}

export function applyAppend(
	fullContent: string,
	addition: string,
	heading?: string,
): { ok: true; content: string } | { ok: false; reason: 'heading_not_found' | 'ambiguous' } {
	const cleanAddition = addition.trim();
	if (!heading) {
		if (!fullContent) {
			return { ok: true, content: `${cleanAddition}\n` };
		}
		const sep = fullContent.endsWith('\n\n')
			? ''
			: fullContent.endsWith('\n')
				? '\n'
				: '\n\n';
		return { ok: true, content: `${fullContent}${sep}${cleanAddition}\n` };
	}

	const spans = findHeadingSpans(fullContent, heading);
	const span = spans[0];
	if (!span) {
		return { ok: false, reason: 'heading_not_found' };
	}
	if (spans.length > 1) {
		return { ok: false, reason: 'ambiguous' };
	}

	const beforeEnd = fullContent.slice(0, span.endOffset).trimEnd();
	const afterEnd = fullContent.slice(span.endOffset).trimStart();
	if (!afterEnd) {
		return { ok: true, content: `${beforeEnd}\n\n${cleanAddition}\n` };
	}
	return {
		ok: true,
		content: `${beforeEnd}\n\n${cleanAddition}\n\n${afterEnd}`,
	};
}

interface ParsedFrontmatterBlock {
	hasFrontmatter: boolean;
	entries: { key: string; rawLines: string[] }[];
	body: string;
}

function parseFrontmatterBlock(content: string): ParsedFrontmatterBlock {
	const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
	if (!match) {
		// Handle empty frontmatter `---\n---`
		const emptyMatch = content.match(/^---\r?\n---(?:\r?\n|$)/);
		if (emptyMatch) {
			return {
				hasFrontmatter: true,
				entries: [],
				body: content.slice(emptyMatch[0].length),
			};
		}
		return { hasFrontmatter: false, entries: [], body: content };
	}

	const yamlBody = match[1] ?? '';
	const body = content.slice(match[0].length);
	const rawLines = yamlBody.split(/\r?\n/);
	const entries: { key: string; rawLines: string[] }[] = [];

	for (const line of rawLines) {
		const keyMatch = line.match(/^([A-Za-z0-9_-]+)\s*:/);
		if (keyMatch && keyMatch[1]) {
			entries.push({ key: keyMatch[1], rawLines: [line] });
		} else if (entries.length > 0) {
			entries[entries.length - 1]!.rawLines.push(line);
		}
	}

	return { hasFrontmatter: true, entries, body };
}

export function parseSimpleFrontmatter(
	content: string,
): Record<string, unknown> | undefined {
	const parsed = parseFrontmatterBlock(content);
	if (!parsed.hasFrontmatter) return undefined;

	const out: Record<string, unknown> = {};
	for (const entry of parsed.entries) {
		const firstLine = entry.rawLines[0] ?? '';
		const colonIdx = firstLine.indexOf(':');
		const inlineVal = firstLine.slice(colonIdx + 1).trim();

		if (entry.rawLines.length > 1 && !inlineVal) {
			const items: string[] = [];
			for (let i = 1; i < entry.rawLines.length; i++) {
				const sub = (entry.rawLines[i] ?? '').trim();
				if (sub.startsWith('- ')) {
					items.push(sub.slice(2).trim().replace(/^["']|["']$/g, ''));
				}
			}
			out[entry.key] = items;
		} else if (inlineVal.startsWith('[') && inlineVal.endsWith(']')) {
			const inner = inlineVal.slice(1, -1).trim();
			out[entry.key] = inner
				? inner
						.split(',')
						.map((s) => s.trim().replace(/^["']|["']$/g, ''))
						.filter(Boolean)
				: [];
		} else if (inlineVal === 'true') {
			out[entry.key] = true;
		} else if (inlineVal === 'false') {
			out[entry.key] = false;
		} else if (inlineVal === 'null' || inlineVal === '~') {
			out[entry.key] = null;
		} else if (inlineVal !== '' && !Number.isNaN(Number(inlineVal))) {
			out[entry.key] = Number(inlineVal);
		} else {
			out[entry.key] = inlineVal.replace(/^["']|["']$/g, '');
		}
	}

	return out;
}

/** The note's frontmatter cannot be edited without risking its other properties. */
export class FrontmatterError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'FrontmatterError';
	}
}

/** Group 1 is the YAML between the `---` lines, with its last line break. */
const FRONTMATTER_PATTERN = /^---\r?\n((?:[^\n]*\n)*?)---(?:\r?\n|$)/;

interface FrontmatterProperty {
	key: string;
	/** Offsets of the property's lines in the YAML, from the start of its first line. */
	start: number;
	end: number;
}

function findFrontmatterProperties(yaml: string): FrontmatterProperty[] {
	const doc = parseDocument(yaml, { uniqueKeys: false, prettyErrors: false });
	const problem = doc.errors[0];
	if (problem) throw new FrontmatterError(`not valid YAML (${problem.message})`);
	if (doc.contents === null) return [];
	if (!isMap(doc.contents) || doc.contents.flow) {
		throw new FrontmatterError('not a list of properties');
	}

	const properties: FrontmatterProperty[] = [];
	for (const { key, value } of doc.contents.items) {
		if (!isScalar(key)) continue;
		// Where the value ends, before any comment: mid-line, or after the line break of a list or text block.
		const valueEnd = (value ?? key).range[1];
		const lineBreak = yaml.indexOf('\n', valueEnd - 1);
		properties.push({
			// As written, so `2024` and `1.0` keep their spelling.
			key: key.source ?? String(key.value),
			start: yaml.lastIndexOf('\n', key.range[0] - 1) + 1,
			end: lineBreak === -1 ? yaml.length : lineBreak + 1,
		});
	}
	return properties;
}

/** Accented names can be stored composed or decomposed; both are the same property. */
const propertyName = (key: string): string => key.normalize('NFC');

/**
 * Sets and removes frontmatter properties. The lines of every other property,
 * comments, and the body stay exactly as they are. Throws a `FrontmatterError`
 * when the frontmatter cannot be read reliably.
 */
export function applyFrontmatterUpdate(
	content: string,
	set?: Record<string, unknown>,
	remove?: string[],
): string {
	const match = content.match(FRONTMATTER_PATTERN);
	const yaml = match?.[1] ?? '';
	const lineEnd = match?.[0].includes('\r\n') ? '\r\n' : '\n';
	const removed = new Set((remove ?? []).map((key) => propertyName(key.trim())).filter(Boolean));
	const pending = new Map<string, { key: string; value: unknown }>();
	for (const [key, value] of Object.entries(set ?? {})) {
		if (!removed.has(propertyName(key))) pending.set(propertyName(key), { key, value });
	}
	const format = (key: string, value: unknown): string =>
		stringify({ [key]: value ?? null }, { lineWidth: 0 }).replace(/\n/g, lineEnd);

	let next = '';
	let copied = 0;
	const written = new Set<string>();
	for (const property of findFrontmatterProperties(yaml)) {
		const name = propertyName(property.key);
		const update = pending.get(name);
		// A key listed twice is left with the new value only.
		if (!update && !removed.has(name) && !written.has(name)) continue;
		next += yaml.slice(copied, property.start);
		if (update) {
			next += format(property.key, update.value);
			pending.delete(name);
			written.add(name);
		}
		copied = property.end;
	}
	next += yaml.slice(copied);
	for (const { key, value } of pending.values()) next += format(key, value);
	// Unusual layouts, such as indented properties, can clash with the new lines.
	findFrontmatterProperties(next);

	if (!match) {
		if (!next) return content;
		const body = content.replace(/^\r?\n/, '');
		return body ? `---\n${next}---\n\n${body}` : `---\n${next}---\n`;
	}
	if (!next.trim()) return content.slice(match[0].length).replace(/^\r?\n/, '');
	const yamlStart = content.indexOf('\n') + 1;
	return content.slice(0, yamlStart) + next + content.slice(yamlStart + yaml.length);
}
