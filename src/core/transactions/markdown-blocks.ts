/**
 * Block-level Markdown diff for the rendered change view (pure, no Obsidian imports).
 *
 * A note is split into top-level blocks (frontmatter, fenced code, `$$` math,
 * headings, tables, lists, quotes, paragraphs, rules); the two versions are
 * diffed block by block, so the UI can render each block as Obsidian would and
 * mark what was added, removed, or changed.
 */

export type MarkdownBlockKind =
	| 'frontmatter'
	| 'fence'
	| 'math'
	| 'heading'
	| 'table'
	| 'list'
	| 'quote'
	| 'rule'
	| 'html'
	| 'comment'
	| 'indented'
	| 'paragraph';

export interface MarkdownBlock {
	kind: MarkdownBlockKind;
	/** The block's source, without the blank lines around it. */
	text: string;
	/** Fenced code: the first word of the info string (`mermaid`, `ts`), lowercased. */
	lang?: string;
	/** Fenced code and frontmatter: the source between the fences. */
	body?: string;
	/** 0-based first and last line of the block in the text it was split from. */
	startLine: number;
	endLine: number;
}

export type BlockDiffEntry =
	| { type: 'same'; block: MarkdownBlock; /** Last line of the block in the old text. */ oldEndLine?: number }
	| { type: 'added'; block: MarkdownBlock }
	| { type: 'removed'; block: MarkdownBlock }
	| { type: 'changed'; before: MarkdownBlock; after: MarkdownBlock }
	| { type: 'skip'; count: number };

/** Unchanged blocks shown around each change. */
export const DEFAULT_BLOCK_CONTEXT = 1;
/** Above this many LCS cells, the middle is shown as removed + added. */
const MAX_LCS_CELLS = 4_000_000;

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const HEADING = /^ {0,3}#{1,6}(\s|$)/;
const RULE = /^ {0,3}([-*_])( *\1){2,} *$/;
const LIST_ITEM = /^\s*([-*+]|\d{1,9}[.)])(\s|$)/;

const isBlank = (line: string): boolean => line.trim() === '';

const HTML_START = /^ {0,3}<\/?[a-zA-Z][\w-]*(\s|\/?>|$)/;

function kindOf(firstLine: string): MarkdownBlockKind {
	const trimmed = firstLine.trimStart();
	if (/^( {4}|\t)/.test(firstLine) && !LIST_ITEM.test(firstLine)) return 'indented';
	if (HTML_START.test(firstLine)) return 'html';
	if (trimmed.startsWith('|')) return 'table';
	if (trimmed.startsWith('>')) return 'quote';
	if (LIST_ITEM.test(firstLine)) return 'list';
	return 'paragraph';
}

const indentOf = (line: string): number => line.length - line.trimStart().length;

/**
 * A list as one block per top-level item (with its nested lines), so adding
 * or editing one item marks only that item.
 */
function splitListItems(lines: string[]): { lines: string[]; offset: number }[] {
	const base = indentOf(lines[0] ?? '');
	const items: { lines: string[]; offset: number }[] = [];
	lines.forEach((line, idx) => {
		const current = items[items.length - 1];
		if (!current || (LIST_ITEM.test(line) && indentOf(line) <= base)) items.push({ lines: [line], offset: idx });
		else current.lines.push(line);
	});
	return items;
}

