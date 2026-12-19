import { App, Notice, setIcon, TFile } from 'obsidian';
import type {
	ChangeHistoryEntry,
	ChangeHistoryOperation,
	ChangeSetApplicator,
} from '../../core/transactions';
import type { ChangeOperationType } from '../../core/types/changes';
import { confirmAction } from './confirm-action';
import { bindNoteLink } from './note-link';
import { AntidianModal, createBadge, createButton, createIconButton, renderDiffStat, type Tone } from './ui';

const VERBS: Record<ChangeOperationType, string> = {
	create: 'Created',
	edit: 'Rewrote',
	'patch-section': 'Edited',
	'replace-block': 'Edited',
	append: 'Appended to',
	'update-frontmatter': 'Updated properties of',
	move: 'Moved',
	delete: 'Deleted',
};

const OP_ICON: Record<ChangeOperationType, { icon: string; tone: Tone }> = {
	create: { icon: 'file-plus', tone: 'success' },
	edit: { icon: 'file-pen', tone: 'accent' },
	'patch-section': { icon: 'file-pen', tone: 'accent' },
	'replace-block': { icon: 'file-pen', tone: 'accent' },
	append: { icon: 'list-plus', tone: 'accent' },
	'update-frontmatter': { icon: 'list', tone: 'accent' },
	move: { icon: 'folder-input', tone: 'warning' },
	delete: { icon: 'trash-2', tone: 'danger' },
};

const formatTime = (ms: number): string =>
	new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

const formatClock = (ms: number): string =>
	new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

/** "Today", "Yesterday", or the date, for grouping. */
function dayLabel(ms: number, now = Date.now()): string {
	const day = (t: number) => new Date(t).toDateString();
	if (day(ms) === day(now)) return 'Today';
	if (day(ms) === day(now - 86_400_000)) return 'Yesterday';
	return new Date(ms).toLocaleDateString(undefined, { dateStyle: 'medium' });
}

/** Folder and file name of a vault path, without the `.md` extension. */
function splitPath(path: string): { folder: string; name: string } {
	const slash = path.lastIndexOf('/');
	const file = path.slice(slash + 1);
	return { folder: slash > 0 ? path.slice(0, slash) : '', name: file.replace(/\.md$/i, '') };
}

/** Lists the agent's applied changes (kept across restarts), each with Undo. */
export class ChangeHistoryModal extends AntidianModal {
	private applicator: ChangeSetApplicator;
	private unsubscribe?: () => void;
	private busy = new Set<string>();

	constructor(app: App, applicator: ChangeSetApplicator) {
		super(app, { icon: 'history', title: 'Agent changes', cls: 'antidian-history-modal' });
		this.applicator = applicator;
	}

	onOpen(): void {
		this.buildFrame();
		const history = this.applicator.history;
		this.unsubscribe = history.onChange(() => this.render());
		this.render();
		void history.load().then(() => this.render());
	}

	onClose(): void {
		this.unsubscribe?.();
		super.onClose();
	}

	private render(): void {
		const { bodyEl, footerEl } = this;
		bodyEl.empty();
		footerEl.empty();
		const entries = this.applicator.history.list();
		const undoable = entries.filter((e) => e.status === 'applied' && e.snapshot).length;
		this.setSubtitle(
			entries.length === 0
				? undefined
				: `${entries.length} change${entries.length === 1 ? '' : 's'} · ${undoable} can be undone, even after a restart`,
		);
		if (entries.length === 0) {
			const empty = bodyEl.createDiv({ cls: 'antidian-history-empty' });
			setIcon(empty.createDiv({ cls: 'antidian-history-empty-icon' }), 'history');
			empty.createDiv({ cls: 'antidian-history-empty-title', text: 'No changes by the agent yet' });
			empty.createDiv({
				text: 'Applied changes show up here and can be undone, even after Obsidian restarts.',
			});
			return;
		}

		const list = bodyEl.createDiv({ cls: 'antidian-history-list' });
		let lastDay = '';
		for (const entry of entries) {
			const day = dayLabel(entry.appliedAt);
			if (day !== lastDay) {
				list.createDiv({ cls: 'antidian-history-day', text: day });
				lastDay = day;
			}
			this.renderEntry(list, entry);
		}

		footerEl.createDiv({
			cls: 'antidian-modal-footer-note',
			text: 'Copies of the notes from before each change are kept in the plugin folder.',
		});
		createButton(footerEl, {
			text: 'Clear history',
			icon: 'trash-2',
			onClick: () =>
				void confirmAction(this.app, {
					title: 'Clear the change history?',
					message: 'Changes made so far can no longer be undone. Your notes stay as they are.',
					cta: 'Clear',
					icon: 'trash-2',
				}).then((confirmed) => {
					if (confirmed) this.applicator.history.clear();
				}),
		});
	}

