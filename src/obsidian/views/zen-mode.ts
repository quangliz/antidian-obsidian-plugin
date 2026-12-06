import {
	App,
	type EventRef,
	type Modifier,
	Platform,
	Scope,
	type WorkspaceLeaf,
	setIcon,
	setTooltip,
} from 'obsidian';
import {
	dockOutlinePath,
	formatZenActivityPreview,
	getTextEditingShortcut,
	shouldStackZenComposer,
	type OutlineBox,
	type TextEditingShortcut,
	type ZenActivityInput,
} from '../../core/zen/activity';

export interface ZenModePosition {
	x: number;
	y: number;
}

export interface ZenScrollSnapshot {
	scrollTop: number;
	scrollHeight: number;
	clientHeight: number;
}

export interface ZenPresentation {
	readonly hasHistory: boolean;
	readonly sessionTitle: string;
	readonly connectionHint?: { text: string; tone: 'working' | 'action-required' | 'error' } | null;
	readonly activity: ZenActivityInput;
	readonly window: Window;
	focusPrompt(): void;
	openSessionMenu(triggerEl: HTMLElement, options?: { search?: boolean }): void;
	startNewSession(): void;
	captureScroll(): ZenScrollSnapshot | null;
	restoreScroll(snapshot?: ZenScrollSnapshot | null): void;
	subscribe(listener: () => void): () => void;
}

export interface ZenModeSlots {
	readonly historyEl: HTMLElement;
	readonly composerEl: HTMLElement;
	readonly overlayHostEl: HTMLElement;
	readonly searchTriggerEl: HTMLElement;
}

export interface ZenModeSource {
	readonly leaf: WorkspaceLeaf;
	readonly scope: Scope | null;
	getZenPresentation(): ZenPresentation | null;
	attachZenPresentation(slots: ZenModeSlots): () => void;
	onZenPresentationChanged(listener: () => void): () => void;
}

export interface ZenModeControllerDeps {
	readonly app: App;
	readonly viewType: string;
	isEnabled(): boolean;
	getPosition(): ZenModePosition | null;
	savePosition(position: ZenModePosition | null): void;
}

type CollapsibleSplit = { collapsed?: unknown };

const HOST_CLASS = 'antidian-zen-host';
const DRAGGING_CLASS = 'antidian-zen--dragging';
const SNAPPED_CLASS = 'antidian-zen--snapped';
const OPENS_BELOW_CLASS = 'antidian-zen--opens-below';
const EXPANDED_CLASS = 'antidian-zen--expanded';
const STACKED_CLASS = 'antidian-zen-composer--stacked';
const OWNED_OVERLAY_SELECTOR =
	'.menu, .modal-container, .suggestion-container, .antidian-usage-popup, .antidian-session-drawer, .antidian-session-picker, .antidian-quote-popover';
const DOCK_SNAP_DISTANCE = 32;
const KEY_STEP = 16;
const LARGE_KEY_STEP = 64;
const HOVER_EXPAND_DELAY_MS = 180;
const SVG_NS = 'http://www.w3.org/2000/svg';

interface Offset {
	x: number;
	y: number;
}

function findCentralWorkspaceHost(app: App): HTMLElement | null {
	const rootContainer = (app.workspace.rootSplit as { containerEl?: HTMLElement } | undefined)
		?.containerEl;
	if (rootContainer?.isConnected) return rootContainer;
	const containerEl = (app.workspace as { containerEl?: HTMLElement }).containerEl;
	return (
		containerEl?.querySelector<HTMLElement>(':scope > .workspace-split.mod-root') ??
		containerEl?.querySelector<HTMLElement>('.workspace-split.mod-root') ??
		null
	);
}

function clampNum(v: number, min: number, max: number): number {
	return Math.min(Math.max(v, min), max);
}

function roundFraction(v: number): number {
	return Math.round(v * 10_000) / 10_000;
}

function pixels(value: string | undefined): number {
	const parsed = Number.parseFloat(value ?? '');
	return Number.isFinite(parsed) ? parsed : 0;
}

function isEditableTarget(
	target: EventTarget | null,
): target is HTMLInputElement | HTMLTextAreaElement {
	const tag = (target as { tagName?: unknown } | null)?.tagName;
	return tag === 'TEXTAREA' || tag === 'INPUT';
}

interface ElectronImageLike {
	isEmpty(): boolean;
	toPNG(): Uint8Array;
}

interface ElectronTextClipboard {
	readText(): string;
	writeText(text: string): void;
	readImage?: () => ElectronImageLike;
	availableFormats?: () => string[];
}

function getElectronClipboard(): ElectronTextClipboard | null {
	try {
		const win = window as unknown as { require?: (id: string) => unknown };
		const req = win.require ?? require;
		const { clipboard } = req('electron') as { clipboard?: ElectronTextClipboard };
		return clipboard ?? null;
	} catch {
		return null;
	}
}

function writeTextToClipboard(text: string): void {
	const clip = getElectronClipboard();
	if (clip) clip.writeText(text);
	void navigator.clipboard?.writeText(text).catch(() => undefined);
}

function insertTextIntoEditable(
	el: HTMLInputElement | HTMLTextAreaElement,
	text: string,
): void {
	el.focus({ preventScroll: true });
	const start = el.selectionStart ?? el.value.length;
	const end = el.selectionEnd ?? start;
	el.setRangeText(text, start, end, 'end');
	el.dispatchEvent(new Event('input', { bubbles: true }));
}

async function handleBlockedEditingShortcut(
	el: HTMLInputElement | HTMLTextAreaElement,
	shortcut: TextEditingShortcut,
): Promise<void> {
	if (shortcut === 'a') {
		el.focus({ preventScroll: true });
		el.select();
		return;
	}
	const start = el.selectionStart ?? 0;
	const end = el.selectionEnd ?? 0;
	if (shortcut === 'c' || shortcut === 'x') {
		if (end <= start) return;
		writeTextToClipboard(el.value.slice(start, end));
		if (shortcut === 'x' && !el.readOnly && !el.disabled) {
			el.focus({ preventScroll: true });
			el.setRangeText('', start, end, 'start');
			el.dispatchEvent(new Event('input', { bubbles: true }));
		}
		return;
	}
	if (shortcut === 'v' && !el.readOnly && !el.disabled) {
		const clip = getElectronClipboard();
		const syncText = clip?.readText() ?? '';
		if (syncText) {
			insertTextIntoEditable(el, syncText);
			return;
		}
		// Preserve screenshot / file-manager paste support when clipboard holds media instead of text.
		try {
			const img = clip?.readImage?.();
			if (img && !img.isEmpty() && typeof ClipboardEvent === 'function' && typeof DataTransfer === 'function') {
				const png = img.toPNG();
				const file = new File([new Uint8Array(png)], 'clipboard.png', { type: 'image/png' });
				const dt = new DataTransfer();
				dt.items.add(file);
				el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
				return;
			}
			const formats = clip?.availableFormats?.() ?? [];
			if (
				(formats.includes('x-special/gnome-copied-files') || formats.includes('text/uri-list')) &&
				typeof ClipboardEvent === 'function'
			) {
				el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true }));
				return;
			}
		} catch {
			// Fall through to async navigator.clipboard fallback.
		}
		const asyncText = (await navigator.clipboard?.readText().catch(() => '')) || '';
		if (asyncText) {
			insertTextIntoEditable(el, asyncText);
		}
	}
}

