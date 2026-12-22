/** Finds the Markdown table a chart reads, and turns it into rows. Pure. */
import { splitMarkdownBlocks, tableCells, type MarkdownBlock } from '../transactions/markdown-blocks';
import type { ChartRow } from './rows';
import { plainText } from './values';

export interface ChartTable {
	columns: string[];
	rows: ChartRow[];
}

const DELIMITER_CELL = /^:?-+:?$/;
const BLOCK_ID_LINE = /^\s*\^([\w-]+)\s*$/;

/** The table in a block, also right below a line of text. */
function tableIn(block: MarkdownBlock | undefined, path: string): ChartTable | null {
	if (!block || (block.kind !== 'table' && block.kind !== 'paragraph')) return null;
	const lines = block.text.split('\n');
	for (let i = 0; i + 1 < lines.length; i++) {
		const header = lines[i] ?? '';
		const delimiter = lines[i + 1] ?? '';
		if (!header.includes('|') || !delimiter.includes('|')) continue;
		const names = tableCells(header);
		const marks = tableCells(delimiter);
		if (marks.length !== names.length || !marks.every((cell) => DELIMITER_CELL.test(cell))) continue;
		const columns = names.map(plainText);
		const lower = columns.map((name) => name.toLowerCase());
		const rows = lines
			.slice(i + 2)
			.map((text, row) => ({ text, line: block.startLine + i + 2 + row }))
			.filter(({ text }) => !BLOCK_ID_LINE.test(text))
			.map(({ text, line }): ChartRow => {
				const cells = tableCells(text).map(plainText);
				return {
					origin: { path, line },
					get(column) {
						const exact = columns.indexOf(column);
						return cells[exact >= 0 ? exact : lower.indexOf(column.toLowerCase())];
					},
				};
			});
		return { columns, rows };
	}
	return null;
}

/** Headings compare without case or the characters Obsidian drops from heading links. */
const headingKey = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * Finds a table in a note: the one with block ID `^id`, the first one under a
 * heading (up to the next heading of its level or higher), or the note's first.
 * `path` is where its rows say they come from.
 */
export function findChartTable(content: string, subpath?: string, path = ''): ChartTable | { error: string } {
	let blocks = splitMarkdownBlocks(content);

	if (subpath?.startsWith('^')) {
		const id = subpath.slice(1).toLowerCase();
		for (const [i, block] of blocks.entries()) {
			const lines = block.kind === 'table' || block.kind === 'paragraph' ? block.text.split('\n') : [];
			if (BLOCK_ID_LINE.exec(lines[lines.length - 1] ?? '')?.[1]?.toLowerCase() !== id) continue;
			// The ID is the table's last line, or stands alone below it.
			const table = tableIn(block, path) ?? (lines.length === 1 ? tableIn(blocks[i - 1], path) : null);
			if (table) return table;
		}
		return { error: `There is no table with the block ID "${subpath}".` };
	}
	if (subpath) {
		const wanted = headingKey(subpath.split('#').pop() ?? '');
		const level = (text: string) => /^\s*(#+)/.exec(text)?.[1]?.length ?? 0;
		const start = blocks.findIndex(
			(b) => b.kind === 'heading' && headingKey(b.text.replace(/^\s*#+/, '').replace(/\s#+\s*$/, '')) === wanted,
		);
		if (start < 0) return { error: `There is no heading "${subpath}".` };
		const top = level(blocks[start]?.text ?? '');
		const end = blocks.findIndex((b, i) => i > start && b.kind === 'heading' && level(b.text) <= top);
		blocks = blocks.slice(start + 1, end < 0 ? undefined : end);
	}
	for (const block of blocks) {
		const table = tableIn(block, path);
		if (table) return table;
	}
	return { error: subpath ? `There is no table under "${subpath}".` : 'The note has no table.' };
}
