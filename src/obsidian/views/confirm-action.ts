import { App } from 'obsidian';
import { AntidianModal, createButton, type Tone } from './ui';

export interface ConfirmOptions {
	title: string;
	message: string;
	cta: string;
	/** Optional bulleted list of details (for example, conflicted files) shown below the message. */
	details?: string[];
	/**
	 * What pressing the CTA does: `danger` (default) deletes or overwrites,
	 * `warning` allows something risky, `primary` is an ordinary action.
	 */
	tone?: 'danger' | 'warning' | 'primary';
	/** Lucide icon in the header; a default per tone otherwise. */
	icon?: string;
}

const TONE_ICON: Record<NonNullable<ConfirmOptions['tone']>, string> = {
	danger: 'triangle-alert',
	warning: 'shield-alert',
	primary: 'circle-help',
};

const HEADER_TONE: Record<NonNullable<ConfirmOptions['tone']>, Tone> = {
	danger: 'danger',
	warning: 'warning',
	primary: 'accent',
};

/** Confirmation dialog; resolves true only when the CTA is pressed. */
export class ConfirmActionModal extends AntidianModal {
	private opts: ConfirmOptions;
	private onResolve: (confirmed: boolean) => void;
	private confirmed = false;

	constructor(app: App, opts: ConfirmOptions, onResolve: (confirmed: boolean) => void) {
		const tone = opts.tone ?? 'danger';
		super(app, {
			icon: opts.icon ?? TONE_ICON[tone],
			title: opts.title,
			tone: HEADER_TONE[tone],
			cls: 'antidian-confirm-modal',
		});
		this.opts = opts;
		this.onResolve = onResolve;
	}

	onOpen(): void {
		this.buildFrame();
		this.bodyEl.createEl('p', { cls: 'antidian-confirm-message', text: this.opts.message });
		if (this.opts.details && this.opts.details.length > 0) {
			const list = this.bodyEl.createEl('ul', { cls: 'antidian-confirm-details' });
			for (const detail of this.opts.details) list.createEl('li', { text: detail });
		}
		const cancel = createButton(this.footerEl, { text: 'Cancel', variant: 'ghost', onClick: () => this.close() });
		const primary = (this.opts.tone ?? 'danger') === 'primary';
		const cta = createButton(this.footerEl, {
			text: this.opts.cta,
			variant: primary ? 'primary' : 'danger',
			onClick: () => {
				this.confirmed = true;
				this.close();
			},
		});
		// Enter confirms an ordinary action; a risky one starts on Cancel.
		window.setTimeout(() => (primary ? cta : cancel).focus(), 0);
	}

	onClose(): void {
		super.onClose();
		this.onResolve(this.confirmed);
	}
}

/** Confirmation dialog; resolves true only when the CTA is pressed. */
export function confirmAction(app: App, opts: ConfirmOptions): Promise<boolean> {
	return new Promise((resolve) => {
		new ConfirmActionModal(app, opts, resolve).open();
	});
}
