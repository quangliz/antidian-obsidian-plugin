import { App, ButtonComponent, Modal, Notice, Setting, TFile } from 'obsidian';
import type {
	ChangeHistoryEntry,
	ChangeHistoryOperation,
	ChangeSetApplicator,
} from '../../core/transactions';
import type { ChangeOperationType } from '../../core/types/changes';
import { confirmAction } from './confirm-action';
import { bindNoteLink } from './note-link';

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

const formatTime = (ms: number): string =>
	new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** Lists the agent's applied changes (kept across restarts), each with Undo. */
export class ChangeHistoryModal extends Modal {
	private applicator: ChangeSetApplicator;
	private unsubscribe?: () => void;
	private busy = new Set<string>();

	constructor(app: App, applicator: ChangeSetApplicator) {
		super(app);
		this.applicator = applicator;
	}

	onOpen(): void {
		this.setTitle('Agent changes');
		this.modalEl.addClass('antidian-history-modal');
		const history = this.applicator.history;
		this.unsubscribe = history.onChange(() => this.render());
		this.render();
		void history.load().then(() => this.render());
	}

	onClose(): void {
		this.unsubscribe?.();
		this.contentEl.empty();
	}

	private render(): void {
		const { contentEl } = this;
		contentEl.empty();
		const entries = this.applicator.history.list();
		if (entries.length === 0) {
			contentEl.createEl('p', {
				cls: 'antidian-history-empty',
				text: 'No changes by the agent yet. Applied changes show up here and can be undone, even after Obsidian restarts.',
			});
			return;
		}

		const list = contentEl.createDiv({ cls: 'antidian-history-list' });
		for (const entry of entries) this.renderEntry(list, entry);

		new Setting(contentEl)
			.setDesc('Copies of the notes as they were before each change are kept in the plugin folder.')
			.addButton((btn) =>
				btn.setButtonText('Clear history').onClick(async () => {
					const confirmed = await confirmAction(this.app, {
						title: 'Clear the change history?',
						message: 'Changes made so far can no longer be undone. Your notes stay as they are.',
						cta: 'Clear',
					});
					if (confirmed) this.applicator.history.clear();
				}),
			);
	}

	private renderEntry(list: HTMLElement, entry: ChangeHistoryEntry): void {
		const row = list.createDiv({ cls: 'antidian-history-row' });
		row.toggleClass('is-undone', entry.status === 'undone');
		const body = row.createDiv({ cls: 'antidian-history-body' });
		for (const op of entry.operations) this.renderOperation(body, op);

		const meta =
			entry.status === 'undone' && entry.undoneAt
				? `${formatTime(entry.appliedAt)} · undone ${formatTime(entry.undoneAt)}`
				: formatTime(entry.appliedAt);
		const metaEl = body.createDiv({ cls: 'antidian-history-meta' });
		metaEl.createSpan({ text: meta });
		if (
			entry.diffSummary &&
			(entry.diffSummary.added > 0 || entry.diffSummary.removed > 0)
		) {
			const stats = metaEl.createSpan({ cls: 'antidian-history-diff-stats' });
			if (entry.diffSummary.added > 0) {
				stats.createSpan({
					cls: 'antidian-history-diff-add',
					text: `+${entry.diffSummary.added}`,
				});
			}
			if (entry.diffSummary.removed > 0) {
				stats.createSpan({
					cls: 'antidian-history-diff-del',
					text: `-${entry.diffSummary.removed}`,
				});
			}
		}

		const actions = row.createDiv({ cls: 'antidian-history-actions' });
		if (entry.status === 'undone') {
			actions.createSpan({ cls: 'antidian-history-status', text: 'Undone' });
			if (entry.redoSnapshot) {
				new ButtonComponent(actions)
					.setIcon('redo')
					.setTooltip('Redo this change')
					.setDisabled(this.busy.has(entry.changeSetId))
					.onClick(() => void this.redo(entry));
			}
		} else if (!entry.snapshot) {
			actions.createSpan({ cls: 'antidian-history-status', text: 'Too old to undo' });
		} else {
			new ButtonComponent(actions)
				.setIcon('undo')
				.setTooltip('Undo this change')
				.setDisabled(this.busy.has(entry.changeSetId))
				.onClick(() => void this.undo(entry));
		}
	}

	private renderOperation(parent: HTMLElement, op: ChangeHistoryOperation): void {
		const line = parent.createDiv({ cls: 'antidian-history-op' });
		line.createSpan({ text: `${VERBS[op.type]} ` });
		if (op.type === 'move' && op.newPath) {
			line.createSpan({ cls: 'antidian-history-path', text: op.path });
			line.createSpan({ text: ' → ' });
			this.renderPath(line, op.newPath);
		} else {
			this.renderPath(line, op.path);
		}
	}

	/** A path, linked when the file is still there. */
	private renderPath(parent: HTMLElement, path: string): void {
		const el = parent.createSpan({ cls: 'antidian-history-path', text: path });
		if (!(this.app.vault.getAbstractFileByPath(path) instanceof TFile)) return;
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