/** Splits Markdown into top-level blocks (one per list item). Blank lines separate blocks and are dropped. */
export function splitMarkdownBlocks(text: string): MarkdownBlock[] {
	const lines = text.replace(/\r\n?/g, '\n').split('\n');
	const blocks: MarkdownBlock[] = [];
	let i = 0;

	if (lines[0]?.trim() === '---') {
		const end = lines.findIndex((l, idx) => idx > 0 && (l.trim() === '---' || l.trim() === '...'));
		if (end > 0) {
			blocks.push({
				kind: 'frontmatter',
				text: lines.slice(0, end + 1).join('\n'),
				body: lines.slice(1, end).join('\n'),
				startLine: 0,
				endLine: end,
			});
			i = end + 1;
		}
	}

	let para: string[] = [];
	let paraStart = 0;
	const flush = () => {
		if (para.length === 0) return;
		const kind = kindOf(para[0] ?? '');
		if (kind === 'list') {
			for (const item of splitListItems(para)) {
				const startLine = paraStart + item.offset;
				blocks.push({ kind, text: item.lines.join('\n'), startLine, endLine: startLine + item.lines.length - 1 });
			}
		} else {
			blocks.push({ kind, text: para.join('\n'), startLine: paraStart, endLine: paraStart + para.length - 1 });
		}
		para = [];
	};

	while (i < lines.length) {
		const line = lines[i] ?? '';
		if (isBlank(line)) {
			flush();
			i++;
			continue;
		}

		const fence = FENCE_OPEN.exec(line);
		if (fence && !(fence[1]?.startsWith('`') && fence[2]?.includes('`'))) {
			flush();
			const marker = fence[1] ?? '```';
			const close = new RegExp(`^ {0,3}${marker[0] === '`' ? '`' : '~'}{${marker.length},}\\s*$`);
			let end = i + 1;
			while (end < lines.length && !close.test(lines[end] ?? '')) end++;
			const closed = end < lines.length;
			const blockLines = lines.slice(i, closed ? end + 1 : end);
			blocks.push({
				kind: 'fence',
				text: blockLines.join('\n'),
				startLine: i,
				endLine: i + blockLines.length - 1,
				lang: (fence[2] ?? '').trim().split(/\s+/)[0]?.toLowerCase() || undefined,
				body: lines.slice(i + 1, end).join('\n'),
			});
			i = closed ? end + 1 : end;
			continue;
		}

		const trimmed = line.trim();
		const comment = trimmed.startsWith('%%') ? '%%' : trimmed.startsWith('<!--') ? '-->' : null;
		if (comment) {
			flush();
			const rest = comment === '%%' ? trimmed.slice(2) : trimmed.slice(4);
			let end = i;
			if (!rest.includes(comment)) {
				end = i + 1;
				while (end < lines.length && !(lines[end] ?? '').includes(comment)) end++;
				if (end >= lines.length) end = lines.length - 1;
			}
			blocks.push({ kind: 'comment', text: lines.slice(i, end + 1).join('\n'), startLine: i, endLine: end });
			i = end + 1;
			continue;
		}

		if (trimmed.startsWith('$$')) {
			flush();
			let end = i;
			const oneLine = trimmed.length > 4 && trimmed.endsWith('$$');
			if (!oneLine) {
				end = i + 1;
				while (end < lines.length && !(lines[end] ?? '').trim().endsWith('$$')) end++;
				if (end >= lines.length) end = lines.length - 1;
			}
			blocks.push({ kind: 'math', text: lines.slice(i, end + 1).join('\n'), startLine: i, endLine: end });
			i = end + 1;
			continue;
		}

		if (HEADING.test(line)) {
			flush();
			blocks.push({ kind: 'heading', text: line, startLine: i, endLine: i });
			i++;
			continue;
		}

		if (para.length === 0 && RULE.test(line)) {
			blocks.push({ kind: 'rule', text: line, startLine: i, endLine: i });
			i++;
			continue;
		}

		if (para.length === 0) paraStart = i;
		para.push(line);
		i++;
	}
	flush();
	return blocks;
}

const sameBlock = (a: MarkdownBlock, b: MarkdownBlock): boolean =>
	a.kind === b.kind && a.text.trimEnd() === b.text.trimEnd();

/** Pairs each run of removed + added blocks into `changed` entries where the kinds match. */
function pairChanges(removed: MarkdownBlock[], added: MarkdownBlock[], out: BlockDiffEntry[]): void {
	let r = 0;
	let a = 0;
	while (r < removed.length || a < added.length) {
		const before = removed[r];
		const after = added[a];
		if (before && after && before.kind === after.kind) {
			out.push({ type: 'changed', before, after });
			r++;
			a++;
		} else if (before && (!after || removed.length - r >= added.length - a)) {
			out.push({ type: 'removed', block: before });
			r++;
		} else if (after) {
			out.push({ type: 'added', block: after });
			a++;
		}
	}
}

