import { App, Component, setIcon } from 'obsidian';
import { computeLineDiff } from '../../core/transactions/diff';
import {
	BlockDiffEntry,
	computeBlockDiff,
	MarkdownBlock,
	mergeWordDiffMarkdown,
	tableCells,
	tableRowChanges,
} from '../../core/transactions/markdown-blocks';
import type { FileDiff } from '../../core/types/changes';
import { renderUntrustedMarkdown } from './untrusted-markdown';

/** What rendering a change as Markdown needs from the view. */
export interface RenderedDiffContext {
	app: App;
	/** Owns the rendered Markdown's children (embeds, Mermaid); unloaded with the view. */
	component: Component;
}

/**
 * Fenced languages drawn as Obsidian draws them. Any other fence, also one inside
 * a callout or list, is shown as plain code: a proposed change is not run through
 * code-block processors (such as `dataviewjs`) before it is approved.
 */
const RENDERED_FENCES = new Set(['mermaid', 'math']);

/** Blocks whose rendering cannot carry word marks: shown before / after, with the source change. */
const isVisual = (block: MarkdownBlock): boolean =>
	block.kind === 'math' ||
	block.kind === 'html' ||
	(block.kind === 'fence' && RENDERED_FENCES.has(block.lang ?? ''));

/** Blocks shown as source: code, properties, and comments (which render as nothing). */
const isCode = (block: MarkdownBlock): boolean =>
	(block.kind === 'fence' && !isVisual(block)) ||
	block.kind === 'frontmatter' ||
	block.kind === 'comment' ||
	block.kind === 'indented';

/** Elements that make a rendered block visible even without text. */
const VISIBLE_MEDIA = 'img, svg, video, audio, iframe, canvas, hr, input, table, .internal-embed, .math';

/** The view chosen last, for the next diff shown this session. */
let preferRaw = false;

/** True when the change can be shown rendered (it has before/after text). */
export function canRenderDiff(file: FileDiff): boolean {
	if (file.operationType === 'move' || file.hunks.length === 0) return false;
	if (!file.path.toLowerCase().endsWith('.md')) return false;
	return (file.fullOldContent ?? file.oldContent) !== '' || (file.fullNewContent ?? file.newContent) !== '';
}

/**
 * A Rendered / Raw segmented switch. Shows the view chosen last this session,
 * calls `onChange` with it now and on each click, and remembers the choice.
 */
export function createViewToggle(parent: HTMLElement, onChange: (raw: boolean) => void): void {
	const toggle = parent.createDiv({ cls: 'antidian-rdiff-toggle', attr: { role: 'group', 'aria-label': 'Diff view' } });
	const buttons = new Map<boolean, HTMLButtonElement>();
	const show = (raw: boolean) => {
		preferRaw = raw;
		for (const [isRaw, btn] of buttons) {
			btn.toggleClass('is-active', isRaw === raw);
			btn.setAttr('aria-pressed', String(isRaw === raw));
		}
		onChange(raw);
	};
	for (const [raw, text, icon] of [
		[false, 'Rendered', 'eye'],
		[true, 'Raw', 'code'],
	] as const) {
		const btn = toggle.createEl('button', { cls: 'antidian-rdiff-toggle-btn', attr: { type: 'button' } });
		setIcon(btn.createSpan({ cls: 'antidian-rdiff-toggle-icon' }), icon);
		btn.createSpan({ text });
		// Keep the editor from moving its cursor when the switch sits in a note.
		btn.addEventListener('mousedown', (e) => {
			e.preventDefault();
			e.stopPropagation();
		});
		btn.addEventListener('click', (e) => {
			e.preventDefault();
			e.stopPropagation();
			show(raw);
		});
		buttons.set(raw, btn);
	}
	show(preferRaw);
}

/**
 * Two lazily built panes under one switch: the rendered one is drawn the first
 * time it is shown, and so is the raw one.
 */
export function switchablePanes(
	body: HTMLElement,
	renderRendered: (el: HTMLElement) => void,
	renderRaw: (el: HTMLElement) => void,
): (raw: boolean) => void {
	let renderedEl: HTMLElement | null = null;
	let rawEl: HTMLElement | null = null;
	return (raw) => {
		if (raw && !rawEl) renderRaw((rawEl = body.createDiv()));
		if (!raw && !renderedEl) renderRendered((renderedEl = body.createDiv({ cls: 'antidian-rdiff-blocks' })));
		renderedEl?.toggle(!raw);
		rawEl?.toggle(raw);
	};
}

