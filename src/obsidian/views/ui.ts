import { App, Modal, setIcon, setTooltip } from 'obsidian';

/**
 * Antidian's own UI parts, shared by the sidebar, its cards, and its modals,
 * so they look alike instead of mixing Obsidian's default buttons and setting
 * rows with custom ones. Styles: "Shared components" in styles.css.
 */

export type Tone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger';

export interface ButtonOptions {
	text?: string;
	icon?: string;
	/** Tooltip and accessible name; defaults to `text`. */
	label?: string;
	/** `primary`: the main action. `danger`: deletes or overwrites. `ghost`: no border. */
	variant?: 'default' | 'primary' | 'danger' | 'ghost';
	disabled?: boolean;
	cls?: string;
	onClick: (evt: MouseEvent) => void;
}

/** A text button (with an optional icon). */
export function createButton(parent: HTMLElement, opts: ButtonOptions): HTMLButtonElement {
	const variant = opts.variant ?? 'default';
	const btn = parent.createEl('button', {
		cls: ['antidian-btn', ...(variant !== 'default' ? [`is-${variant}`] : []), ...(opts.cls ? [opts.cls] : [])],
		attr: { type: 'button' },
	});
	if (opts.icon) setIcon(btn.createSpan({ cls: 'antidian-btn-icon' }), opts.icon);
	if (opts.text) btn.createSpan({ text: opts.text });
	const label = opts.label ?? opts.text;
	if (label) {
		btn.setAttr('aria-label', label);
		if (opts.label) setTooltip(btn, opts.label);
	}
	btn.disabled = opts.disabled === true;
	btn.addEventListener('click', (evt) => {
		if (!btn.disabled) opts.onClick(evt);
	});
	return btn;
}

export interface IconButtonOptions {
	icon: string;
	/** Tooltip and accessible name. */
	label: string;
	tone?: 'danger';
	disabled?: boolean;
	cls?: string;
	onClick: (evt: MouseEvent) => void;
}

/** A square, borderless icon button. */
export function createIconButton(parent: HTMLElement, opts: IconButtonOptions): HTMLButtonElement {
	const btn = parent.createEl('button', {
		cls: ['antidian-icon-btn', ...(opts.tone ? [`is-${opts.tone}`] : []), ...(opts.cls ? [opts.cls] : [])],
		attr: { type: 'button', 'aria-label': opts.label },
	});
	setIcon(btn, opts.icon);
	setTooltip(btn, opts.label);
	btn.disabled = opts.disabled === true;
	btn.addEventListener('click', (evt) => {
		evt.stopPropagation();
		if (!btn.disabled) opts.onClick(evt);
	});
	return btn;
}

/** A small rounded label: a status, a count, a mode. */
export function createBadge(parent: HTMLElement, text: string, tone: Tone = 'neutral', icon?: string): HTMLElement {
	const badge = parent.createSpan({ cls: `antidian-badge is-${tone}` });
	if (icon) setIcon(badge.createSpan({ cls: 'antidian-badge-icon' }), icon);
	badge.createSpan({ text });
	return badge;
}

/** A tinted box with an icon: a notice under an answer, a note in a modal. Fill `body`. */
export function createCallout(
	parent: HTMLElement,
	opts: { icon: string; tone?: Tone; cls?: string },
): { el: HTMLElement; body: HTMLElement } {
	const el = parent.createDiv({
		cls: ['antidian-callout', `is-${opts.tone ?? 'neutral'}`, ...(opts.cls ? [opts.cls] : [])],
	});
	setIcon(el.createSpan({ cls: 'antidian-callout-icon' }), opts.icon);
	const body = el.createDiv({ cls: 'antidian-callout-body' });
	return { el, body };
}

/** Lines added and removed, as `+3 −1`; nothing when both are 0. */
export function renderDiffStat(
	parent: HTMLElement,
	added: number | undefined,
	removed: number | undefined,
	cls?: string,
): HTMLElement | null {
	if (!added && !removed) return null;
	const el = parent.createSpan({ cls: ['antidian-diff-stat', ...(cls ? [cls] : [])] });
	if (added) el.createSpan({ cls: 'antidian-diff-stat-add', text: `+${added}` });
	if (removed) el.createSpan({ cls: 'antidian-diff-stat-del', text: `−${removed}` });
	return el;
}

/**
 * A modal with Antidian's own frame: a header with an icon, title, and
 * subtitle; a body; and a footer for its buttons. Obsidian's close button and
 * Escape still close it.
 */
export abstract class AntidianModal extends Modal {
	protected headerEl!: HTMLElement;
	protected headerActionsEl!: HTMLElement;
	protected bodyEl!: HTMLElement;
	protected footerEl!: HTMLElement;
	private subtitleEl!: HTMLElement;

	constructor(
		app: App,
		private readonly frame: { icon: string; title: string; subtitle?: string; tone?: Tone; cls?: string },
	) {
		super(app);
	}

	/** Builds the frame; subclasses call it first in `onOpen`. */
	protected buildFrame(): void {
		const { modalEl, contentEl, frame } = this;
		modalEl.addClass('antidian-modal');
		if (frame.cls) modalEl.addClass(frame.cls);
		contentEl.empty();
		this.headerEl = contentEl.createDiv({ cls: 'antidian-modal-header' });
		const icon = this.headerEl.createDiv({ cls: `antidian-modal-icon is-${frame.tone ?? 'accent'}` });
		setIcon(icon, frame.icon);
		const titles = this.headerEl.createDiv({ cls: 'antidian-modal-titles' });
		titles.createDiv({ cls: 'antidian-modal-title', text: frame.title });
		this.subtitleEl = titles.createDiv({ cls: 'antidian-modal-subtitle' });
		this.setSubtitle(frame.subtitle);
		this.headerActionsEl = this.headerEl.createDiv({ cls: 'antidian-modal-header-actions' });
		this.bodyEl = contentEl.createDiv({ cls: 'antidian-modal-body' });
		this.footerEl = contentEl.createDiv({ cls: 'antidian-modal-footer' });
	}

	protected setSubtitle(text: string | undefined): void {
		this.subtitleEl.setText(text ?? '');
		this.subtitleEl.toggle(!!text);
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
