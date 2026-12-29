import type { NoteHeading } from '../types/vault';

/**
 * Finds a note's headings where Obsidian finds them (pure, no Obsidian imports).
 *
 * Reading, patching, and appending to a section all cut the note with this one
 * parser, so an edit can never reach text that was not part of the section the
 * agent read. The rules below follow Obsidian's own parser, including where it
 * differs from CommonMark: a `---` underline makes a heading of one line of
 * text only, and `%%` and `$$` blocks hide what is inside them. Headings inside
 * quotes, callouts, and lists do not divide a note, so they are left out.
 */
export interface HeadingSpan extends NoteHeading {
	startOffset: number;
	/** Where the heading itself ends (after its underline, if any), before the line break. */
	headingEndOffset: number;
	/** Where its section ends: the next heading of the same or a higher level. */
	endOffset: number;
}

interface Line {
	text: string;
	start: number;
	/** Before the line break. */
	end: number;
}

const ATX = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/s;
const ATX_CLOSING = /(?:^|[ \t]+)#+[ \t]*$/;
const UNDERLINE = /^(?:-+|=+)$/;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const FENCE_OPEN = /^ {0,3}(?:(`{3,})[^`]*|(~{3,}).*)$/s;
const MATH_OPEN = /^ {0,3}(\${2,})[^$]*$/;
const COMMENT_OPEN = /^ {0,3}%%/;
const QUOTE = /^ {0,3}>/;
const FOOTNOTE = /^ {0,3}\[\^[^\]\s]+\]:/;
const LINK_DEFINITION = /^ {0,3}\[[^\]]+\]:[ \t]*\S+(?:[ \t]+(?:"[^"]*"|'[^']*'|\([^)]*\)))?[ \t]*$/;
const LINK_TITLE = /^[ \t]*(?:"[^"]*"|'[^']*'|\([^)]*\))[ \t]*$/;
const LIST_ITEM = /^( {0,3})([-*+]|(\d{1,9})[.)])(?:([ \t]+)(.*))?$/s;
const TABLE_DELIMITER = /^ {0,3}(?=[^|]*\|)\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;
const CODE = /^(?: {4}| {0,3}\t)/;

const HTML_BLOCK_TAGS =
	'address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|' +
	'fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|' +
	'menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|table|tbody|td|tfoot|th|thead|title|tr|track|ul';
/** HTML that runs to a closing mark, however many blank lines are in between. */
const HTML_TO_MARK: readonly [open: RegExp, close: RegExp][] = [
	[/^ {0,3}<(?:script|pre|style)(?:[ \t>]|$)/i, /<\/(?:script|pre|style)>/i],
	[/^ {0,3}<!--/, /-->/],
	[/^ {0,3}<\?/, /\?>/],
	[/^ {0,3}<!\[CDATA\[/, /\]\]>/],
	[/^ {0,3}<![a-z]/i, />/],
];
/** HTML that runs to an empty line. */
const HTML_BLOCK = new RegExp(`^ {0,3}</?(?:${HTML_BLOCK_TAGS})(?:[ \\t]|/?>|$)`, 'i');
const HTML_ATTRIBUTE = '[ \\t]+[a-z_:][\\w.:-]*(?:[ \\t]*=[ \\t]*(?:[^ \\t"\'=<>`]+|\'[^\']*\'|"[^"]*"))?';
/** Any other tag alone on its line; it cannot cut a paragraph short. */
const HTML_LONE_TAG = new RegExp(
	`^ {0,3}(?:<[a-z][a-z0-9-]*(?:${HTML_ATTRIBUTE})*[ \\t]*/?>|</[a-z][a-z0-9-]*[ \\t]*>)[ \\t]*$`,
	'i',
);

function splitLines(content: string): Line[] {
	const lines: Line[] = [];
	const breaks = /\r\n|\n|\r/g;
	let start = 0;
	for (let match = breaks.exec(content); match; match = breaks.exec(content)) {
		lines.push({ text: content.slice(start, match.index), start, end: match.index });
		start = match.index + match[0].length;
	}
	lines.push({ text: content.slice(start), start, end: content.length });
	return lines;
}

const isBlank = (line: string): boolean => /^[ \t]*$/.test(line);

/** The column of the first character after `prefix`, with tabs to every fourth column. */
function columnAfter(prefix: string): number {
	let column = 0;
	for (const char of prefix) column += char === '\t' ? 4 - (column % 4) : 1;
	return column;
}

/** The line after the frontmatter, or 0 if there is none (one left open is none). */
function skipFrontmatter(lines: readonly Line[]): number {
	if (lines[0]?.text !== '---') return 0;
	const end = lines.findIndex((line, i) => i > 0 && /^---[ \t]*$/.test(line.text));
	return end + 1;
}

/**
 * What the previous line leaves open:
 * - `none`: nothing, a new block starts here
 * - `paragraph`: text that goes on until a blank line or another block
 * - `quote`, `footnote`: a quote or footnote, which plain lines continue
 * - `list`: a list item, whose own lines are indented to `itemIndent`
 * - `table`: a table, which goes on while lines have a `|`
 */
type Open = 'none' | 'paragraph' | 'quote' | 'footnote' | 'list' | 'table';

/** Column where a list item's own text starts, or null if the line starts no item. */
function listItemIndent(line: string, open: Open): number | null {
	const match = LIST_ITEM.exec(line);
	if (!match) return null;
	const [, indent = '', marker = '', number, gap = '', text = ''] = match;
	// Text and quotes go on over a line that starts with a number other than 1.
	if ((open === 'paragraph' || open === 'quote' || open === 'footnote') && number !== undefined && Number(number) !== 1) return null;
	const markerEnd = columnAfter(indent + marker);
	const textStart = columnAfter(indent + marker + gap);
	return !text || textStart - markerEnd > 4 ? markerEnd + 1 : textStart;
}