/**
 * A change with a Rendered / Raw switch: Rendered draws the changed blocks
 * (with a block of context each side) as Obsidian renders them; Raw is the
 * line diff from `renderRaw`.
 */
export function renderSwitchableDiff(
	container: HTMLElement,
	file: FileDiff,
	ctx: RenderedDiffContext,
	renderRaw: (el: HTMLElement) => void,
): void {
	const view = container.createDiv({ cls: 'antidian-rdiff' });
	const bar = view.createDiv({ cls: 'antidian-rdiff-bar' });
	bar.createSpan({ cls: 'antidian-rdiff-label', text: diffLabel(file) });
	const body = view.createDiv();
	createViewToggle(bar, switchablePanes(body, (el) => renderBlocks(el, file, ctx), renderRaw));
}

const OP_LABEL: Record<FileDiff['operationType'], string> = {
	create: 'New note',
	edit: 'Rewrite',
	append: 'Append',
	'patch-section': 'Section',
	'replace-block': 'Replace block',
	'update-frontmatter': 'Properties',
	move: 'Move',
	delete: 'Delete',
};

/** The change's label without the `@@ -a,b +c,d @@` range, which the Raw view keeps. */
function diffLabel(file: FileDiff): string {
	const header = (file.hunks[0]?.header ?? '').replace(/@@[^@]*@@/, '').trim();
	return header || OP_LABEL[file.operationType] || 'Changes';
}

function renderBlocks(el: HTMLElement, file: FileDiff, ctx: RenderedDiffContext): void {
	const entries = computeBlockDiff(file.fullOldContent ?? file.oldContent, file.fullNewContent ?? file.newContent);
	if (entries.length === 0) {
		el.createDiv({ cls: 'antidian-rdiff-empty', text: 'Only blank lines changed.' });
		return;
	}
	renderBlockEntries(el, entries, file.path, ctx);
}

/** Draws block diff entries (added, removed, changed, context, folded runs). */
export function renderBlockEntries(
	el: HTMLElement,
	entries: BlockDiffEntry[],
	sourcePath: string,
	ctx: RenderedDiffContext,
): void {
	for (const entry of entries) renderEntry(el, entry, sourcePath, ctx);
}

function renderEntry(el: HTMLElement, entry: BlockDiffEntry, sourcePath: string, ctx: RenderedDiffContext): void {
	switch (entry.type) {
		case 'skip':
			el.createDiv({
				cls: 'antidian-rdiff-skip',
				text: `${entry.count.toLocaleString()} unchanged ${entry.count === 1 ? 'block' : 'blocks'}`,
			});
			return;
		case 'same':
			renderBlock(el, entry.block, 'is-context', sourcePath, ctx);
			return;
		case 'added':
			renderBlock(el, entry.block, 'is-added', sourcePath, ctx);
			return;
		case 'removed':
			renderBlock(el, entry.block, 'is-removed', sourcePath, ctx);
			return;
		case 'changed':
			renderChanged(el, entry.before, entry.after, sourcePath, ctx);
	}
}