class ZenPanelDock {
	private position: ZenModePosition | null;
	private rendered: Offset = { x: 0, y: 0 };
	private drag: {
		pointerId: number;
		startX: number;
		startY: number;
		origin: Offset;
	} | null = null;
	private hintEl: HTMLElement | null = null;
	private resizeObserver: ResizeObserver | null = null;
	private statusBarEl: HTMLElement | null = null;
	private destroyed = false;

	constructor(
		private readonly els: {
			hostEl: HTMLElement;
			rootEl: HTMLElement;
			gripEl: HTMLElement;
			drawerEl: HTMLElement;
			composerEl: HTMLElement;
		},
		private readonly opts: {
			position: ZenModePosition | null;
			onPositionChange: (pos: ZenModePosition | null) => void;
		},
	) {
		this.position = opts.position;
		els.gripEl.addEventListener('pointerdown', this.onPointerDown);
		els.gripEl.addEventListener('keydown', this.onKeyDown);
		els.gripEl.addEventListener('dblclick', this.onDoubleClick);

		const RO = els.hostEl.ownerDocument.defaultView?.ResizeObserver;
		if (typeof RO === 'function') {
			this.resizeObserver = new RO(() => this.refresh());
			this.resizeObserver.observe(els.hostEl);
			this.resizeObserver.observe(els.rootEl);
			this.resizeObserver.observe(els.drawerEl);
			this.resizeObserver.observe(els.composerEl);
		}
		this.refresh();
	}

	refresh(): void {
		if (this.destroyed) return;
		const bar = this.els.hostEl.ownerDocument.querySelector<HTMLElement>('.status-bar');
		if (bar !== this.statusBarEl) {
			if (this.statusBarEl) this.resizeObserver?.unobserve(this.statusBarEl);
			this.statusBarEl = bar;
			if (bar) this.resizeObserver?.observe(bar);
		}
		if (this.drag) {
			this.renderOffset(this.clampOffset(this.rendered));
			this.updateHint(this.dockOffset());
			return;
		}
		const { width, height } = this.hostSize();
		const target = this.position
			? { x: this.position.x * width, y: this.position.y * height }
			: this.dockOffset();
		this.renderOffset(this.clampOffset(target));
	}

	destroy(): void {
		if (this.destroyed) return;
		this.destroyed = true;
		this.endDrag();
		this.resizeObserver?.disconnect();
		this.resizeObserver = null;
		this.statusBarEl = null;
		this.els.gripEl.removeEventListener('pointerdown', this.onPointerDown);
		this.els.gripEl.removeEventListener('keydown', this.onKeyDown);
		this.els.gripEl.removeEventListener('dblclick', this.onDoubleClick);
	}

	private onDoubleClick = (): void => {
		if (this.destroyed) return;
		this.commitOffset(this.dockOffset());
	};

	private onKeyDown = (e: KeyboardEvent): void => {
		const step = e.shiftKey ? LARGE_KEY_STEP : KEY_STEP;
		let dx = 0;
		let dy = 0;
		if (e.key === 'ArrowLeft') dx = -step;
		else if (e.key === 'ArrowRight') dx = step;
		else if (e.key === 'ArrowUp') dy = step;
		else if (e.key === 'ArrowDown') dy = -step;
		else if (e.key === 'Home') {
			e.preventDefault();
			this.commitOffset(this.dockOffset());
			return;
		} else return;

		e.preventDefault();
		this.commitOffset(
			this.clampOffset({ x: this.rendered.x + dx, y: this.rendered.y + dy }),
		);
	};

	private onPointerDown = (e: PointerEvent): void => {
		if (e.button !== 0 || this.destroyed) return;
		e.preventDefault();
		const { gripEl, rootEl } = this.els;
		gripEl.setPointerCapture(e.pointerId);
		this.drag = {
			pointerId: e.pointerId,
			startX: e.clientX,
			startY: e.clientY,
			origin: { ...this.rendered },
		};
		rootEl.addClass(DRAGGING_CLASS);
		rootEl.removeClass(SNAPPED_CLASS);
		this.showHint(this.dockOffset());

		gripEl.addEventListener('pointermove', this.onPointerMove);
		gripEl.addEventListener('pointerup', this.onPointerUp);
		gripEl.addEventListener('pointercancel', this.onPointerUp);
	};

	private onPointerMove = (e: PointerEvent): void => {
		if (!this.drag || e.pointerId !== this.drag.pointerId) return;
		const dx = e.clientX - this.drag.startX;
		const dy = this.drag.startY - e.clientY;
		const raw = this.clampOffset({
			x: this.drag.origin.x + dx,
			y: this.drag.origin.y + dy,
		});
		const dock = this.dockOffset();
		const snapped =
			Math.hypot(raw.x - dock.x, raw.y - dock.y) <= DOCK_SNAP_DISTANCE
				? dock
				: raw;
		this.renderOffset(snapped);
		this.updateHint(dock);
	};

	private onPointerUp = (e: PointerEvent): void => {
		if (!this.drag || e.pointerId !== this.drag.pointerId) return;
		const finalOffset = this.rendered;
		this.endDrag();
		this.commitOffset(finalOffset);
	};

	private endDrag(): void {
		const drag = this.drag;
		this.drag = null;
		if (drag) {
			try {
				this.els.gripEl.releasePointerCapture(drag.pointerId);
			} catch {
				// ignore
			}
		}
		this.els.gripEl.removeEventListener('pointermove', this.onPointerMove);
		this.els.gripEl.removeEventListener('pointerup', this.onPointerUp);
		this.els.gripEl.removeEventListener('pointercancel', this.onPointerUp);
		this.els.rootEl.removeClass(DRAGGING_CLASS);
		this.els.rootEl.removeClass(SNAPPED_CLASS);
		this.hintEl?.remove();
		this.hintEl = null;
	}

