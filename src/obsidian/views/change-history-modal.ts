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
		body.createDiv({ cls: 'antidian-history-meta', text: meta });

		const actions = row.createDiv({ cls: 'antidian-history-actions' });
		if (entry.status === 'undone') {
			actions.createSpan({ cls: 'antidian-history-status', text: 'Undone' });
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
		const confirmed = await confirmAction(this.app, {
			title: 'Undo this change?',
			message:
				'This restores the affected files to how they were before this change. Later edits to them may be lost.',
			cta: 'Undo',
		});
		if (!confirmed) return;
		this.busy.add(entry.changeSetId);
		this.render();
		try {
			const result = await this.applicator.rollback(entry.changeSetId);
			if (result.success) new Notice('Change undone.');
			else new Notice(`Undo failed: ${result.errors.join('; ') || 'unknown error'}`);
		} catch (err) {
			new Notice(`Undo failed: ${err instanceof Error ? err.message : String(err)}`);
		} finally {
			this.busy.delete(entry.changeSetId);
			this.render();
		}
	}
}
