import { App } from 'obsidian';
import { describeAppliedChange, type AppliedChangeSummary } from './rewind-format';
import { AntidianModal, createButton } from './ui';

/** `all`: rewind the conversation and undo its changes; `chat`: the conversation only. */
export type RewindChoice = 'all' | 'chat';

export interface RewindModalOptions {
	/** Applied changes the rewound turns made, oldest first. */
	changes: AppliedChangeSummary[];
	/** Changes of those turns still waiting for approval: they are discarded either way. */
	pendingCount: number;
}

/**
 * Asks how far to rewind when the rewound turns changed notes: undo those
 * changes too, or rewind the conversation and keep the notes as they are.
 */
class RewindModal extends AntidianModal {
	private choice: RewindChoice | null = null;

	constructor(
		app: App,
		private readonly opts: RewindModalOptions,
		private readonly onResolve: (choice: RewindChoice | null) => void,
	) {
		super(app, {
			icon: 'history',
			title: 'Rewind the conversation?',
			tone: 'accent',
			cls: 'antidian-confirm-modal',
		});
	}

	onOpen(): void {
		this.buildFrame();
		const count = this.opts.changes.length;
		this.bodyEl.createEl('p', {
			cls: 'antidian-confirm-message',
			text:
				count === 1
					? 'The turns you rewind changed a note. Undo that change too, or keep the note as it is?'
					: `The turns you rewind made ${count} changes. Undo them too, or keep your notes as they are?`,
		});
		const list = this.bodyEl.createEl('ul', { cls: 'antidian-confirm-details' });
		for (const change of this.opts.changes) list.createEl('li', { text: describeAppliedChange(change) });
		if (this.opts.pendingCount > 0) {
			this.bodyEl.createEl('p', {
				cls: 'antidian-confirm-message',
				text:
					this.opts.pendingCount === 1
						? 'A change still waiting for your approval is discarded either way.'
						: `${this.opts.pendingCount} changes still waiting for your approval are discarded either way.`,
			});
		}
		createButton(this.footerEl, { text: 'Cancel', variant: 'ghost', onClick: () => this.close() });
		createButton(this.footerEl, {
			text: 'Conversation only',
			label: 'Rewind the conversation and keep the notes as they are',
			onClick: () => this.pick('chat'),
		});
		const all = createButton(this.footerEl, {
			text: count === 1 ? 'Conversation and change' : 'Conversation and changes',
			label: 'Rewind the conversation and undo its changes',
			variant: 'primary',
			onClick: () => this.pick('all'),
		});
		window.setTimeout(() => all.focus(), 0);
	}

	private pick(choice: RewindChoice): void {
		this.choice = choice;
		this.close();
	}

	onClose(): void {
		super.onClose();
		this.onResolve(this.choice);
	}
}

/** Resolves what to rewind, or null when the dialog is cancelled. */
export function chooseRewind(app: App, opts: RewindModalOptions): Promise<RewindChoice | null> {
	return new Promise((resolve) => {
		new RewindModal(app, opts, resolve).open();
	});
}