	private renderOffset(offset: Offset): void {
		this.rendered = offset;
		this.els.rootEl.style.setProperty('--antidian-zen-offset-x', `${Math.round(offset.x)}px`);
		this.els.rootEl.style.setProperty('--antidian-zen-offset-y', `${Math.round(offset.y)}px`);
		const hostRect = this.els.hostEl.getBoundingClientRect();
		const anchorRect = this.els.composerEl.getBoundingClientRect();
		this.els.rootEl.toggleClass(
			OPENS_BELOW_CLASS,
			hostRect.bottom - anchorRect.bottom > anchorRect.top - hostRect.top,
		);
		if (this.drag) {
			const dock = this.dockOffset();
			const snapped = offset.x === dock.x && offset.y === dock.y;
			this.els.rootEl.toggleClass(SNAPPED_CLASS, snapped);
			this.hintEl?.toggleClass('antidian-zen-dock-hint--active', snapped);
		}
	}

	private commitOffset(offset: Offset): void {
		this.renderOffset(offset);
		const { width, height } = this.hostSize();
		if (width <= 0 || height <= 0) return;
		const dock = this.dockOffset();
		const pos =
			Math.abs(offset.x - dock.x) < 1 && Math.abs(offset.y - dock.y) < 1
				? null
				: { x: roundFraction(offset.x / width), y: roundFraction(offset.y / height) };
		if (pos?.x === this.position?.x && pos?.y === this.position?.y) return;
		this.position = pos;
		this.opts.onPositionChange(pos);
	}

	private clampOffset(offset: Offset): Offset {
		const { width, height } = this.hostSize();
		const rect = this.els.rootEl.getBoundingClientRect();
		const inset = 12;
		const maxX = Math.max(0, (width - rect.width) / 2 - inset);
		const x = clampNum(offset.x, -maxX, maxX);
		const minY = this.bottomClearance(x);
		this.els.rootEl.style.setProperty('--antidian-zen-bottom-clearance', `${minY}px`);
		const maxY = Math.max(
			minY,
			height - 2 * inset - this.els.rootEl.getBoundingClientRect().height,
		);
		return { x, y: clampNum(offset.y, minY, maxY) };
	}

	private dockOffset(): Offset {
		return { x: 0, y: this.bottomClearance(0) };
	}

	private bottomClearance(x: number): number {
		const bar = this.statusBarEl;
		const view = this.els.hostEl.ownerDocument.defaultView;
		if (!bar || !view) return 0;
		const style = view.getComputedStyle(bar);
		if (
			style.position !== 'fixed' ||
			style.display === 'none' ||
			style.visibility === 'hidden' ||
			style.opacity === '0'
		) {
			return 0;
		}
		const barRect = bar.getBoundingClientRect();
		const hostRect = this.els.hostEl.getBoundingClientRect();
		if (
			barRect.width <= 0 ||
			barRect.height <= 0 ||
			barRect.top >= hostRect.bottom ||
			barRect.bottom <= hostRect.top
		) {
			return 0;
		}
		if (barRect.top <= hostRect.top || barRect.bottom < hostRect.bottom - 1) return 0;
		const halfWidth = this.els.rootEl.getBoundingClientRect().width / 2;
		const center = hostRect.left + this.els.hostEl.clientWidth / 2 + x;
		if (center + halfWidth <= barRect.left || center - halfWidth >= barRect.right) {
			return 0;
		}
		return Math.min(
			hostRect.bottom - barRect.top,
			Math.max(0, this.els.hostEl.clientHeight - 24),
		);
	}

	private hostSize(): { width: number; height: number } {
		return {
			width: this.els.hostEl.clientWidth,
			height: this.els.hostEl.clientHeight,
		};
	}

	private showHint(dock: Offset): void {
		this.hintEl?.remove();
		const hint = this.els.hostEl.createDiv({ cls: 'antidian-zen-dock-hint' });
		this.hintEl = hint;
		this.updateHint(dock);
	}

	private updateHint(dock: Offset): void {
		if (!this.hintEl) return;
		const rootRect = this.els.rootEl.getBoundingClientRect();
		const composerRect = this.els.composerEl.getBoundingClientRect();
		if (rootRect.width <= 0 || composerRect.width <= 0) return;

		const offsetX = rootRect.left;
		const offsetY = rootRect.top;
		const composerBox: OutlineBox = {
			left: composerRect.left - offsetX,
			top: composerRect.top - offsetY,
			right: composerRect.right - offsetX,
			bottom: composerRect.bottom - offsetY,
			radius: 18,
		};
		let drawerBox: OutlineBox | null = null;
		if (!this.els.drawerEl.hasClass('antidian-hidden')) {
			const dr = this.els.drawerEl.getBoundingClientRect();
			if (dr.height > 0 && dr.width > 0) {
				drawerBox = {
					left: dr.left - offsetX,
					top: dr.top - offsetY,
					right: dr.right - offsetX,
					bottom: dr.bottom - offsetY,
					radius: 12,
				};
			}
		}

		this.hintEl.style.width = `${Math.round(rootRect.width)}px`;
		this.hintEl.style.height = `${Math.round(rootRect.height)}px`;
		this.hintEl.style.bottom = `calc(12px + ${Math.round(dock.y)}px)`;
		this.hintEl.empty();
		const svg = this.hintEl.ownerDocument.createElementNS(SVG_NS, 'svg');
		svg.setAttribute('class', 'antidian-zen-dock-hint-shape');
		svg.setAttribute('viewBox', `0 0 ${Math.round(rootRect.width)} ${Math.round(rootRect.height)}`);
		const pathD = dockOutlinePath(composerBox, drawerBox);
		const glow = this.hintEl.ownerDocument.createElementNS(SVG_NS, 'path');
		glow.setAttribute('class', 'antidian-zen-dock-hint-glow');
		glow.setAttribute('d', pathD);
		const outline = this.hintEl.ownerDocument.createElementNS(SVG_NS, 'path');
		outline.setAttribute('class', 'antidian-zen-dock-hint-outline');
		outline.setAttribute('d', pathD);
		svg.appendChild(glow);
		svg.appendChild(outline);
		this.hintEl.appendChild(svg);
	}
}

/**
 * Keeps the Zen composer controls inline on one capsule row until the draft wraps,
 * reaches the controls, or shows media/queued items, then stacks them on the row below.
 */