/** Diffs two block lists (LCS on block text), pairing replaced blocks of the same kind. */
export function diffMarkdownBlocks(before: MarkdownBlock[], after: MarkdownBlock[]): BlockDiffEntry[] {
	let start = 0;
	while (start < before.length && start < after.length && sameBlock(before[start]!, after[start]!)) start++;
	let endB = before.length;
	let endA = after.length;
	while (endB > start && endA > start && sameBlock(before[endB - 1]!, after[endA - 1]!)) {
		endB--;
		endA--;
	}

	const out: BlockDiffEntry[] = before.slice(0, start).map((block) => ({ type: 'same', block, oldEndLine: block.endLine }));
	const midB = before.slice(start, endB);
	const midA = after.slice(start, endA);

	if (midB.length * midA.length > MAX_LCS_CELLS) {
		pairChanges(midB, midA, out);
	} else {
		const n = midB.length;
		const m = midA.length;
		const lcs: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
		for (let x = n - 1; x >= 0; x--) {
			for (let y = m - 1; y >= 0; y--) {
				lcs[x]![y] = sameBlock(midB[x]!, midA[y]!)
					? lcs[x + 1]![y + 1]! + 1
					: Math.max(lcs[x + 1]![y]!, lcs[x]![y + 1]!);
			}
		}
		let x = 0;
		let y = 0;
		let removed: MarkdownBlock[] = [];
		let added: MarkdownBlock[] = [];
		const flushRun = () => {
			pairChanges(removed, added, out);
			removed = [];
			added = [];
		};
		while (x < n || y < m) {
			if (x < n && y < m && sameBlock(midB[x]!, midA[y]!)) {
				flushRun();
				out.push({ type: 'same', block: midA[y]!, oldEndLine: midB[x]!.endLine });
				x++;
				y++;
			} else if (y < m && (x >= n || lcs[x]![y + 1]! >= lcs[x + 1]![y]!)) {
				added.push(midA[y]!);
				y++;
			} else {
				removed.push(midB[x]!);
				x++;
			}
		}
		flushRun();
	}

	after.slice(endA).forEach((block, k) => out.push({ type: 'same', block, oldEndLine: before[endB + k]?.endLine }));
	return out;
}

/**
 * Keeps `context` unchanged blocks around each change and folds the rest into
 * `skip` entries. Returns `[]` when nothing changed.
 */
export function collapseUnchangedBlocks(
	entries: BlockDiffEntry[],
	context = DEFAULT_BLOCK_CONTEXT,
): BlockDiffEntry[] {
	if (!entries.some((e) => e.type !== 'same' && e.type !== 'skip')) return [];
	const keep = entries.map((e) => e.type !== 'same');
	entries.forEach((e, idx) => {
		if (e.type === 'same') return;
		for (let d = 1; d <= context; d++) {
			if (idx - d >= 0) keep[idx - d] = true;
			if (idx + d < entries.length) keep[idx + d] = true;
		}
	});
	const out: BlockDiffEntry[] = [];
	let skipped = 0;
	entries.forEach((e, idx) => {
		if (keep[idx]) {
			if (skipped > 0) out.push({ type: 'skip', count: skipped });
			skipped = 0;
			out.push(e);
		} else {
			skipped++;
		}
	});
	if (skipped > 0) out.push({ type: 'skip', count: skipped });
	return out;
}

/** One run of changed blocks, as it replaces lines of the old text. */
export interface BlockChangeGroup {
	/** 0-based lines of the old text the group replaces, or `null` for a pure insertion. */
	fromLine: number | null;
	toLine: number | null;
	/** Pure insertion: the new blocks go after this 0-based old line (-1 = before the first). */
	afterLine: number;
	/** The group's added, removed, and changed blocks, in order. */
	entries: BlockDiffEntry[];
	/** The group's old and new source, for a line diff. */
	beforeText: string;
	afterText: string;
}

