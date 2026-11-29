import { App, Modal, Setting } from 'obsidian';

export interface ConfirmOptions {
	title: string;
	message: string;
	cta: string;
}

/** Native confirmation dialog; resolves true only when the CTA is pressed. */
export function confirmAction(app: App, opts: ConfirmOptions): Promise<boolean> {
	return new Promise((resolve) => {
		let confirmed = false;
		const modal = new Modal(app);
		modal.setTitle(opts.title);
		modal.contentEl.createEl('p', { text: opts.message });
		new Setting(modal.contentEl)
			.addButton((btn) => btn.setButtonText('Cancel').onClick(() => modal.close()))
			.addButton((btn) =>
				btn
					.setButtonText(opts.cta)
					// setWarning() is deprecated since 1.13; setDestructive() needs 1.13.
					.setClass('mod-warning')
					.onClick(() => {
						confirmed = true;
						modal.close();
					}),
			);
		modal.onClose = () => resolve(confirmed);
		modal.open();
	});
}