class ZenComposerLayout {
	private pendingFrame: number | null = null;
	private resizeObserver: ResizeObserver | null = null;
	private mutationObserver: MutationObserver | null = null;
	private measuring = false;
	private destroyed = false;

	constructor(private readonly slotEl: HTMLElement) {
		const win = slotEl.ownerDocument.defaultView;
		const ResizeObs = win?.ResizeObserver;
		if (typeof ResizeObs === 'function') {
			this.resizeObserver = new ResizeObs(() => this.schedule());
			this.resizeObserver.observe(slotEl);
		}
		const MutationObs = win?.MutationObserver;
		if (typeof MutationObs === 'function') {
			this.mutationObserver = new MutationObs((records) => {
				if (this.measuring) return;
				if (records.some((r) => r.target !== slotEl)) this.schedule();
			});
			this.mutationObserver.observe(slotEl, {
				attributes: true,
				attributeFilter: ['class', 'style'],
				characterData: true,
				childList: true,
				subtree: true,
			});
		}
		slotEl.addEventListener('input', this.onInput);
		this.schedule();
	}

	schedule(): void {
		if (this.destroyed || this.pendingFrame !== null) return;
		const win = this.slotEl.ownerDocument.defaultView ?? window;
		this.pendingFrame = win.requestAnimationFrame(() => {
			this.pendingFrame = null;
			this.refresh();
		});
	}

	destroy(): void {
		if (this.destroyed) return;
		this.destroyed = true;
		if (this.pendingFrame !== null) {
			(this.slotEl.ownerDocument.defaultView ?? window).cancelAnimationFrame(this.pendingFrame);
			this.pendingFrame = null;
		}
		this.resizeObserver?.disconnect();
		this.resizeObserver = null;
		this.mutationObserver?.disconnect();
		this.mutationObserver = null;
		this.slotEl.removeEventListener('input', this.onInput);
		this.slotEl.removeClass(STACKED_CLASS);
	}

	private onInput = (): void => {
		this.schedule();
	};

	private refresh(): void {
		if (this.destroyed) return;
		const stacked = this.shouldStack();
		if (stacked !== null) {
			this.slotEl.toggleClass(STACKED_CLASS, stacked);
		}
	}

	private shouldStack(): boolean | null {
		const cardEl = this.slotEl.querySelector<HTMLElement>('.antidian-promptbar-card');
		const textareaEl = cardEl?.querySelector<HTMLTextAreaElement>('.antidian-promptbar-textarea');
		const controlsEl = cardEl?.querySelector<HTMLElement>('.antidian-promptbar-controls');
		if (!cardEl || !textareaEl || !controlsEl) return false;

		const hasMediaOrQueue =
			Boolean(cardEl.querySelector('.antidian-promptbar-media-tray:not(.antidian-hidden)')) ||
			Boolean(cardEl.querySelector('.antidian-queue-strip:not(.antidian-hidden)'));

		const view = this.slotEl.ownerDocument.defaultView;
		const cardStyle = view?.getComputedStyle(cardEl);
		const cardInnerWidth =
			cardEl.clientWidth - pixels(cardStyle?.paddingLeft) - pixels(cardStyle?.paddingRight);

		const leftEl = controlsEl.querySelector<HTMLElement>('.antidian-promptbar-controls-left');
		const rightEl = controlsEl.querySelector<HTMLElement>('.antidian-promptbar-controls-right');
		const leftW = leftEl?.getBoundingClientRect().width ?? 0;
		const rightW = rightEl?.getBoundingClientRect().width ?? 0;
		const controlsStyle = view?.getComputedStyle(controlsEl);
		const gapW = pixels(controlsStyle?.columnGap || controlsStyle?.gap);
		const controlsWidth =
			leftW > 0 || rightW > 0
				? leftW + rightW + (leftW > 0 && rightW > 0 ? gapW : 0)
				: controlsEl.getBoundingClientRect().width;

		const inputStyle = view?.getComputedStyle(textareaEl);
		const cardGap = pixels(cardStyle?.columnGap || cardStyle?.gap);
		const inputHorizontalInset =
			pixels(inputStyle?.paddingLeft) + pixels(inputStyle?.paddingRight) + cardGap;

		const text = textareaEl.value;
		let textWidth = 0;
		if (text && !text.includes('\n')) {
			const measureEl = cardEl.querySelector<HTMLElement>('.antidian-promptbar-measure');
			if (measureEl) {
				this.measuring = true;
				measureEl.addClass('is-zen-measuring');
				measureEl.textContent = text;
				textWidth = measureEl.getBoundingClientRect().width;
				measureEl.textContent = '';
				measureEl.removeClass('is-zen-measuring');
				this.measuring = false;
			}
		}

		return shouldStackZenComposer({
			text,
			hasMediaOrQueue,
			cardInnerWidth,
			controlsWidth,
			textWidth,
			inputHorizontalInset,
			clearance: 18,
		});
	}
}

let zenPanelSequence = 0;

class ZenModePanel {
	readonly slots: ZenModeSlots;
	private readonly rootEl: HTMLElement;
	private readonly drawerEl: HTMLElement;
	private readonly historyEl: HTMLElement;
	private readonly disclosureEl: HTMLButtonElement;
	private readonly chevronEl: HTMLElement;
	private readonly previewIconEl: HTMLElement;
	private readonly previewEl: HTMLElement;
	private readonly statusEl: HTMLElement;
	private readonly sessionsBtnEl: HTMLButtonElement;
	private readonly switchPaneBtnEl: HTMLButtonElement;
	private readonly newSessionBtnEl: HTMLButtonElement;
	private readonly keyScope: Scope;
	private readonly composerLayout: ZenComposerLayout;
	private readonly dock: ZenPanelDock;
	private scopePushed = false;
	private presentation: ZenPresentation | null = null;
	private unsubscribe: (() => void) | null = null;
	private pendingRenderFrame: number | null = null;
	private hoverExpandTimer: number | null = null;
	private lastPreviewText = '';
	private lastPreviewIcon: string | null = null;
	private lastTitle = '';
	private lastTone: string | null = null;
	private readonly handledShortcutEvents = new WeakSet<KeyboardEvent>();
	private historyExpanded: boolean;
	private hasHistory = false;
	private destroyed = false;