	private renderEntry(list: HTMLElement, entry: ChangeHistoryEntry): void {
		const row = list.createDiv({ cls: 'antidian-history-row' });
		row.toggleClass('is-undone', entry.status === 'undone');
		const first = entry.operations[0];
		const look = first ? OP_ICON[first.type] : { icon: 'file', tone: 'neutral' as Tone };
		setIcon(row.createDiv({ cls: `antidian-history-icon is-${look.tone}` }), look.icon);

		const body = row.createDiv({ cls: 'antidian-history-body' });
		for (const op of entry.operations) this.renderOperation(body, op);

		const metaEl = body.createDiv({ cls: 'antidian-history-meta' });
		const time = metaEl.createSpan({ text: formatClock(entry.appliedAt) });
		time.setAttr('title', formatTime(entry.appliedAt));
		renderDiffStat(metaEl, entry.diffSummary?.added, entry.diffSummary?.removed);
		if (entry.status === 'undone') {
			createBadge(metaEl, entry.undoneAt ? `Undone ${formatClock(entry.undoneAt)}` : 'Undone', 'neutral', 'undo');
		} else if (!entry.snapshot) {
			createBadge(metaEl, 'Too old to undo', 'neutral');
		}

		const actions = row.createDiv({ cls: 'antidian-history-actions' });
		const busy = this.busy.has(entry.changeSetId);
		if (entry.status === 'undone' && entry.redoSnapshot) {
			createIconButton(actions, {
				icon: 'redo',
				label: 'Redo this change',
				disabled: busy,
				onClick: () => void this.redo(entry),
			});
		} else if (entry.status === 'applied' && entry.snapshot) {
			createIconButton(actions, {
				icon: 'undo',
				label: 'Undo this change',
				disabled: busy,
				onClick: () => void this.undo(entry),
			});
		}
	}

	private renderOperation(parent: HTMLElement, op: ChangeHistoryOperation): void {
		const line = parent.createDiv({ cls: 'antidian-history-op' });
		line.createSpan({ cls: 'antidian-history-verb', text: VERBS[op.type] });
		if (op.type === 'move' && op.newPath) {
			this.renderPath(line, op.path, false);
			line.createSpan({ cls: 'antidian-history-arrow', text: '→' });
			this.renderPath(line, op.newPath);
		} else {
			this.renderPath(line, op.path);
		}
	}

	/** A note name with its folder, linked when the file is still there. */
	private renderPath(parent: HTMLElement, path: string, link = true): void {
		const { folder, name } = splitPath(path);
		const el = parent.createSpan({ cls: 'antidian-history-path' });
		el.createSpan({ cls: 'antidian-history-name', text: name });
		if (folder) el.createSpan({ cls: 'antidian-history-folder', text: folder });
		el.setAttr('title', path);
		if (!link || !(this.app.vault.getAbstractFileByPath(path) instanceof TFile)) return;
		el.addClass('is-link');
		bindNoteLink(this.app, el, { path });
		el.addEventListener('click', () => this.close());
	}

	private async undo(entry: ChangeHistoryEntry): Promise<void> {
		const check = await this.applicator.inspectRollback(entry.changeSetId);
		const hasConflicts = check.conflicts.length > 0;
		const confirmed = await confirmAction(this.app, {
			title: hasConflicts ? 'Undo with newer edits?' : 'Undo this change?',
			message: hasConflicts
				? check.conflicts.length === 1
					? 'This file changed after the agent edited it. Undoing will overwrite those newer changes.'
					: `${check.conflicts.length} files changed after the agent edited them. Undoing will overwrite those newer changes.`
				: 'This restores the affected files to how they were before this change. No newer edits were detected.',
			details: hasConflicts ? check.conflicts.map((c) => c.message) : undefined,
			cta: hasConflicts ? 'Undo anyway' : 'Undo',
			tone: hasConflicts ? 'danger' : 'primary',
			icon: hasConflicts ? undefined : 'undo',
		});
		if (!confirmed) return;
		this.busy.add(entry.changeSetId);
		this.render();
		try {
			const result = await this.applicator.rollback(entry.changeSetId, {
				force: hasConflicts,
			});
			if (result.success) {
				new Notice('Change undone.');
			} else if (result.conflicts && result.conflicts.length > 0) {
				new Notice(
					`Undo blocked: ${result.conflicts.map((c) => c.message).join('; ')}`,
				);
			} else {
				new Notice(`Undo failed: ${result.errors.join('; ') || 'unknown error'}`);
			}
		} catch (err) {
			new Notice(`Undo failed: ${err instanceof Error ? err.message : String(err)}`);
		} finally {
			this.busy.delete(entry.changeSetId);
			this.render();
		}
	}

	private async redo(entry: ChangeHistoryEntry): Promise<void> {
		const check = await this.applicator.inspectRedo(entry.changeSetId);
		const hasConflicts = check.conflicts.length > 0;
		if (hasConflicts) {
			const confirmed = await confirmAction(this.app, {
				title: 'Redo with newer edits?',
				message:
					check.conflicts.length === 1
						? 'This file changed after it was undone. Redoing will overwrite those newer changes.'
						: `${check.conflicts.length} files changed after they were undone. Redoing will overwrite those newer changes.`,
				details: check.conflicts.map((c) => c.message),
				cta: 'Redo anyway',
			});
			if (!confirmed) return;
		}
		this.busy.add(entry.changeSetId);
		this.render();
		try {
			const result = await this.applicator.redo(entry.changeSetId, {
				force: hasConflicts,
			});
			if (result.success) {
				new Notice('Change redone.');
			} else if (result.conflicts && result.conflicts.length > 0) {
				new Notice(
					`Redo blocked: ${result.conflicts.map((c) => c.message).join('; ')}`,
				);
			} else {
				new Notice(`Redo failed: ${result.errors.join('; ') || 'unknown error'}`);
			}
		} catch (err) {
			new Notice(`Redo failed: ${err instanceof Error ? err.message : String(err)}`);
		} finally {
			this.busy.delete(entry.changeSetId);
			this.render();
		}
	}
}
