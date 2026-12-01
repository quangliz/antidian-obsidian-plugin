import { App, Modal, Setting } from 'obsidian';

export interface ConfirmOptions {
	title: string;
	message: string;
	cta: string;
	/** Optional bulleted list of details (for example, conflicted files) shown below the message. */
	details?: string[];
}

/** Native confirmation modal; resolves true only when the CTA is pressed. */
export class ConfirmActionModal extends Modal {
	private opts: ConfirmOptions;
	private onResolve: (confirmed: boolean) => void;
	private confirmed = false;

	constructor(
		app: App,
		opts: ConfirmOptions,
		onResolve: (confirmed: boolean) => void,
	) {
		super(app);
		this.opts = opts;
		this.onResolve = onResolve;
	}

	onOpen(): void {
		this.setTitle(this.opts.title);
		this.contentEl.createEl('p', { text: this.opts.message });
		if (this.opts.details && this.opts.details.length > 0) {
			const list = this.contentEl.createEl('ul', {
				cls: 'antidian-confirm-details',
			});
			for (const detail of this.opts.details) {
				list.createEl('li', { text: detail });
			}
		}
		new Setting(this.contentEl)
			.addButton((btn) =>
				btn.setButtonText('Cancel').onClick(() => this.close()),
			)
			.addButton((btn) =>
				btn
					.setButtonText(this.opts.cta)
					// setWarning() is deprecated since 1.13; setDestructive() needs 1.13.
					.setClass('mod-warning')
					.onClick(() => {
						this.confirmed = true;
						this.close();
					}),
			);
	}

	onClose(): void {
		this.contentEl.empty();
		this.onResolve(this.confirmed);
	}
}

/** Native confirmation dialog; resolves true only when the CTA is pressed. */
export function confirmAction(app: App, opts: ConfirmOptions): Promise<boolean> {
	return new Promise((resolve) => {
		new ConfirmActionModal(app, opts, resolve).open();
	});
}