	constructor(
		private readonly hostEl: HTMLElement,
		private readonly opts: {
			app: App;
			parentScope: Scope;
			historyExpanded: boolean;
			onHistoryExpandedChange: (expanded: boolean) => void;
			position: ZenModePosition | null;
			onPositionChange: (position: ZenModePosition | null) => void;
			onCycleSource?: () => void;
		},
	) {
		this.keyScope = new Scope(opts.parentScope);
		this.registerKeyScopeEditingShortcuts();
		this.historyExpanded = opts.historyExpanded;
		const historyId = `antidian-zen-history-${++zenPanelSequence}`;
		hostEl.addClass(HOST_CLASS);

		this.rootEl = hostEl.createDiv({
			cls: 'antidian-zen',
			attr: { role: 'region', 'aria-label': 'Antidian zen panel' },
		});
		this.drawerEl = this.rootEl.createDiv({ cls: 'antidian-zen-drawer' });
		this.historyEl = this.drawerEl.createDiv({
			cls: 'antidian-zen-history',
			attr: { id: historyId, tabindex: '-1' },
		});

		const barEl = this.drawerEl.createDiv({ cls: 'antidian-zen-bar' });
		this.disclosureEl = barEl.createEl('button', {
			cls: 'antidian-zen-disclosure',
			attr: {
				type: 'button',
				'aria-controls': historyId,
				'aria-label': 'Toggle conversation history',
			},
		});
		this.disclosureEl.addEventListener('click', () => {
			this.clearHoverExpandTimer();
			this.toggleHistoryExpanded();
		});
		this.disclosureEl.addEventListener('pointerdown', () => this.clearHoverExpandTimer());
		this.disclosureEl.addEventListener('pointerenter', (e: PointerEvent) => {
			if (e.pointerType === 'touch') return;
			this.scheduleHoverExpand();
		});
		this.disclosureEl.addEventListener('pointerleave', () => this.clearHoverExpandTimer());
		this.chevronEl = this.disclosureEl.createSpan({ cls: 'antidian-zen-chevron' });
		setIcon(this.chevronEl, 'chevron-up');
		this.previewIconEl = this.disclosureEl.createSpan({
			cls: 'antidian-zen-preview-icon antidian-hidden',
			attr: { 'aria-hidden': 'true' },
		});
		this.previewEl = this.disclosureEl.createSpan({ cls: 'antidian-zen-preview' });

		const actionsEl = barEl.createDiv({ cls: 'antidian-zen-actions' });
		const makeActionBtn = (
			icon: string,
			label: string,
			extraCls: string,
			onClick: () => void,
		): HTMLButtonElement => {
			const btn = actionsEl.createEl('button', {
				cls: `antidian-zen-action-btn ${extraCls}`.trim(),
				attr: { type: 'button', 'aria-label': label },
			});
			setIcon(btn, icon);
			setTooltip(btn, label);
			btn.addEventListener('click', (e) => {
				e.stopPropagation();
				onClick();
			});
			return btn;
		};

		this.sessionsBtnEl = makeActionBtn(
			'panel-left',
			'Conversations (or type /sessions)',
			'antidian-session-trigger',
			() => this.presentation?.openSessionMenu(this.sessionsBtnEl, { search: false }),
		);
		this.switchPaneBtnEl = makeActionBtn(
			'arrow-left-right',
			'Switch Antidian window',
			'antidian-hidden',
			() => this.opts.onCycleSource?.(),
		);
		this.newSessionBtnEl = makeActionBtn(
			'plus',
			'New conversation (or type /new)',
			'',
			() => this.presentation?.startNewSession(),
		);

		const composerEl = this.rootEl.createDiv({ cls: 'antidian-zen-composer' });
		const gripEl = this.rootEl.createEl('button', {
			cls: 'antidian-zen-grip',
			attr: { type: 'button', tabindex: '-1', 'aria-label': 'Drag to move zen panel' },
		});
		this.statusEl = this.rootEl.createDiv({
			cls: 'antidian-zen-status',
			attr: { role: 'status' },
		});

		this.rootEl.addEventListener('focusin', () => this.pushScope());
		this.rootEl.addEventListener('focusout', (e) => {
			const next = e.relatedTarget as Node | null;
			if (!next || !this.rootEl.contains(next)) this.popScope();
			if (next) this.collapseOnLeave(next);
		});
		for (const evtName of ['copy', 'cut', 'paste', 'selectstart', 'contextmenu'] as const) {
			this.rootEl.addEventListener(evtName, (e: Event) => {
				const target = e.target;
				if (isEditableTarget(target)) {
					e.stopPropagation();
					if ((evtName === 'copy' || evtName === 'cut') && e.defaultPrevented) {
						void handleBlockedEditingShortcut(target, evtName === 'copy' ? 'c' : 'x');
					}
					return;
				}
				if (evtName === 'copy' || evtName === 'selectstart' || evtName === 'contextmenu') {
					e.stopPropagation();
				}
			});
		}
		this.rootEl.addEventListener('keydown', (e: KeyboardEvent) => {
			const target = e.target;
			if (isEditableTarget(target)) {
				const shortcut = getTextEditingShortcut(e);
				if (shortcut) {
					this.interceptEditingKeydown(e, target, shortcut);
					return;
				}
			}
			if (e.key !== 'Escape' || e.defaultPrevented) return;
			if (
				this.rootEl.querySelector(
					'.antidian-promptbar-autocomplete, .antidian-context-menu, .antidian-session-picker',
				) ||
				this.hostEl.querySelector('.antidian-session-drawer')
			) {
				return;
			}
			if (this.historyExpanded && this.hasHistory) {
				e.preventDefault();
				this.setHistoryExpanded(false);
			}
		});
		hostEl.ownerDocument.addEventListener('pointerdown', this.onOutsidePointerDown, true);
		const win = hostEl.ownerDocument.defaultView ?? window;
		win.addEventListener('keydown', this.onWindowKeyDownCapture, true);

		this.slots = {
			historyEl: this.historyEl,
			composerEl,
			overlayHostEl: hostEl,
			searchTriggerEl: this.sessionsBtnEl,
		};
		this.composerLayout = new ZenComposerLayout(composerEl);
		this.applyHistoryExpanded();
		this.dock = new ZenPanelDock(
			{ hostEl, rootEl: this.rootEl, gripEl, drawerEl: this.drawerEl, composerEl },
			{ position: opts.position, onPositionChange: opts.onPositionChange },
		);
	}

	get currentPresentation(): ZenPresentation | null {
		return this.presentation;
	}

	bind(next: ZenPresentation | null, canCycleSource = false): void {
		if (this.destroyed) return;
		this.switchPaneBtnEl.toggleClass('antidian-hidden', !canCycleSource);
		this.composerLayout.schedule();
		this.dock.refresh();
		if (next === this.presentation) {
			this.render();
			return;
		}
		this.unsubscribe?.();
		this.unsubscribe = null;
		this.presentation = next;
		if (!next) return;
		this.unsubscribe = next.subscribe(() => this.scheduleRender());
		if (this.historyExpanded) next.restoreScroll();
		this.render();
	}