/** Runs of changed blocks between unchanged ones, with the old lines each run replaces. */
export function groupBlockChanges(beforeText: string, afterText: string): BlockChangeGroup[] {
	const entries = diffMarkdownBlocks(splitMarkdownBlocks(beforeText), splitMarkdownBlocks(afterText));
	const groups: BlockChangeGroup[] = [];
	let current: BlockChangeGroup | null = null;
	let lastOldLine = -1;
	const before: string[] = [];
	const after: string[] = [];
	const close = () => {
		if (!current) return;
		current.beforeText = before.join('\n\n');
		current.afterText = after.join('\n\n');
		groups.push(current);
		current = null;
		before.length = 0;
		after.length = 0;
	};
	const takeOld = (group: BlockChangeGroup, block: MarkdownBlock) => {
		group.fromLine ??= block.startLine;
		group.toLine = block.endLine;
		lastOldLine = block.endLine;
		before.push(block.text);
	};
	for (const entry of entries) {
		if (entry.type === 'same') {
			close();
			lastOldLine = entry.oldEndLine ?? lastOldLine;
			continue;
		}
		if (entry.type === 'skip') continue;
		current ??= { fromLine: null, toLine: null, afterLine: lastOldLine, entries: [], beforeText: '', afterText: '' };
		current.entries.push(entry);
		if (entry.type === 'removed') takeOld(current, entry.block);
		else if (entry.type === 'changed') {
			takeOld(current, entry.before);
			after.push(entry.after.text);
		} else after.push(entry.block.text);
	}
	close();
	return groups;
}

/** Block diff of two Markdown texts, folded to the changes and their context. */
export function computeBlockDiff(
	beforeText: string,
	afterText: string,
	context = DEFAULT_BLOCK_CONTEXT,
): BlockDiffEntry[] {
	return collapseUnchangedBlocks(
		diffMarkdownBlocks(splitMarkdownBlocks(beforeText), splitMarkdownBlocks(afterText)),
		context,
	);
}

/* ------------------------------------------------------------------ */
/* Word-level changes inside one block                                 */
/* ------------------------------------------------------------------ */