export function extractMarkdownHeadings(content: string): HeadingSpan[] {
	const headings: HeadingSpan[] = [];
	const lines = splitLines(content);
	const first = lines[0];
	if (first?.text.startsWith('\uFEFF')) first.text = first.text.slice(1);

	let open: Open = 'none';
	let itemIndent = 0;
	/** The last line was blank, inside a list. */
	let afterBlank = false;

	const add = (level: number, heading: string, line: number, startOffset: number, headingEndOffset: number): void => {
		headings.push({ level, heading: heading.trim(), line, startOffset, headingEndOffset, endOffset: content.length });
	};
	/** The first line from `from` on that `closes` accepts, or the end of the note. */
	const findClose = (from: number, closes: (line: string) => boolean): number => {
		let at = from;
		while (at < lines.length && !closes(lines[at]!.text)) at++;
		return at;
	};

	let i = skipFrontmatter(lines);
	/** Text of line `i` still to be read, after a comment that ended on it. */
	let rest: Line | null = null;
	while (i < lines.length) {
		const line: Line = rest ?? lines[i]!;
		const text = line.text;
		rest = null;

		if (isBlank(text)) {
			// Obsidian takes a line with only a tab in it for more of the paragraph.
			if (open === 'list') afterBlank = true;
			else if (open !== 'paragraph' || !text.includes('\t')) open = 'none';
			i++;
			continue;
		}

		if (open === 'list') {
			const indent = columnAfter(/^[ \t]*/.exec(text)![0]);
			if (indent >= itemIndent) {
				afterBlank = false;
				i++;
				continue;
			}
			if (afterBlank) open = 'none';
			afterBlank = false;
		}

		const fence = FENCE_OPEN.exec(text);
		if (fence) {
			const marker = (fence[1] ?? fence[2])!;
			const close = new RegExp(`^ {0,3}${marker[0]}{${marker.length},}[ \\t]*$`);
			i = findClose(i + 1, (l) => close.test(l)) + 1;
			open = 'none';
			continue;
		}

		const comment = COMMENT_OPEN.exec(text);
		// A comment that ends on its own line is ordinary text, and so is one right after a footnote.
		if (comment && open !== 'footnote' && text.indexOf('%%', comment[0].length - 1) === -1) {
			i = findClose(i + 1, (l) => l.includes('%%'));
			open = 'none';
			const last = lines[i];
			if (last) {
				const after = last.text.indexOf('%%') + 2;
				rest = { text: last.text.slice(after), start: last.start + after, end: last.end };
			}
			continue;
		}

		const atx = ATX.exec(text);
		if (atx) {
			add(atx[1]!.length, (atx[2] ?? '').replace(ATX_CLOSING, ''), i, line.start, line.end);
			open = 'none';
			i++;
			continue;
		}

		if (RULE.test(text)) {
			open = 'none';
			i++;
			continue;
		}

		const item = listItemIndent(text, open);
		if (item !== null) {
			open = 'list';
			itemIndent = item;
			i++;
			continue;
		}

		// Text straight after a list item belongs to it.
		if (open === 'list') {
			i++;
			continue;
		}

		if (QUOTE.test(text)) {
			open = 'quote';
			i++;
			continue;
		}

		const isCode = CODE.test(text);
		if (isCode && open === 'none') {
			i++;
			continue;
		}

		const math = MATH_OPEN.exec(text);
		if (math) {
			const close = new RegExp(`^[^$]*\\\${${math[1]!.length},}[ \\t]*$`);
			i = findClose(i + 1, (l) => close.test(l)) + 1;
			open = 'none';
			continue;
		}

		const next = lines[i + 1];
		const isRow = open === 'table' && text.includes('|');
		const html = HTML_TO_MARK.find(([start]) => start.test(text));
		const startsBlock = open !== 'paragraph' || html !== undefined || HTML_BLOCK.test(text);
		if (startsBlock && !isRow && !isCode && !LIST_ITEM.test(text) && next && UNDERLINE.test(next.text)) {
			add(next.text[0] === '=' ? 1 : 2, text, i, line.start, next.end);
			open = 'none';
			i += 2;
			continue;
		}

		if (html) {
			i = findClose(i, (l) => html[1].test(l)) + 1;
			open = 'none';
			continue;
		}
		if (HTML_BLOCK.test(text) || (open === 'none' && HTML_LONE_TAG.test(text))) {
			i = findClose(i + 1, (l) => l === '');
			open = 'none';
			continue;
		}

		if (open === 'paragraph' || open === 'quote' || open === 'footnote' || isRow) {
			i++;
			continue;
		}
		if (FOOTNOTE.test(text)) {
			open = 'footnote';
			i++;
			continue;
		}
		if (LINK_DEFINITION.test(text)) {
			i += next && LINK_TITLE.test(next.text) ? 2 : 1;
			open = 'none';
			continue;
		}
		if (text.includes('|') && next && TABLE_DELIMITER.test(next.text)) {
			open = 'table';
			i += 2;
			continue;
		}
		open = 'paragraph';
		i++;
	}

	headings.forEach((heading, at) => {
		for (let j = at + 1; j < headings.length; j++) {
			const following = headings[j]!;
			if (following.level <= heading.level) {
				heading.endOffset = following.startOffset;
				break;
			}
		}
	});
	return headings;
}
