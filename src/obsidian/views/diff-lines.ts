import { FileDiff } from '../../core/types/changes';
import { canRenderDiff, RenderedDiffContext, renderSwitchableDiff } from './rendered-diff';

/**
 * Render one operation's diff. With a render context and before/after text,
 * it is shown rendered as Markdown with a Raw switch; otherwise as +/- lines.
 */
export function renderFileDiff(container: HTMLElement, file: FileDiff, ctx?: RenderedDiffContext): void {
	if (ctx && canRenderDiff(file)) {
		renderSwitchableDiff(container, file, ctx, (el) => renderLineDiff(el, file));
		return;
	}
	renderLineDiff(container, file);
}

/** One operation's diff hunks as +/- lines. */
function renderLineDiff(container: HTMLElement, file: FileDiff): void {
	const box = container.createDiv({ cls: 'antidian-diff-inline-box' });
	const line = (type: 'context' | 'added' | 'removed' | 'hunk-header', text: string) =>
		box.createDiv({ cls: `antidian-diff-line diff-${type}`, text });
	const linkingNote = (verb: string) => {
		if (!file.linkingNotes) return;
		const n = file.linkingNotes;
		line('context', `  ${n.toLocaleString()} ${n === 1 ? 'note links' : 'notes link'} to it; ${verb}`);
	};

	if (file.operationType === 'move') {
		line('hunk-header', 'Move');
		line('removed', `- ${file.path}`);
		line('added', `+ ${file.newPath ?? ''}`);
		linkingNote('Obsidian updates those links per your link settings');
		return;
	}
	if (file.operationType === 'delete' && file.hunks.length === 0) {
		line('hunk-header', 'Delete (moved to trash)');
		line('removed', `- ${file.path}`);
		linkingNote('those links become unresolved');
		return;
	}
	if (file.operationType === 'delete') linkingNote('those links become unresolved');

	if (file.hunks.length === 0) {
		box.createDiv({ cls: 'antidian-diff-line diff-context', text: 'No textual change' });
		return;
	}

	for (const hunk of file.hunks) {
		if (hunk.header) {
			box.createDiv({
				text: hunk.header,
				cls: 'antidian-diff-line diff-hunk-header',
			});
		}
		for (const line of hunk.lines) {
			const prefix =
				line.type === 'added' ? '+' : line.type === 'removed' ? '-' : ' ';
			box.createDiv({
				cls: `antidian-diff-line diff-${line.type}`,
				text: `${prefix} ${line.content}`,
			});
		}
	}
}