	toggleHistoryExpanded(): void {
		this.setHistoryExpanded(!this.historyExpanded);
	}

	setHistoryExpanded(expanded: boolean, opts: { focusDisclosure?: boolean } = { focusDisclosure: true }): void {
		if (this.destroyed || !this.hasHistory || expanded === this.historyExpanded) return;
		this.historyExpanded = expanded;
		this.applyHistoryExpanded(opts.focusDisclosure ?? true);
		if (expanded) this.presentation?.restoreScroll();
		this.opts.onHistoryExpandedChange(expanded);
		this.dock.refresh();
	}

	focusInput(): void {
		this.presentation?.focusPrompt();
	}

	destroy(): void {
		if (this.destroyed) return;
		this.destroyed = true;
		this.clearHoverExpandTimer();
		if (this.pendingRenderFrame !== null) {
			const win = this.hostEl.ownerDocument.defaultView ?? window;
			win.cancelAnimationFrame(this.pendingRenderFrame);
			this.pendingRenderFrame = null;
		}
		this.unsubscribe?.();
		this.unsubscribe = null;
		this.presentation = null;
		this.popScope();
		this.composerLayout.destroy();
		this.dock.destroy();
		this.hostEl.ownerDocument.removeEventListener('pointerdown', this.onOutsidePointerDown, true);
		const win = this.hostEl.ownerDocument.defaultView ?? window;
		win.removeEventListener('keydown', this.onWindowKeyDownCapture, true);
		this.rootEl.remove();
		this.hostEl.removeClass(HOST_CLASS);
	}

	private canHoverExpand(): boolean {
		return (
			!this.destroyed &&
			this.hasHistory &&
			!this.historyExpanded &&
			!this.rootEl.hasClass(DRAGGING_CLASS)
		);
	}

	private scheduleHoverExpand(): void {
		if (!this.canHoverExpand()) return;
		this.clearHoverExpandTimer();
		this.hoverExpandTimer = window.setTimeout(() => {
			this.hoverExpandTimer = null;
			if (!this.canHoverExpand()) return;
			this.setHistoryExpanded(true, { focusDisclosure: false });
		}, HOVER_EXPAND_DELAY_MS);
	}

	private clearHoverExpandTimer(): void {
		if (this.hoverExpandTimer === null) return;
		window.clearTimeout(this.hoverExpandTimer);
		this.hoverExpandTimer = null;
	}

	private scheduleRender(): void {
		if (this.destroyed || this.pendingRenderFrame !== null) return;
		const win = this.presentation?.window ?? this.hostEl.ownerDocument.defaultView ?? window;
		this.pendingRenderFrame = win.requestAnimationFrame(() => {
			this.pendingRenderFrame = null;
			this.render();
		});
	}

	private render(): void {
		if (this.pendingRenderFrame !== null) {
			const win = this.presentation?.window ?? this.hostEl.ownerDocument.defaultView ?? window;
			win.cancelAnimationFrame(this.pendingRenderFrame);
			this.pendingRenderFrame = null;
		}
		if (this.destroyed || !this.presentation) return;

		const nextHasHistory = this.presentation.hasHistory;
		const historyChanged = nextHasHistory !== this.hasHistory;
		if (historyChanged) {
			this.hasHistory = nextHasHistory;
			this.applyHistoryExpanded();
		}

		const title = this.presentation.sessionTitle?.trim() || 'New chat';
		if (title !== this.lastTitle) {
			this.lastTitle = title;
			this.disclosureEl.setAttribute('title', title);
		}

		const preview = this.hasHistory
			? formatZenActivityPreview(this.presentation.activity)
			: this.presentation.connectionHint ?? { text: title, tone: 'idle' as const };
		const nextIcon = 'icon' in preview && preview.icon ? preview.icon : null;
		const textChanged = preview.text !== this.lastPreviewText;
		const iconPresenceChanged = (nextIcon !== null) !== (this.lastPreviewIcon !== null);

		if (textChanged) {
			this.lastPreviewText = preview.text;
			this.previewEl.setText(preview.text);
		}
		if (nextIcon !== this.lastPreviewIcon) {
			this.lastPreviewIcon = nextIcon;
			this.previewIconEl.toggleClass('antidian-hidden', nextIcon === null);
			if (nextIcon !== null) {
				this.previewIconEl.empty();
				setIcon(this.previewIconEl, nextIcon);
			}
		}
		if (preview.tone !== this.lastTone) {
			this.lastTone = preview.tone;
			this.rootEl.dataset.tone = preview.tone;
		}
		const liveStatus =
			preview.tone === 'action-required' || preview.tone === 'error'
				? preview.text
				: '';
		if (this.statusEl.textContent !== liveStatus) {
			this.statusEl.setText(liveStatus);
		}

		if (historyChanged || textChanged || iconPresenceChanged) {
			this.composerLayout.schedule();
			this.dock.refresh();
		}
	}

	private applyHistoryExpanded(focusDisclosure = true): void {
		const expanded = this.historyExpanded && this.hasHistory;
		// Hide the entire drawer for empty conversations so Zen opens as a single pill like Claudian.
		this.drawerEl.toggleClass('antidian-hidden', !this.hasHistory);
		this.historyEl.toggleClass('antidian-hidden', !expanded);
		if (
			expanded &&
			this.hasHistory &&
			this.hostEl.ownerDocument.activeElement === this.disclosureEl
		) {
			this.historyEl.focus({ preventScroll: true });
		}
		this.rootEl.toggleClass(EXPANDED_CLASS, expanded);
		this.disclosureEl.toggleClass('is-empty', !this.hasHistory);
		this.disclosureEl.setAttribute('aria-expanded', expanded ? 'true' : 'false');
		this.disclosureEl.setAttribute('aria-disabled', this.hasHistory ? 'false' : 'true');
		if (
			focusDisclosure &&
			!expanded &&
			this.hasHistory &&
			this.historyEl.contains(this.hostEl.ownerDocument.activeElement)
		) {
			this.disclosureEl.focus({ preventScroll: true });
		}
		this.chevronEl.toggleClass('antidian-hidden', !this.hasHistory);
		setIcon(this.chevronEl, expanded ? 'chevron-down' : 'chevron-up');
	}

	private onOutsidePointerDown = (e: PointerEvent): void => {
		if (!this.historyExpanded || !this.hasHistory) return;
		const target = e.target as Node | null;
		if (target) this.collapseOnLeave(target);
	};