function renderChanged(
	el: HTMLElement,
	before: MarkdownBlock,
	after: MarkdownBlock,
	sourcePath: string,
	ctx: RenderedDiffContext,
): void {
	if (isCode(after)) {
		const box = el.createDiv({ cls: 'antidian-rdiff-block is-changed antidian-rdiff-code' });
		codeLabel(box, after);
		lineDiff(box, before.body ?? before.text, after.body ?? after.text);
		return;
	}

	if (isVisual(after)) {
		const pair = el.createDiv({ cls: 'antidian-rdiff-pair' });
		for (const [block, cls, label] of [
			[before, 'is-removed', 'Before'],
			[after, 'is-added', 'After'],
		] as const) {
			const cell = pair.createDiv({ cls: `antidian-rdiff-cell ${cls}` });
			cell.createDiv({ cls: 'antidian-rdiff-cell-label', text: label });
			markdown(cell.createDiv({ cls: 'antidian-rdiff-md' }), block.text, sourcePath, ctx);
		}
		const details = el.createEl('details', { cls: 'antidian-rdiff-source' });
		details.createEl('summary', { text: 'Source changes' });
		lineDiff(details, before.body ?? before.text, after.body ?? after.text);
		return;
	}

	const merged = mergeWordDiffMarkdown(before, after);
	if (merged !== null) {
		const box = el.createDiv({ cls: 'antidian-rdiff-block is-changed' });
		markdown(box.createDiv({ cls: 'antidian-rdiff-md' }), merged, sourcePath, ctx);
		return;
	}
	const rowMarks = tableRowChanges(before, after);
	if (rowMarks) {
		const box = el.createDiv({ cls: 'antidian-rdiff-block is-changed is-table' });
		const afterRows = after.text.split('\n').slice(2);
		markdown(box.createDiv({ cls: 'antidian-rdiff-md' }), after.text, sourcePath, ctx, (md) => {
			const rows = md.querySelectorAll('tbody tr');
			for (const i of rowMarks.added) rows[i]?.addClass('antidian-rdiff-row-added');
			for (const { row, beforeCells } of rowMarks.changed) {
				const tr = rows[row];
				if (!tr) continue;
				tr.addClass('antidian-rdiff-row-changed');
				const afterCells = tableCells(afterRows[row] ?? '');
				tr.querySelectorAll('td').forEach((td, c) => {
					const old = beforeCells[c] ?? '';
					if (old === (afterCells[c] ?? '')) return;
					// The old value, as text, before the rendered new one.
					if (old) td.prepend(createEl('del', { cls: 'antidian-rdiff-cell-old', text: old }), ' ');
					td.addClass('is-changed-cell');
				});
			}
		});
		return;
	}
	renderBlock(el, before, 'is-removed', sourcePath, ctx);
	renderBlock(el, after, 'is-added', sourcePath, ctx);
}

function renderBlock(
	el: HTMLElement,
	block: MarkdownBlock,
	cls: 'is-context' | 'is-added' | 'is-removed',
	sourcePath: string,
	ctx: RenderedDiffContext,
): void {
	const box = el.createDiv({ cls: `antidian-rdiff-block ${cls}` });
	if (isCode(block)) {
		box.addClass('antidian-rdiff-code');
		codeLabel(box, block);
		box.createEl('pre').createEl('code', { text: block.body ?? block.text });
		return;
	}
	markdown(box.createDiv({ cls: 'antidian-rdiff-md' }), block.text, sourcePath, ctx);
}

function codeLabel(box: HTMLElement, block: MarkdownBlock): void {
	const text =
		block.kind === 'frontmatter'
			? 'Properties'
			: block.kind === 'comment'
				? 'Comment (hidden when rendered)'
				: block.kind === 'indented'
					? 'Indented code'
					: (block.lang ?? 'code');
	box.createDiv({ cls: 'antidian-rdiff-code-label', text });
}

/** A +/- line diff of two texts. */
export function lineDiff(el: HTMLElement, before: string, after: string): void {
	const box = el.createDiv({ cls: 'antidian-rdiff-lines' });
	for (const line of computeLineDiff(before, after)) {
		const prefix = line.type === 'added' ? '+' : line.type === 'removed' ? '-' : ' ';
		box.createDiv({ cls: `antidian-diff-line diff-${line.type}`, text: `${prefix} ${line.content}` });
	}
}

/**
 * Renders one block. A block that renders to nothing visible (an empty HTML
 * element, a link reference definition) is shown as its source instead, so a
 * change is never hidden from review.
 */
function markdown(
	el: HTMLElement,
	text: string,
	sourcePath: string,
	ctx: RenderedDiffContext,
	onRendered?: (el: HTMLElement) => void,
): void {
	el.addClass('markdown-rendered');
	void renderUntrustedMarkdown(ctx.app, text, el, sourcePath, ctx.component, RENDERED_FENCES).then(() => {
		if (el.textContent?.trim() || el.querySelector(VISIBLE_MEDIA)) {
			onRendered?.(el);
			return;
		}
		el.empty();
		el.removeClass('markdown-rendered');
		el.addClass('antidian-rdiff-code');
		el.createDiv({ cls: 'antidian-rdiff-code-label', text: 'Nothing visible when rendered' });
		el.createEl('pre').createEl('code', { text });
	});
}
