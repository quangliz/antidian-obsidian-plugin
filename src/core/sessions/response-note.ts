/**
 * Pure helpers for turning an assistant response (or selection) into inserted
 * text or a clean standalone Markdown note. Zero Obsidian imports.
 */

import { localDateTime } from './export';

export interface ResponseNoteOptions {
	/** Optional creation timestamp; adds minimal `created` frontmatter when the content has none. */
	created?: Date;
	/** Optional session ID; adds `antidian-session` to frontmatter when the content has none. */
	sessionId?: string;
}

const MAX_TITLE_CHARS = 80;
const FALLBACK_TITLE = 'Agent response';

const YAML_FRONTMATTER_RE = /^---[ \t]*\n(?:[\s\S]*?\n)?(?:---|\.\.\.)[ \t]*(?:\n|$)/;
const SELECTION_HEADER_RE = /^(?:From \[\[[^\]\n]+\]\]|Selected text)(?: \(L\d+(?:-\d+)?\))?:$/;

function normalizeLineEndings(text: string): string {
	return text.replace(/\r\n?/g, '\n');
}

/** Strips common inline Markdown syntax so headings become clean filenames. */
function stripInlineMarkdown(text: string): string {
	return text
		.replace(/\[\[[^\]|]+\|([^\]]+)\]\]/g, '$1')
		.replace(/\[\[([^\]]+)\]\]/g, '$1')
		.replace(/!?\[([^\]]+)\]\([^)]*\)/g, '$1')
		.replace(/`([^`]+)`/g, '$1')
		.replace(/\*\*([^*]+)\*\*/g, '$1')
		.replace(/__([^_]+)__/g, '$1')
		.replace(/\*([^*]+)\*/g, '$1')
		.replace(/~~([^~]+)~~/g, '$1');
}

function stripControlChars(text: string): string {
	let out = '';
	for (let i = 0; i < text.length; i++) {
		const code = text.charCodeAt(i);
		out += code < 0x20 || code === 0x7f ? ' ' : text[i]!;
	}
	return out;
}

/**
 * Sanitizes raw text into a vault-safe note title (matching `conversationFileName`
 * rules: strips forbidden filename/link characters, collapses whitespace, strips
 * leading/trailing dots, and bounds length).
 */
export function sanitizeResponseTitle(raw: string): string {
	let clean = stripControlChars(stripInlineMarkdown(raw))
		.replace(/[\\/:*?"<>|#^[\]]/g, ' ')
		.replace(/\s+/g, ' ')
		.trim()
		.replace(/^\.+/, '')
		.replace(/\.+$/, '')
		.trim();
	if (clean.length > MAX_TITLE_CHARS) {
		clean = clean.slice(0, MAX_TITLE_CHARS).replace(/\.+$/, '').trimEnd();
	}
	return clean;
}

/** Returns true when normalized text begins with a complete YAML frontmatter block. */
export function hasYamlFrontmatter(text: string): boolean {
	return YAML_FRONTMATTER_RE.test(normalizeLineEndings(text).trimStart());
}

/** Extracts the first usable ATX H1 or H2 heading outside frontmatter and fenced code blocks. */
function findFirstHeadingTitle(markdown: string): string | null {
	let body = normalizeLineEndings(markdown).trimStart();
	const fm = YAML_FRONTMATTER_RE.exec(body);
	if (fm) {
		body = body.slice(fm[0].length);
	}

	let fenceChar: '`' | '~' | null = null;
	let fenceLength = 0;

	for (const line of body.split('\n')) {
		const trimmed = line.trimStart();
		if (fenceChar) {
			const closeMatch = new RegExp(`^${fenceChar}{${fenceLength},}[ \\t]*$`).exec(trimmed);
			if (closeMatch) {
				fenceChar = null;
				fenceLength = 0;
			}
			continue;
		}
		const openMatch = /^(`{3,}|~{3,})/.exec(trimmed);
		if (openMatch && line.length - trimmed.length <= 3) {
			fenceChar = openMatch[1]![0] as '`' | '~';
			fenceLength = openMatch[1]!.length;
			continue;
		}

		const headingMatch = /^#{1,2}[ \t]+(.+?)(?:[ \t]+#+[ \t]*)?$/.exec(line);
		if (headingMatch?.[1]) {
			const clean = sanitizeResponseTitle(headingMatch[1]);
			if (clean) return clean;
		}
	}

	return null;
}

/** Extracts a usable first line from the fallback user prompt, skipping attached selection blocks. */
function findPromptTitle(fallbackPrompt?: string): string | null {
	if (!fallbackPrompt) return null;
	const lines = normalizeLineEndings(fallbackPrompt).split('\n');

	// Skip leading selection blocks (`From [[Note]]:` / `Selected text:` + `> ...` lines).
	let i = 0;
	while (i < lines.length) {
		const line = lines[i] ?? '';
		if (!SELECTION_HEADER_RE.test(line)) break;
		let j = i + 1;
		while (j < lines.length && /^>(?: |$)/.test(lines[j] ?? '')) j++;
		if (j === i + 1) break;
		i = j;
		while (i < lines.length && lines[i] === '') i++;
	}

	const tryLines = (slice: string[]): string | null => {
		for (const rawLine of slice) {
			const line = rawLine.replace(/^>[ \t]?/, '').trim();
			if (!line) continue;
			const clean = sanitizeResponseTitle(line);
			if (clean) return clean;
		}
		return null;
	};

	return (
		tryLines(lines.slice(i)) ??
		(i > 0 ? tryLines(lines.slice(0, i).filter((line) => !SELECTION_HEADER_RE.test(line))) : null)
	);
}

/**
 * Derives a clean, sanitized note title (without `.md`) from the first H1/H2
 * heading in `markdown`, falling back to `fallbackPrompt`, then `'Agent response'`.
 */
export function deriveResponseTitle(markdown: string, fallbackPrompt?: string): string {
	return findFirstHeadingTitle(markdown) ?? findPromptTitle(fallbackPrompt) ?? FALLBACK_TITLE;
}

/**
 * Formats an assistant response into a clean standalone Markdown note.
 * Keeps output unobtrusive for unstructured vaults: adds minimal frontmatter
 * only when metadata options are provided and the content does not already
 * begin with YAML frontmatter.
 */
export function buildResponseNote(content: string, options: ResponseNoteOptions = {}): string {
	const body = normalizeLineEndings(content).trim();
	if (!body) return '';

	const sessionId = options.sessionId?.trim();
	const wantsMetadata = Boolean(options.created || sessionId);
	if (wantsMetadata && !hasYamlFrontmatter(body)) {
		const fm: string[] = ['---'];
		if (options.created) fm.push(`created: ${localDateTime(options.created)}`);
		if (sessionId) fm.push(`antidian-session: ${sessionId}`);
		fm.push('---');
		return `${fm.join('\n')}\n\n${body}\n`;
	}

	return `${body}\n`;
}

/**
 * Normalizes text for insertion at the active editor cursor without adding
 * unexpected surrounding newlines or whitespace.
 */
export function formatInsertion(text: string): string {
	return normalizeLineEndings(text).trim();
}