	private collapseOnLeave(target: Node): void {
		if (!this.historyExpanded || !this.hasHistory) return;
		if (this.rootEl.contains(target)) return;
		if (target.instanceOf(Element) && target.closest(OWNED_OVERLAY_SELECTOR)) return;
		this.setHistoryExpanded(false, { focusDisclosure: false });
	}

	private isOwnedNode(node: EventTarget | null): node is Node {
		if (!node || typeof (node as { nodeType?: unknown }).nodeType !== 'number') return false;
		const domNode = node as Node;
		if (this.rootEl.contains(domNode)) return true;
		const drawerEl = this.hostEl.querySelector('.antidian-session-drawer');
		return Boolean(drawerEl?.contains(domNode));
	}

	private resolveEditingTarget(
		eventTarget: EventTarget | null,
	): HTMLInputElement | HTMLTextAreaElement | null {
		if (isEditableTarget(eventTarget) && this.isOwnedNode(eventTarget)) {
			return eventTarget;
		}
		const activeEl = this.hostEl.ownerDocument.activeElement;
		if (isEditableTarget(activeEl) && this.isOwnedNode(activeEl)) {
			return activeEl;
		}
		return null;
	}

	private getOwnedSelectionText(eventTarget: EventTarget | null): string {
		const sel = this.hostEl.ownerDocument.getSelection();
		if (!sel || sel.isCollapsed) return '';
		const anchorOwned = this.isOwnedNode(sel.anchorNode);
		const focusOwned = this.isOwnedNode(sel.focusNode);
		if (!anchorOwned && !focusOwned && !this.isOwnedNode(eventTarget)) return '';
		return sel.toString();
	}

	private interceptEditingKeydown(
		e: KeyboardEvent,
		target: HTMLInputElement | HTMLTextAreaElement,
		shortcut: TextEditingShortcut,
	): void {
		e.preventDefault();
		e.stopImmediatePropagation();
		e.stopPropagation();
		if (this.handledShortcutEvents.has(e)) return;
		this.handledShortcutEvents.add(e);
		void handleBlockedEditingShortcut(target, shortcut);
	}

	private registerKeyScopeEditingShortcuts(): void {
		const bindings: [Modifier[], string, TextEditingShortcut][] = [
			[['Mod'], 'c', 'c'],
			[['Mod'], 'x', 'x'],
			[['Mod'], 'v', 'v'],
			[['Mod', 'Shift'], 'v', 'v'],
			[['Mod'], 'a', 'a'],
			[['Ctrl'], 'c', 'c'],
			[['Ctrl'], 'x', 'x'],
			[['Ctrl'], 'v', 'v'],
			[['Ctrl', 'Shift'], 'v', 'v'],
			[['Ctrl'], 'a', 'a'],
		];
		for (const [modifiers, key, shortcut] of bindings) {
			this.keyScope.register(modifiers, key, (evt: KeyboardEvent) => {
				if (evt.isComposing || evt.altKey) return undefined;
				const target = this.resolveEditingTarget(evt.target);
				if (target) {
					this.interceptEditingKeydown(evt, target, shortcut);
					return false;
				}
				if (shortcut === 'c') {
					const selectedText = this.getOwnedSelectionText(evt.target);
					if (selectedText) {
						evt.preventDefault();
						evt.stopPropagation();
						if (!this.handledShortcutEvents.has(evt)) {
							this.handledShortcutEvents.add(evt);
							writeTextToClipboard(selectedText);
						}
						return false;
					}
				}
				return undefined;
			});
		}
	}

	private readonly onWindowKeyDownCapture = (e: KeyboardEvent): void => {
		if (this.destroyed) return;
		const shortcut = getTextEditingShortcut(e);
		if (!shortcut) return;
		const target = this.resolveEditingTarget(e.target);
		if (target) {
			if (!this.scopePushed && this.rootEl.contains(target)) {
				this.pushScope();
			}
			this.interceptEditingKeydown(e, target, shortcut);
			return;
		}
		if (shortcut === 'c') {
			const selectedText = this.getOwnedSelectionText(e.target);
			if (selectedText) {
				e.preventDefault();
				e.stopImmediatePropagation();
				e.stopPropagation();
				if (!this.handledShortcutEvents.has(e)) {
					this.handledShortcutEvents.add(e);
					writeTextToClipboard(selectedText);
				}
			}
		}
	};

	private pushScope(): void {
		if (this.scopePushed) return;
		this.scopePushed = true;
		this.opts.app.keymap?.pushScope(this.keyScope);
	}

	private popScope(): void {
		if (!this.scopePushed) return;
		this.scopePushed = false;
		this.opts.app.keymap?.popScope(this.keyScope);
	}
}

export class ZenModeController {
	private readonly sources = new Map<ZenModeSource, () => void>();
	private readonly historyExpanded = new WeakMap<ZenModeSource, boolean>();
	private readonly loadRequested = new WeakSet<WorkspaceLeaf>();
	private focusOrder: ZenModeSource[] = [];
	private eventRefs: EventRef[] = [];
	private attachment: {
		source: ZenModeSource;
		panel: ZenModePanel;
		release: () => void;
	} | null = null;
	private hiddenSidebar: CollapsibleSplit | null = null;
	private listening = false;
	private reconciling = false;
	private reconcileAgain = false;
	private disposed = false;

	constructor(private readonly deps: ZenModeControllerDeps) {}

	start(): void {
		if (this.listening || this.disposed) return;
		const { workspace } = this.deps.app;
		workspace.onLayoutReady(() => {
			if (this.listening || this.disposed) return;
			this.listening = true;
			this.eventRefs.push(
				workspace.on('resize', () => this.reconcile()),
				workspace.on('layout-change', () => {
					this.reconcile();
					window.requestAnimationFrame(() => this.reconcile());
				}),
				workspace.on('css-change', () => this.reconcile()),
				workspace.on('active-leaf-change', (leaf) => this.handleActiveLeafChange(leaf)),
			);
			this.reconcile();
			window.requestAnimationFrame(() => this.reconcile());
		});
	}

	register(source: ZenModeSource): () => void {
		if (this.disposed || this.sources.has(source)) return () => undefined;
		this.sources.set(source, source.onZenPresentationChanged(() => this.reconcile()));
		this.reconcile();
		return () => this.unregister(source);
	}

	reconcile(): void {
		if (this.disposed) return;
		if (this.reconciling) {
			this.reconcileAgain = true;
			return;
		}
		this.reconciling = true;
		try {
			do {
				this.reconcileAgain = false;
				this.reconcileOnce();
			} while (this.reconcileAgain && !this.disposed);
		} finally {
			this.reconciling = false;
		}
	}