/** Markdown syntax that a `<del>`/`<ins>` wrapper could break. */
const SYNTAX_CHARS = /[[\]()*_`$<>|=\\~^{}#!]/;
/** Above this share of changed words, the block is shown as before/after instead. */
const MAX_CHANGED_WORD_SHARE = 0.5;
const INLINE_KINDS = new Set<MarkdownBlockKind>(['paragraph', 'heading', 'list', 'quote', 'table']);

interface Token {
	word: string;
	/** Whitespace before the word. */
	space: string;
}

function tokenize(text: string): Token[] {
	const tokens: Token[] = [];
	const re = /(\s*)(\S+)/g;
	let match: RegExpExecArray | null;
	while ((match = re.exec(text)) !== null) tokens.push({ space: match[1] ?? '', word: match[2] ?? '' });
	return tokens;
}

const atLineStart = (token: Token, index: number): boolean => index === 0 || token.space.includes('\n');

/**
 * One Markdown string with removed words in `<del>` and added words in `<ins>`,
 * for a block whose edit touches only plain words; `null` when the change is
 * structural (syntax characters, list markers, line starts outside a paragraph)
 * or rewrites most of the block, so it is better shown as before and after.
 */
export function mergeWordDiffMarkdown(before: MarkdownBlock, after: MarkdownBlock): string | null {
	if (before.kind !== after.kind || !INLINE_KINDS.has(after.kind)) return null;
	const a = tokenize(before.text);
	const b = tokenize(after.text);
	const n = a.length;
	const m = b.length;
	if (n === 0 || m === 0 || n * m > 250_000) return null;

	const lcs: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
	for (let x = n - 1; x >= 0; x--) {
		for (let y = m - 1; y >= 0; y--) {
			lcs[x]![y] = a[x]!.word === b[y]!.word ? lcs[x + 1]![y + 1]! + 1 : Math.max(lcs[x + 1]![y]!, lcs[x]![y + 1]!);
		}
	}

	const structural = (token: Token, index: number): boolean =>
		SYNTAX_CHARS.test(token.word) || (after.kind !== 'paragraph' && atLineStart(token, index));

	let out = '';
	let changed = 0;
	let x = 0;
	let y = 0;
	let pendingDel: string[] = [];
	let pendingIns: string[] = [];
	let runSpace = '';
	const flush = () => {
		if (pendingDel.length === 0 && pendingIns.length === 0) return;
		out += runSpace;
		if (pendingDel.length) out += `<del>${pendingDel.join(' ')}</del>`;
		if (pendingIns.length) out += `<ins>${pendingIns.join(' ')}</ins>`;
		pendingDel = [];
		pendingIns = [];
		runSpace = '';
	};
	while (x < n || y < m) {
		if (x < n && y < m && a[x]!.word === b[y]!.word) {
			flush();
			out += b[y]!.space + b[y]!.word;
			x++;
			y++;
			continue;
		}
		const takeAdded = y < m && (x >= n || lcs[x]![y + 1]! >= lcs[x + 1]![y]!);
		const token = takeAdded ? b[y]! : a[x]!;
		const index = takeAdded ? y : x;
		if (structural(token, index)) return null;
		if (pendingDel.length === 0 && pendingIns.length === 0) runSpace = token.space || (out ? ' ' : '');
		(takeAdded ? pendingIns : pendingDel).push(token.word);
		changed++;
		if (takeAdded) y++;
		else x++;
	}
	flush();
	// Removed + added words over the words of both versions: a rewrite is near 1.
	if (changed === 0 || changed / (n + m) > MAX_CHANGED_WORD_SHARE) return null;
	return out;
}

/* ------------------------------------------------------------------ */
/* Row-level changes inside one table                                  */
/* ------------------------------------------------------------------ */

/** Body rows of the new table (0-based) that were added or edited. */
export interface TableRowMarks {
	added: number[];
	/** Edited rows, with the cells' text before the edit. */
	changed: { row: number; beforeCells: string[] }[];
}

/** A table row's cells, trimmed, without the outer pipes. */
export function tableCells(row: string): string[] {
	const inner = row.trim().replace(/^\|/, '').replace(/\|$/, '');
	return inner.split(/(?<!\\)\|/).map((c) => c.trim());
}

/**
 * Which rows of the new table are new or edited, when the header is unchanged
 * and no row was only removed; `null` otherwise (shown as before and after).
 */
export function tableRowChanges(before: MarkdownBlock, after: MarkdownBlock): TableRowMarks | null {
	if (before.kind !== 'table' || after.kind !== 'table') return null;
	const rows = (block: MarkdownBlock) => block.text.split('\n').map((l) => l.trim());
	const a = rows(before);
	const b = rows(after);
	if (a.length < 2 || b.length < 2 || a[0] !== b[0] || a[1] !== b[1]) return null;
	const bodyA = a.slice(2);
	const bodyB = b.slice(2);
	const n = bodyA.length;
	const m = bodyB.length;
	const lcs: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
	for (let x = n - 1; x >= 0; x--) {
		for (let y = m - 1; y >= 0; y--) {
			lcs[x]![y] = bodyA[x] === bodyB[y] ? lcs[x + 1]![y + 1]! + 1 : Math.max(lcs[x + 1]![y]!, lcs[x]![y + 1]!);
		}
	}
	const marks: TableRowMarks = { added: [], changed: [] };
	let x = 0;
	let y = 0;
	let removedRun: string[] = [];
	let addedRun: number[] = [];
	const flush = (): boolean => {
		if (removedRun.length > addedRun.length) return false;
		removedRun.forEach((row, k) => marks.changed.push({ row: addedRun[k]!, beforeCells: tableCells(row) }));
		marks.added.push(...addedRun.slice(removedRun.length));
		removedRun = [];
		addedRun = [];
		return true;
	};
	while (x < n || y < m) {
		if (x < n && y < m && bodyA[x] === bodyB[y]) {
			if (!flush()) return null;
			x++;
			y++;
		} else if (y < m && (x >= n || lcs[x]![y + 1]! >= lcs[x + 1]![y]!)) {
			addedRun.push(y++);
		} else {
			removedRun.push(bodyA[x]!);
			x++;
		}
	}
	if (!flush()) return null;
	return marks.added.length || marks.changed.length ? marks : null;
}