	hasActivePanel(): boolean {
		return this.attachment !== null;
	}

	hasHistory(): boolean {
		return Boolean(this.attachment?.panel.currentPresentation?.hasHistory);
	}

	toggleVisibility(): boolean {
		if (this.attachment) {
			this.hiddenSidebar = this.attachment.source.leaf.getRoot() as CollapsibleSplit;
			this.reconcile();
			return true;
		}
		if (!this.hiddenSidebar) return false;
		this.hiddenSidebar = null;
		this.reconcile();
		return this.attachment !== null;
	}

	toggleHistory(): boolean {
		if (!this.attachment?.panel.currentPresentation?.hasHistory) return false;
		this.attachment.panel.toggleHistoryExpanded();
		return true;
	}

	focusInput(): boolean {
		if (!this.attachment) return false;
		this.attachment.panel.focusInput();
		return true;
	}

	getActiveSource(): ZenModeSource | null {
		return this.attachment?.source ?? null;
	}

	openSessionSearch(): boolean {
		if (!this.attachment) return false;
		this.attachment.panel.currentPresentation?.openSessionMenu(
			this.attachment.panel.slots.searchTriggerEl,
			{ search: true },
		);
		return true;
	}

	startNewSession(): boolean {
		if (!this.attachment) return false;
		this.attachment.panel.currentPresentation?.startNewSession();
		return true;
	}

	cycleSource(): boolean {
		const eligible = this.eligibleSources();
		if (!this.attachment || eligible.length <= 1) return false;
		const idx = eligible.indexOf(this.attachment.source);
		const next = eligible[(idx + 1) % eligible.length];
		if (!next || next === this.attachment.source) return false;
		this.focusOrder = [...this.focusOrder.filter((s) => s !== next), next];
		this.detach();
		this.attach(next);
		next.getZenPresentation()?.focusPrompt();
		return true;
	}

	dispose(): void {
		if (this.disposed) return;
		this.detach();
		this.disposed = true;
		for (const ref of this.eventRefs) {
			this.deps.app.workspace.offref(ref);
		}
		this.eventRefs = [];
		for (const unsub of this.sources.values()) unsub();
		this.sources.clear();
		this.focusOrder = [];
	}

	private unregister(source: ZenModeSource): void {
		const unsub = this.sources.get(source);
		if (!unsub) return;
		this.sources.delete(source);
		this.focusOrder = this.focusOrder.filter((s) => s !== source);
		unsub();
		if (this.attachment?.source === source) this.detach();
		this.reconcile();
	}

	private handleActiveLeafChange(leaf: WorkspaceLeaf | null): void {
		const source = [...this.sources.keys()].find((s) => s.leaf === leaf);
		if (source) {
			this.focusOrder = [...this.focusOrder.filter((s) => s !== source), source];
		}
		this.reconcile();
	}

	private canPresent(): boolean {
		return this.listening && !Platform.isMobile && this.deps.isEnabled();
	}

	private reconcileOnce(): void {
		if (this.hiddenSidebar?.collapsed !== true) this.hiddenSidebar = null;
		const target = this.hiddenSidebar ? null : this.selectSource();
		const canCycle = this.eligibleSources().length > 1;
		if (this.attachment && this.attachment.source === target) {
			this.attachment.panel.bind(target.getZenPresentation(), canCycle);
			return;
		}
		this.detach();
		if (target) this.attach(target);
		else this.loadDeferredSource();
	}

	private eligibleSources(): ZenModeSource[] {
		if (!this.canPresent()) return [];
		return [...this.sources.keys()].filter(
			(s) => Boolean(s.getZenPresentation()) && this.isInCollapsedSidebar(s.leaf),
		);
	}

	private selectSource(): ZenModeSource | null {
		const eligible = this.eligibleSources();
		if (eligible.length === 0) return null;
		const current = this.attachment?.source;
		if (current && eligible.includes(current)) return current;
		for (let i = this.focusOrder.length - 1; i >= 0; i--) {
			const candidate = this.focusOrder[i];
			if (candidate && eligible.includes(candidate)) return candidate;
		}
		return eligible[0] ?? null;
	}

	private isInCollapsedSidebar(leaf: WorkspaceLeaf): boolean {
		const { leftSplit, rightSplit } = this.deps.app.workspace;
		const root = leaf.getRoot();
		if (root !== leftSplit && root !== rightSplit) return false;
		return (root as CollapsibleSplit).collapsed === true;
	}

	private loadDeferredSource(): void {
		if (!this.canPresent()) return;
		const alreadyRegistered = [...this.sources.keys()].some((s) =>
			this.isInCollapsedSidebar(s.leaf),
		);
		if (alreadyRegistered) return;
		const leaf = this.deps.app.workspace
			.getLeavesOfType(this.deps.viewType)
			.find(
				(candidate) =>
					candidate.isDeferred &&
					!this.loadRequested.has(candidate) &&
					this.isInCollapsedSidebar(candidate),
			);
		if (!leaf) return;
		this.loadRequested.add(leaf);
		void leaf.loadIfDeferred?.().catch(() => undefined);
	}

	private attach(source: ZenModeSource): void {
		const presentation = source.getZenPresentation();
		const hostEl = findCentralWorkspaceHost(this.deps.app);
		if (!presentation || !hostEl) return;

		const panel = new ZenModePanel(hostEl, {
			app: this.deps.app,
			parentScope: source.scope ?? this.deps.app.scope,
			historyExpanded: this.historyExpanded.get(source) ?? false,
			onHistoryExpandedChange: (expanded) => this.historyExpanded.set(source, expanded),
			position: this.deps.getPosition(),
			onPositionChange: (pos) => this.deps.savePosition(pos),
			onCycleSource: () => {
				this.cycleSource();
			},
		});
		const release = source.attachZenPresentation(panel.slots);
		this.attachment = { source, panel, release };
		panel.bind(presentation, this.eligibleSources().length > 1);
	}

	private detach(): void {
		const current = this.attachment;
		if (!current) return;
		this.attachment = null;
		const pres = current.panel.currentPresentation;
		const scroll = pres ? pres.captureScroll() : null;
		try {
			current.release();
		} finally {
			current.panel.destroy();
		}
		if (pres && scroll) {
			pres.restoreScroll(scroll);
			pres.window.requestAnimationFrame(() => {
				if (this.attachment?.panel.currentPresentation === pres) return;
				pres.restoreScroll(scroll);
			});
		}
	}
}
