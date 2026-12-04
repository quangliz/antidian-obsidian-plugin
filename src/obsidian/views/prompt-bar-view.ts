import {
	App,
	Menu,
	Notice,
	TAbstractFile,
	TFile,
	arrayBufferToBase64,
	SearchResult,
	prepareFuzzySearch,
	renderResults,
	setIcon,
	setTooltip,
} from 'obsidian';
import type AntidianPlugin from '../../main';
import { ActiveContext } from '../../core/types/context';
import { PromptHistoryNavigator } from '../../core/context/prompt-history';
import { formatSelectionPillLabel } from '../../core/context/selection';
import type { QueuedTurnPayload } from '../../core/context/turn-queue';
import { MediaInput } from '../../core/types/model';
import type { PermissionMode } from '../../settings';
import { MenuGlider, attachNativeMenuGlider } from './menu-glider';
import { MediaPreviewModal } from './media-preview-modal';
import {
	MAX_ATTACHMENT_BYTES,
	isAttachableMime,
	mediaKind,
	mediaMimeForName,
	parseClipboardFilePaths,
	parseFileUriList,
	parseGnomeCopiedFiles,
} from './attachments';
import { promises as fsp } from 'fs';
import * as nodePath from 'path';
import {
	PromptChip,
	PromptChipKind,
	chipAtCaret,
	formatQuoteChipLabel,
	rebaseChips,
	segmentPrompt,
} from './prompt-chips';
import { formatSelectionBlock } from './user-message-format';
import { nextPermissionMode, permissionModeLabel } from './mode-cycle';
import type { AcpSessionSummary } from '../../core/models/antigravity-acp';
import {
	formatForkedTitle,
	formatRelativeTime,
	searchSessions,
	type SessionForkRelation,
} from './session-format';

export interface SelectionSnippet {
	text: string;
	filePath?: string;
	startLine?: number;
	endLine?: number;
}

export interface PromptBarCallbacks {
	/** `chips` are ranges of `text` inserted from autocomplete (@note, @source, /command). */
	onSend: (text: string, media: MediaInput[], chips: PromptChip[]) => void | Promise<void>;
	onQueue?: (item: QueuedTurnPayload) => void;
	onSteer?: (item: QueuedTurnPayload) => void | Promise<void>;
	onSteerQueued?: () => void | Promise<void>;
	onWithdrawQueued?: () => void;
	onClearQueued?: () => void;
	onCancel?: () => void;
	onOpenModelMenu: (anchorEl: HTMLElement) => void;
	onPermissionChange: (mode: PermissionMode) => void;
	getCurrentModelLabel: () => { name: string; effort?: string };
	getActiveContext: () => ActiveContext;
	getPromptHistory?: () => readonly string[];
	onStartNewSession?: () => void;
	listSessions?: () => Promise<AcpSessionSummary[]>;
	getCurrentSessionId?: () => string | null;
	getSessionForks?: () => Record<string, SessionForkRelation>;
	getSessionTitles?: () => Record<string, string>;
	getArchivedSessions?: () => string[];
	onSelectSession?: (session: AcpSessionSummary) => void | Promise<void>;
}

interface AutocompleteItem {
	key: string;
	name: string;
	aliases?: string[];
	desc: string;
	icon?: string;
	type: 'source' | 'file' | 'command';
	action?: () => void;
	/** Fuzzy match against `name`, used to highlight matched characters. */
	match?: SearchResult;
}

const MAX_AT_ITEMS = 8;

/** The bit of Electron's clipboard API used here (Obsidian is Electron; electron is external). */
interface ElectronClipboard {
	availableFormats(): string[];
	readBuffer(format: string): { toString(encoding: string): string };
}

/**
 * Files copied in a file manager, read straight from the OS clipboard. Chromium
 * hides `text/uri-list` / `x-special/gnome-copied-files` from paste events on
 * Linux and only exposes the path as plain text, so ask Electron directly.
 */
function readClipboardFilePaths(): string[] {
	try {
		// eslint-disable-next-line @typescript-eslint/no-require-imports -- electron is provided by Obsidian at runtime and has no ES module entry here
		const { clipboard } = require('electron') as { clipboard?: ElectronClipboard };
		if (!clipboard) return [];
		const formats = clipboard.availableFormats();
		if (formats.includes('x-special/gnome-copied-files')) {
			const paths = parseGnomeCopiedFiles(clipboard.readBuffer('x-special/gnome-copied-files').toString('utf8'));
			if (paths.length > 0) return paths;
		}
		if (formats.includes('text/uri-list')) {
			return parseFileUriList(clipboard.readBuffer('text/uri-list').toString('utf8'));
		}
	} catch {
		// Not running in Electron, or the format can't be read.
	}
	return [];
}


/** Images and videos with data show as a preview tile instead of a chip. */
function isPreviewable(item: MediaInput): boolean {
	return Boolean(item.data) && (item.type === 'image' || item.type === 'video');
}

const PERMISSION_MODES: { value: PermissionMode; label: string; desc: string; icon: string }[] = [
	{ value: 'ask', label: 'Ask', desc: 'Approve changes before they are applied', icon: 'lock' },
	{ value: 'plan', label: 'Plan', desc: 'Read-only proposals', icon: 'shield' },
	{ value: 'auto', label: 'Auto', desc: 'Apply valid changes automatically', icon: 'unlock' },
];

interface ContextMenuItem {
	key: string;
	label: string;
	icon: string;
	badge?: string;
	disabled?: boolean;
	action: () => void;
}

/* Violet palette sampled from assets/logo.png */
const OBSIDIAN_CRYSTAL_STOPS = [
	'rgba(69, 27, 158, 0.85)',   // Inner fold shadow
	'rgba(98, 46, 211, 0.9)',    // Deep left leg
	'rgba(139, 76, 245, 0.95)',  // Right face
	'rgba(216, 193, 250, 1.0)',  // Light center highlight
	'rgba(185, 145, 252, 0.98)', // Lavender crown
	'rgba(139, 76, 245, 0.95)',  // Right face
	'rgba(69, 27, 158, 0.85)',   // Inner fold shadow
];

const SESSIONS_COMMAND: AutocompleteItem = {
	key: 'sessions',
	name: '/sessions',
	aliases: ['resume'],
	desc: 'Switch or resume a past conversation',
	icon: 'history',
	type: 'command',
};

const NEW_COMMAND: AutocompleteItem = {
	key: 'new',
	name: '/new',
	aliases: ['clear'],
	desc: 'Start a fresh conversation',
	icon: 'square-pen',
	type: 'command',
};

const CLEAR_COMMAND: AutocompleteItem = {
	key: 'clear',
	name: '/clear',
	desc: 'Start a fresh conversation session',
	icon: 'trash-2',
	type: 'command',
};

export class PromptBarView {
	private app: App;
	private plugin: AntidianPlugin;
	private callbacks: PromptBarCallbacks;

	private rootEl: HTMLElement;
	private composerAnchorEl!: HTMLElement;
	private cardEl!: HTMLElement;
	private canvasEl!: HTMLCanvasElement;
	private queueStripEl!: HTMLElement;
	private mediaTrayEl!: HTMLElement;
	private inputEl!: HTMLTextAreaElement;
	/** Paints chip backgrounds behind the textarea text (same metrics as the textarea). */
	private highlightEl!: HTMLElement;
	/** Ranges inserted via autocomplete; only these render as chips. */
	private chips: PromptChip[] = [];
	/** Textarea value the chips are anchored to. */
	private chipsText = '';
	private measureEl!: HTMLElement;
	private controlsRowEl!: HTMLElement;
	private fileInputEl!: HTMLInputElement;

	private plusBtnEl!: HTMLButtonElement;
	private modelPillEl!: HTMLElement;
	private modelPillLabelEl!: HTMLElement;
	private activeNotePillEl!: HTMLElement;
	private activeNoteLabelEl!: HTMLElement;
	private selectionContextPillEl!: HTMLElement;
	private selectionContextLabelEl!: HTMLElement;
	private canvasContextPillEl!: HTMLElement;
	private canvasContextLabelEl!: HTMLElement;
	private browserContextPillEl!: HTMLElement;
	private browserContextLabelEl!: HTMLElement;
	private permissionPillEl!: HTMLElement;
	private permissionIconEl!: HTMLElement;
	private permissionLabelEl!: HTMLElement;
	private permissionMenu: Menu | null = null;
	private permissionMenuHiddenAt = 0;
	private permissionFlashTimer: number | null = null;
	private onDocPointerDown = (e: PointerEvent): void => {
		const target = e.target as HTMLElement;
		if (
			this.contextMenuEl &&
			!target.closest('.antidian-context-menu') &&
			!target.closest('.antidian-promptbar-btn-plus')
		) {
			this.closePlusMenu();
		}
		if (
			this.menuContainerEl &&
			!target.closest('.antidian-promptbar-autocomplete') &&
			!target.closest('.antidian-promptbar-btn-plus')
		) {
			this.closeAutocompleteMenu();
		}
		if (
			this.sessionPickerEl &&
			!target.closest('.antidian-session-picker')
		) {
			this.closeSessionPicker();
		}
	};
	private queueActionBtnEl!: HTMLButtonElement;
	private sendBtnEl!: HTMLButtonElement;

	private contextMenuEl: HTMLElement | null = null;
	private menuContainerEl: HTMLElement | null = null;
	private sessionPickerEl: HTMLElement | null = null;
	private gliderEl: HTMLElement | null = null;
	private menuRowEls: HTMLElement[] = [];

	private stagedMedia: MediaInput[] = [];
	private stagedSelections: SelectionSnippet[] = [];
	/** Running collapse of the emptied media tray, if any. */
	private trayCollapse: Animation | null = null;
	/** Running open / grow of the media tray, if any. */
	private trayResize: Animation | null = null;
	private isMenuDismissed = false;
	private activeRowIndex = 0;
	private isGliderEngaged = false;
	private includeActiveNote = true;
	private includeSelectionContext = true;
	private includeCanvasContext = true;
	private includeBrowserContext = true;
	private isSending = false;
	private promptHistory: PromptHistoryNavigator;

	private animFrameId: number | null = null;
	private isSweeping = false;

	constructor(
		containerEl: HTMLElement,
		app: App,
		plugin: AntidianPlugin,
		callbacks: PromptBarCallbacks,
	) {
		this.app = app;
		this.plugin = plugin;
		this.callbacks = callbacks;
		this.rootEl = containerEl;
		this.promptHistory = new PromptHistoryNavigator(
			() => this.callbacks.getPromptHistory?.() ?? [],
		);

		this.render();
		this.setupEventListeners();
	}

	public destroy(): void {
		if (this.animFrameId !== null) {
			window.cancelAnimationFrame(this.animFrameId);
			this.animFrameId = null;
		}
		if (this.permissionFlashTimer !== null) {
			window.clearTimeout(this.permissionFlashTimer);
			this.permissionFlashTimer = null;
		}
		this.rootEl.doc.removeEventListener('pointerdown', this.onDocPointerDown);
		this.closePlusMenu();
		this.closeAutocompleteMenu();
		this.closeSessionPicker();
		this.closePermissionMenu();
	}

	public getStagedMedia(): MediaInput[] {
		return [...this.stagedMedia];
	}

	public clearStagedMedia(): void {
		this.stagedMedia = [];
		this.stagedSelections = [];
		this.renderMediaTray();
		this.updateSendButtonState();
	}

	public addSelection(snippet: SelectionSnippet): void {
		const trimmed = snippet.text.trim();
		if (!trimmed) return;
		const normalized: SelectionSnippet = {
			...snippet,
			text: trimmed,
		};
		const duplicate = this.stagedSelections.some(
			(s) =>
				s.filePath === normalized.filePath &&
				s.startLine === normalized.startLine &&
				s.endLine === normalized.endLine &&
				s.text === normalized.text,
		);
		if (!duplicate) {
			this.stagedSelections.push(normalized);
			this.renderMediaTray();
			this.updateSendButtonState();
		}
		this.focus();
	}

	/** Inserts selected response text as an inline quote chip in the input field. */
	public addQuote(text: string): void {
		if (!this.inputEl) return;
		const label = formatQuoteChipLabel(text);
		if (!label) return;
		const current = this.inputEl.value;
		const needsSpace = current.length > 0 && !/\s$/.test(current);
		this.insertChip(`${current}${needsSpace ? ' ' : ''}`, label, 'quote');
		this.closeAutocompleteMenu();
		this.closePlusMenu();
		this.adjustTextareaHeight();
		this.updateSendButtonState();
		this.inputEl.scrollTop = this.inputEl.scrollHeight;
		if (this.highlightEl) {
			this.highlightEl.scrollTop = this.inputEl.scrollTop;
		}
		this.focus();
	}

	public getText(): string {
		return this.inputEl?.value ?? '';
	}

	public setText(value: string): void {
		if (this.inputEl) {
			this.inputEl.value = value;
			this.chips = [];
			this.syncChips();
			this.adjustTextareaHeight();
			this.updateSendButtonState();
		}
	}

	public resetPromptHistory(): void {
		this.promptHistory.reset();
	}

	public restoreDraft(item: QueuedTurnPayload): void {
		if (!this.inputEl) return;
		const existing = this.inputEl.value;
		const nextDraft = existing.trim() && item.rawDraft.trim()
			? `${item.rawDraft}\n\n${existing}`
			: item.rawDraft || existing;
		this.inputEl.value = nextDraft;
		this.chips = [];
		this.syncChips();
		if (item.media.length > 0) {
			this.stagedMedia.push(...item.media);
		}
		if (item.selections.length > 0) {
			this.stagedSelections.push(...item.selections);
		}
		this.renderMediaTray();
		this.adjustTextareaHeight();
		this.updateSendButtonState();
		this.focus();
	}

	public setQueuedPrompt(item: QueuedTurnPayload | null): void {
		if (!this.queueStripEl) return;
		this.queueStripEl.empty();
		if (!item) {
			this.queueStripEl.addClass('antidian-hidden');
			return;
		}
		this.queueStripEl.removeClass('antidian-hidden');
		const badge = this.queueStripEl.createSpan({
			cls: 'antidian-queue-badge',
			text: 'Queued',
		});
		setTooltip(badge, 'Will send automatically after the current response finishes');

		const previewParts: string[] = [];
		const trimmed = item.rawDraft.replace(/\s+/g, ' ').trim();
		if (trimmed) previewParts.push(trimmed);
		if (item.media.length > 0) {
			previewParts.push(
				`${item.media.length} attachment${item.media.length === 1 ? '' : 's'}`,
			);
		}
		if (item.selections.length > 0) {
			previewParts.push(
				`${item.selections.length} selection${item.selections.length === 1 ? '' : 's'}`,
			);
		}
		this.queueStripEl.createSpan({
			cls: 'antidian-queue-preview',
			text: previewParts.join(' · ') || 'Message',
		});

		const actions = this.queueStripEl.createDiv({ cls: 'antidian-queue-actions' });
		const steerBtn = actions.createEl('button', {
			cls: 'antidian-queue-btn',
			attr: { type: 'button', 'aria-label': 'Steer running response with this message' },
		});
		setIcon(steerBtn, 'corner-down-right');
		setTooltip(steerBtn, 'Steer now');
		steerBtn.onclick = (e) => {
			e.stopPropagation();
			void this.callbacks.onSteerQueued?.();
		};

		const editBtn = actions.createEl('button', {
			cls: 'antidian-queue-btn',
			attr: { type: 'button', 'aria-label': 'Edit queued message' },
		});
		setIcon(editBtn, 'pencil');
		setTooltip(editBtn, 'Move back to input');
		editBtn.onclick = (e) => {
			e.stopPropagation();
			this.callbacks.onWithdrawQueued?.();
		};

		const clearBtn = actions.createEl('button', {
			cls: 'antidian-queue-btn',
			attr: { type: 'button', 'aria-label': 'Discard queued message' },
		});
		setIcon(clearBtn, 'x');
		setTooltip(clearBtn, 'Cancel queued message');
		clearBtn.onclick = (e) => {
			e.stopPropagation();
			this.callbacks.onClearQueued?.();
		};
	}

	public focus(): void {
		this.inputEl?.focus();
	}

	public refreshLayout(): void {
		this.adjustTextareaHeight();
	}

	public setRunning(running: boolean): void {
		this.isSending = running;
		if (!this.sendBtnEl) return;
		this.sendBtnEl.empty();
		if (running) {
			this.sendBtnEl.addClass('is-stop');
			this.sendBtnEl.removeClass('is-active');
			this.sendBtnEl.disabled = false;
			setIcon(this.sendBtnEl, 'square');
			setTooltip(this.sendBtnEl, 'Stop generating (Esc)');
			this.sendBtnEl.setAttribute('aria-label', 'Stop generating');
		} else {
			this.sendBtnEl.removeClass('is-stop');
			setIcon(this.sendBtnEl, 'arrow-right');
			setTooltip(this.sendBtnEl, 'Send message');
			this.sendBtnEl.setAttribute('aria-label', 'Send message');
		}
		this.updateSendButtonState();
	}

	public updateModelLabel(): void {
		if (!this.modelPillLabelEl) return;
		const { name, effort } = this.callbacks.getCurrentModelLabel();
		this.modelPillLabelEl.empty();
		this.modelPillLabelEl.createSpan({
			cls: 'antidian-promptbar-model-base',
			text: name,
		});
		if (effort) {
			this.modelPillLabelEl.createSpan({
				cls: 'antidian-promptbar-model-effort',
				text: effort,
			});
		}
	}

	public updateActiveNotePill(context?: ActiveContext): void {
		if (!this.activeNotePillEl || !this.activeNoteLabelEl) return;
		const ctx = context ?? this.callbacks.getActiveContext();
		const hasNote = Boolean(ctx.activeFile);
		const noteName = hasNote
			? ctx.activeFile?.replace(/\.md$/, '').split('/').pop() || 'Untitled'
			: 'No note';

		this.activeNoteLabelEl.setText(noteName);

		if (!hasNote) {
			this.activeNotePillEl.addClass('is-empty');
			this.activeNotePillEl.removeClass('is-active');
			this.activeNotePillEl.removeClass('is-inactive');
			this.activeNotePillEl.setAttribute('aria-label', 'No active note opened');
		} else {
			this.activeNotePillEl.removeClass('is-empty');

			if (this.includeActiveNote) {
				this.activeNotePillEl.addClass('is-active');
				this.activeNotePillEl.removeClass('is-inactive');
				this.activeNotePillEl.setAttribute(
					'aria-label',
					'Active note included in context (click to exclude)',
				);
			} else {
				this.activeNotePillEl.addClass('is-inactive');
				this.activeNotePillEl.removeClass('is-active');
				this.activeNotePillEl.setAttribute(
					'aria-label',
					'Active note excluded from context (click to include)',
				);
			}
		}

		this.updateExternalContextPills(ctx);
	}

	private updateExternalContextPills(ctx: ActiveContext): void {
		if (this.selectionContextPillEl && this.selectionContextLabelEl) {
			const selected = ctx.selection?.trim() ? ctx.selection : undefined;
			if (selected) {
				this.selectionContextPillEl.removeClass('antidian-hidden');
				this.selectionContextLabelEl.setText(formatSelectionPillLabel(selected));
				this.selectionContextPillEl.toggleClass('is-active', this.includeSelectionContext);
				this.selectionContextPillEl.toggleClass('is-inactive', !this.includeSelectionContext);
				const preview = selected.length > 160 ? `${selected.slice(0, 160)}…` : selected;
				setTooltip(
					this.selectionContextPillEl,
					this.includeSelectionContext
						? `Editor selection included (click to exclude):\n${preview}`
						: 'Editor selection excluded (click to include)',
				);
			} else {
				this.selectionContextPillEl.addClass('antidian-hidden');
			}
		}

		if (this.canvasContextPillEl && this.canvasContextLabelEl) {
			const canvas = ctx.canvasSelection;
			if (canvas && canvas.nodeIds.length > 0) {
				this.canvasContextPillEl.removeClass('antidian-hidden');
				this.canvasContextLabelEl.setText(
					`Canvas (${canvas.nodeIds.length})`,
				);
				this.canvasContextPillEl.toggleClass('is-active', this.includeCanvasContext);
				this.canvasContextPillEl.toggleClass('is-inactive', !this.includeCanvasContext);
				setTooltip(
					this.canvasContextPillEl,
					this.includeCanvasContext
						? `${canvas.canvasPath}: ${canvas.nodeIds.length} selected node(s) included (click to exclude)`
						: 'Canvas selection excluded (click to include)',
				);
			} else {
				this.canvasContextPillEl.addClass('antidian-hidden');
			}
		}

		if (this.browserContextPillEl && this.browserContextLabelEl) {
			const browser = ctx.browserSelection;
			if (browser && browser.text.trim()) {
				this.browserContextPillEl.removeClass('antidian-hidden');
				const label = browser.title?.trim() || 'Browser selection';
				this.browserContextLabelEl.setText(
					label.length > 22 ? `${label.slice(0, 22)}…` : label,
				);
				this.browserContextPillEl.toggleClass('is-active', this.includeBrowserContext);
				this.browserContextPillEl.toggleClass('is-inactive', !this.includeBrowserContext);
				setTooltip(
					this.browserContextPillEl,
					this.includeBrowserContext
						? `Selected browser text included${browser.url ? ` (${browser.url})` : ''} (click to exclude)`
						: 'Browser selection excluded (click to include)',
				);
			} else {
				this.browserContextPillEl.addClass('antidian-hidden');
			}
		}
	}

	public isContextIncluded(): boolean {
		return this.includeActiveNote;
	}

	public isSelectionContextIncluded(): boolean {
		return this.includeSelectionContext;
	}

	public isCanvasContextIncluded(): boolean {
		return this.includeCanvasContext;
	}

	public isBrowserContextIncluded(): boolean {
		return this.includeBrowserContext;
	}

	private getObsidianThemeStops(): string[] {
		const rootStyles = window.getComputedStyle(document.body);
		const accentRgb = rootStyles.getPropertyValue('--interactive-accent-rgb').trim();
		if (accentRgb) {
			const parts = accentRgb.split(',').map((v) => parseInt(v.trim(), 10));
			const r = parts[0];
			const g = parts[1];
			const b = parts[2];
			if (r !== undefined && g !== undefined && b !== undefined && !isNaN(r) && !isNaN(g) && !isNaN(b)) {
				const darkR = Math.max(0, Math.floor(r * 0.45));
				const darkG = Math.max(0, Math.floor(g * 0.4));
				const darkB = Math.min(255, Math.floor(b * 1.15 + 30));

				const brightR = Math.min(255, Math.floor(r * 1.25 + 35));
				const brightG = Math.min(255, Math.floor(g * 1.25 + 35));
				const brightB = Math.min(255, Math.floor(b * 1.05 + 20));

				const glowR = Math.min(255, Math.floor(r * 1.45 + 60));
				const glowG = Math.min(255, Math.floor(g * 1.45 + 60));
				const glowB = Math.min(255, Math.floor(b * 1.05 + 30));

				return [
					`rgba(${darkR}, ${darkG}, ${darkB}, 0.85)`,
					`rgba(${r}, ${g}, ${b}, 0.9)`,
					`rgba(${brightR}, ${brightG}, ${brightB}, 0.95)`,
					`rgba(${glowR}, ${glowG}, ${glowB}, 1.0)`,
					`rgba(${brightR}, ${brightG}, ${brightB}, 0.95)`,
					`rgba(${r}, ${g}, ${b}, 0.9)`,
					`rgba(${darkR}, ${darkG}, ${darkB}, 0.85)`,
				];
			}
		}
		return OBSIDIAN_CRYSTAL_STOPS;
	}

	/**
	 * Plays the smooth rainbow sweep animation across the card interior.
	 */
	public playRainbowSweep(): void {
		if (this.isSweeping) return;
		if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

		const canvas = this.canvasEl;
		if (!canvas) return;
		const ctx = canvas.getContext('2d');
		if (!ctx) return;

		const rect = canvas.getBoundingClientRect();
		const dpr = window.devicePixelRatio || 1;
		canvas.width = rect.width * dpr;
		canvas.height = rect.height * dpr;
		ctx.scale(dpr, dpr);

		this.isSweeping = true;
		const startTime = performance.now();
		const duration = 580; // ms
		const stops = this.getObsidianThemeStops();

		const renderFrame = (now: number) => {
			const elapsed = now - startTime;
			const progress = Math.min(1, elapsed / duration);

			ctx.clearRect(0, 0, rect.width, rect.height);

			if (progress < 1) {
				// Sweep position from -0.3 to 1.3
				const sweepPos = -0.3 + progress * 1.6;
				const gradientWidth = rect.width * 0.95;
				const x0 = sweepPos * rect.width - gradientWidth / 2;
				const x1 = x0 + gradientWidth;

				// Ease out expo opacity envelope
				const alphaEnvelope =
					progress < 0.15
						? progress / 0.15
						: Math.pow(1 - (progress - 0.15) / 0.85, 2);

				const gradient = ctx.createLinearGradient(x0, 0, x1, 0);
				for (let i = 0; i < stops.length; i++) {
					const stopPos = i / (stops.length - 1);
					gradient.addColorStop(stopPos, stops[i] ?? 'transparent');
				}

				ctx.save();
				ctx.globalAlpha = Math.min(0.32, alphaEnvelope * 0.42);
				ctx.fillStyle = gradient;
				ctx.fillRect(0, 0, rect.width, rect.height);
				ctx.restore();

				this.animFrameId = window.requestAnimationFrame(renderFrame);
			} else {
				ctx.clearRect(0, 0, rect.width, rect.height);
				this.isSweeping = false;
				this.animFrameId = null;
			}
		};

		this.animFrameId = window.requestAnimationFrame(renderFrame);
	}

	private render(): void {
		this.composerAnchorEl = this.rootEl.createDiv({
			cls: 'antidian-promptbar-anchor',
		});

		// Hidden file input for media uploads
		this.fileInputEl = this.composerAnchorEl.createEl('input', {
			attr: {
				type: 'file',
				accept: 'image/*,video/*,audio/*',
				multiple: 'true',
				style: 'display: none;',
			},
		});
		this.fileInputEl.onchange = () => {
			if (this.fileInputEl?.files) {
				for (let i = 0; i < this.fileInputEl.files.length; i++) {
					const file = this.fileInputEl.files[i];
					if (file) void this.addMediaFile(file);
				}
				this.fileInputEl.value = '';
			}
		};

		// Outer shell (Antigravity-style context strip + composer card)
		const shellEl = this.composerAnchorEl.createDiv({
			cls: 'antidian-promptbar-shell',
		});
		this.setupDropZone(shellEl);

		// Top context bar (active note + canvas + browser toggles)
		const contextBarEl = shellEl.createDiv({
			cls: 'antidian-promptbar-context-bar',
		});
		this.activeNotePillEl = contextBarEl.createDiv({
			cls: 'antidian-promptbar-note-pill',
			attr: {
				role: 'button',
				tabindex: '0',
				'aria-label': 'Toggle active note context',
			},
		});
		const noteIcon = this.activeNotePillEl.createSpan({
			cls: 'antidian-promptbar-note-icon',
		});
		setIcon(noteIcon, 'file-text');
		this.activeNoteLabelEl = this.activeNotePillEl.createSpan({
			cls: 'antidian-promptbar-note-label',
			text: 'No note',
		});
		this.activeNotePillEl.onclick = (e) => {
			e.stopPropagation();
			this.toggleActiveNote();
		};
		this.activeNotePillEl.onkeydown = (e) => {
			if (e.key === 'Enter' || e.key === ' ') {
				e.preventDefault();
				this.toggleActiveNote();
			}
		};

		this.selectionContextPillEl = contextBarEl.createDiv({
			cls: 'antidian-promptbar-note-pill antidian-promptbar-ext-pill antidian-promptbar-selection-pill antidian-hidden',
			attr: {
				role: 'button',
				tabindex: '0',
				'aria-label': 'Toggle editor selection context',
			},
		});
		const selectionIcon = this.selectionContextPillEl.createSpan({
			cls: 'antidian-promptbar-note-icon',
		});
		setIcon(selectionIcon, 'text-select');
		this.selectionContextLabelEl = this.selectionContextPillEl.createSpan({
			cls: 'antidian-promptbar-note-label',
		});
		const selectionClose = this.selectionContextPillEl.createSpan({
			cls: 'antidian-promptbar-ext-close',
		});
		setIcon(selectionClose, 'x');
		this.selectionContextPillEl.onclick = (e) => {
			e.stopPropagation();
			this.includeSelectionContext = !this.includeSelectionContext;
			this.updateActiveNotePill();
		};
		this.selectionContextPillEl.onkeydown = (e) => {
			if (e.key === 'Enter' || e.key === ' ') {
				e.preventDefault();
				this.includeSelectionContext = !this.includeSelectionContext;
				this.updateActiveNotePill();
			}
		};

		this.canvasContextPillEl = contextBarEl.createDiv({
			cls: 'antidian-promptbar-note-pill antidian-promptbar-ext-pill antidian-hidden',
			attr: {
				role: 'button',
				tabindex: '0',
				'aria-label': 'Toggle canvas selection context',
			},
		});
		const canvasIcon = this.canvasContextPillEl.createSpan({
			cls: 'antidian-promptbar-note-icon',
		});
		setIcon(canvasIcon, 'layout-dashboard');
		this.canvasContextLabelEl = this.canvasContextPillEl.createSpan({
			cls: 'antidian-promptbar-note-label',
		});
		const canvasClose = this.canvasContextPillEl.createSpan({
			cls: 'antidian-promptbar-ext-close',
		});
		setIcon(canvasClose, 'x');
		this.canvasContextPillEl.onclick = (e) => {
			e.stopPropagation();
			this.includeCanvasContext = !this.includeCanvasContext;
			this.updateActiveNotePill();
		};
		this.canvasContextPillEl.onkeydown = (e) => {
			if (e.key === 'Enter' || e.key === ' ') {
				e.preventDefault();
				this.includeCanvasContext = !this.includeCanvasContext;
				this.updateActiveNotePill();
			}
		};

		this.browserContextPillEl = contextBarEl.createDiv({
			cls: 'antidian-promptbar-note-pill antidian-promptbar-ext-pill antidian-hidden',
			attr: {
				role: 'button',
				tabindex: '0',
				'aria-label': 'Toggle browser selection context',
			},
		});
		const browserIcon = this.browserContextPillEl.createSpan({
			cls: 'antidian-promptbar-note-icon',
		});
		setIcon(browserIcon, 'globe');
		this.browserContextLabelEl = this.browserContextPillEl.createSpan({
			cls: 'antidian-promptbar-note-label',
		});
		const browserClose = this.browserContextPillEl.createSpan({
			cls: 'antidian-promptbar-ext-close',
		});
		setIcon(browserClose, 'x');
		this.browserContextPillEl.onclick = (e) => {
			e.stopPropagation();
			this.includeBrowserContext = !this.includeBrowserContext;
			this.updateActiveNotePill();
		};
		this.browserContextPillEl.onkeydown = (e) => {
			if (e.key === 'Enter' || e.key === ' ') {
				e.preventDefault();
				this.includeBrowserContext = !this.includeBrowserContext;
				this.updateActiveNotePill();
			}
		};

		this.updateActiveNotePill();

		// The PromptBar Composer Card
		this.cardEl = shellEl.createDiv({
			cls: 'antidian-promptbar-card',
		});

		// Canvas for rainbow sweep animation
		this.canvasEl = this.cardEl.createEl('canvas', {
			cls: 'antidian-promptbar-canvas',
			attr: { 'aria-hidden': 'true' },
		});

		// Measure span for calculating text wrapping width
		this.measureEl = this.cardEl.createSpan({
			cls: 'antidian-promptbar-measure',
			attr: { 'aria-hidden': 'true' },
		});

		// Queued follow-up strip
		this.queueStripEl = this.cardEl.createDiv({
			cls: 'antidian-queue-strip antidian-hidden',
		});

		// Media tray (chips for attachments)
		this.mediaTrayEl = this.cardEl.createDiv({
			cls: 'antidian-promptbar-media-tray antidian-hidden',
		});

		// Main Textarea, over a mirror that draws chips for autocompleted items.
		const inputWrapEl = this.cardEl.createDiv({ cls: 'antidian-promptbar-input-wrap' });
		this.highlightEl = inputWrapEl.createDiv({
			cls: 'antidian-promptbar-highlight',
			attr: { 'aria-hidden': 'true' },
		});
		this.inputEl = inputWrapEl.createEl('textarea', {
			cls: 'antidian-promptbar-textarea',
			attr: {
				placeholder: 'Ask anything, @ to mention, / for actions',
				rows: '1',
				'aria-label': 'Prompt input',
			},
		});

		// Controls row
		this.controlsRowEl = this.cardEl.createDiv({
			cls: 'antidian-promptbar-controls',
		});

		// --- Left Controls ---
		const leftControls = this.controlsRowEl.createDiv({
			cls: 'antidian-promptbar-controls-left',
		});

		// Plus button (+)
		this.plusBtnEl = leftControls.createEl('button', {
			cls: 'antidian-promptbar-btn-plus',
			attr: { type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false' },
		});
		setIcon(this.plusBtnEl, 'plus');
		setTooltip(this.plusBtnEl, 'Add context');
		this.plusBtnEl.onclick = (e) => {
			e.stopPropagation();
			this.togglePlusMenu();
		};

		// Model pill
		this.modelPillEl = leftControls.createDiv({
			cls: 'antidian-promptbar-model-pill',
			attr: {
				role: 'button',
				tabindex: '0',
				'aria-label': 'Choose model',
			},
		});
		this.modelPillLabelEl = this.modelPillEl.createSpan({
			cls: 'antidian-promptbar-model-name',
		});
		this.updateModelLabel();
		const modelChevron = this.modelPillEl.createSpan({
			cls: 'antidian-promptbar-chevron',
		});
		setIcon(modelChevron, 'chevron-down');
		this.modelPillEl.onclick = (e) => {
			e.stopPropagation();
			this.closePlusMenu();
			this.closeAutocompleteMenu();
			this.callbacks.onOpenModelMenu(this.modelPillEl);
		};

		// --- Right Controls ---
		const rightControls = this.controlsRowEl.createDiv({
			cls: 'antidian-promptbar-controls-right',
		});

		// Permission mode pill
		this.permissionPillEl = rightControls.createDiv({
			cls: 'antidian-promptbar-model-pill antidian-promptbar-permission-pill',
			attr: {
				role: 'button',
				tabindex: '0',
				'aria-label': 'Choose permission mode',
				'aria-haspopup': 'menu',
				'aria-expanded': 'false',
			},
		});
		this.permissionIconEl = this.permissionPillEl.createSpan({
			cls: 'antidian-promptbar-perm-icon',
		});
		this.permissionLabelEl = this.permissionPillEl.createSpan({
			cls: 'antidian-promptbar-model-name',
		});
		this.updatePermissionPill();
		const permissionChevron = this.permissionPillEl.createSpan({
			cls: 'antidian-promptbar-chevron',
		});
		setIcon(permissionChevron, 'chevron-down');
		this.permissionPillEl.onclick = (e) => {
			e.stopPropagation();
			this.closePlusMenu();
			this.closeAutocompleteMenu();
			this.togglePermissionMenu();
		};
		this.permissionPillEl.onkeydown = (e) => {
			if (e.key === 'Enter' || e.key === ' ') {
				e.preventDefault();
				this.togglePermissionMenu();
			} else if (e.key === 'Escape') {
				this.closePermissionMenu();
			}
		};

		// Queue / Steer button (shown while a turn is running and draft is non-empty)
		this.queueActionBtnEl = rightControls.createEl('button', {
			cls: 'antidian-promptbar-btn-queue antidian-hidden',
			attr: { type: 'button', 'aria-label': 'Queue message' },
		});
		setIcon(this.queueActionBtnEl, 'list-plus');
		setTooltip(this.queueActionBtnEl, 'Queue message (Enter) · Steer now (Ctrl/Cmd+Enter)');
		this.queueActionBtnEl.onclick = (e) => {
			if (e.ctrlKey || e.metaKey || e.shiftKey) {
				void this.triggerSteer();
			} else {
				this.triggerQueue();
			}
		};

		// Circular Send / Stop button
		this.sendBtnEl = rightControls.createEl('button', {
			cls: 'antidian-promptbar-btn-send',
			attr: { type: 'button', disabled: 'true', 'aria-label': 'Send message' },
		});
		setIcon(this.sendBtnEl, 'arrow-right');
		setTooltip(this.sendBtnEl, 'Send message');
		this.sendBtnEl.onclick = () => {
			if (this.isSending) {
				this.callbacks.onCancel?.();
			} else {
				void this.triggerSend();
			}
		};

		this.updateSendButtonState();
	}

	private setupEventListeners(): void {
		this.inputEl.addEventListener('scroll', () => {
			this.highlightEl.scrollTop = this.inputEl.scrollTop;
		});

		this.inputEl.addEventListener('input', () => {
			this.promptHistory.reset();
			this.syncChips();
			this.isMenuDismissed = false;
			this.closePlusMenu();
			this.adjustTextareaHeight();
			this.updateSendButtonState();
			this.checkAndRenderAutocomplete();
		});

		this.inputEl.addEventListener('keydown', (e: KeyboardEvent) => {
			if ((e.key === 'Backspace' || e.key === 'Delete') && this.deleteChipAtCaret(e.key)) {
				e.preventDefault();
				return;
			}
			if (this.contextMenuEl && e.key === 'Escape') {
				e.preventDefault();
				this.closePlusMenu();
				return;
			}
			if (this.menuContainerEl) {
				const rowsCount = this.menuRowEls.length;
				if (e.key === 'ArrowDown') {
					e.preventDefault();
					this.isGliderEngaged = true;
					this.activeRowIndex = (this.activeRowIndex + 1) % rowsCount;
					this.updateGliderPosition();
					return;
				}
				if (e.key === 'ArrowUp') {
					e.preventDefault();
					this.isGliderEngaged = true;
					this.activeRowIndex = (this.activeRowIndex - 1 + rowsCount) % rowsCount;
					this.updateGliderPosition();
					return;
				}
				if (e.key === 'Enter' && !e.shiftKey) {
					e.preventDefault();
					const activeRow = this.menuRowEls[this.activeRowIndex];
					if (activeRow) {
						activeRow.click();
					}
					return;
				}
				if (e.key === 'Tab') {
					e.preventDefault();
					const activeRow = this.menuRowEls[this.activeRowIndex];
					if (activeRow) {
						activeRow.click();
					}
					return;
				}
				if (e.key === 'Escape') {
					e.preventDefault();
					this.isMenuDismissed = true;
					this.closeAutocompleteMenu();
					return;
				}
			}

			if (
				e.key === 'Tab' &&
				e.shiftKey &&
				!e.ctrlKey &&
				!e.metaKey &&
				!e.altKey &&
				!e.isComposing &&
				!this.menuContainerEl &&
				!this.contextMenuEl &&
				!this.permissionMenu
			) {
				e.preventDefault();
				this.cyclePermissionMode();
				return;
			}

			if (
				!this.menuContainerEl &&
				!this.contextMenuEl &&
				!this.permissionMenu &&
				!e.isComposing &&
				!e.ctrlKey &&
				!e.metaKey &&
				!e.altKey &&
				!e.shiftKey &&
				(e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'Escape')
			) {
				const wasRecalling = this.promptHistory.isRecalling(this.inputEl.value);
				const historyResult = this.promptHistory.handleKey(e.key, {
					value: this.inputEl.value,
					selectionStart: this.inputEl.selectionStart,
					selectionEnd: this.inputEl.selectionEnd,
				});
				if (historyResult.handled) {
					e.preventDefault();
					const next = historyResult.nextValue ?? '';
					this.setText(next);
					this.inputEl.setSelectionRange(next.length, next.length);
					return;
				}
				if (e.key === 'Escape' && wasRecalling) {
					e.preventDefault();
					return;
				}
			}

			if (e.key === 'Escape' && this.isSending) {
				e.preventDefault();
				this.callbacks.onCancel?.();
				return;
			}

			if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
				e.preventDefault();
				if (!this.isSending) {
					void this.triggerSend();
				} else if (e.ctrlKey || e.metaKey) {
					void this.triggerSteer();
				} else {
					this.triggerQueue();
				}
			}
		});

		this.inputEl.addEventListener('copy', (event: ClipboardEvent) => {
			event.stopPropagation();
		});
		this.inputEl.addEventListener('cut', (event: ClipboardEvent) => {
			event.stopPropagation();
		});
		this.inputEl.addEventListener('paste', (event: ClipboardEvent) => {
			event.stopPropagation();
			const data = event.clipboardData;
			if (!data) return;
			// Screenshots and files copied by apps that put real files on the clipboard.
			const files = Array.from(data.files);
			if (files.length > 0) {
				event.preventDefault();
				this.addDroppedFiles(files);
				return;
			}
			// File managers copy files as paths only: read them from the OS clipboard,
			// else from the paste's own text (file:// URIs or plain absolute paths).
			const plain = data.getData('text/plain');
			const osPaths = readClipboardFilePaths().filter((p) => mediaMimeForName(p));
			const paths =
				osPaths.length > 0 ? osPaths : parseClipboardFilePaths(data.getData('text/uri-list') || plain);
			if (paths.length > 0) {
				// Existence is checked asynchronously, so take over the paste and fall
				// back to inserting the text if these aren't readable media files.
				event.preventDefault();
				void this.pasteLocalPaths(paths, plain);
			}
		});

		// Close autocomplete menu when clicking outside (removed in destroy()).
		this.rootEl.doc.addEventListener('pointerdown', this.onDocPointerDown);
	}

	/** Cycles permission mode (Ask → Plan → Auto → Ask) with brief visual feedback. */
	public cyclePermissionMode(): PermissionMode {
		const next = nextPermissionMode(this.plugin.settings.permissionMode);
		this.plugin.settings.permissionMode = next;
		this.updatePermissionPill();
		this.flashPermissionPill();
		this.callbacks.onPermissionChange(next);
		new Notice(`Permission mode: ${permissionModeLabel(next)}`, 1600);
		return next;
	}

	private flashPermissionPill(): void {
		if (!this.permissionPillEl) return;
		if (this.permissionFlashTimer !== null) {
			window.clearTimeout(this.permissionFlashTimer);
		}
		this.permissionPillEl.removeClass('is-mode-flash');
		// Force reflow only when restarting an in-flight flash.
		void this.permissionPillEl.offsetWidth;
		this.permissionPillEl.addClass('is-mode-flash');
		this.permissionFlashTimer = window.setTimeout(() => {
			this.permissionPillEl?.removeClass('is-mode-flash');
			this.permissionFlashTimer = null;
		}, 480);
	}

	private updatePermissionPill(): void {
		const mode = this.plugin.settings.permissionMode ?? 'ask';
		const option = PERMISSION_MODES.find((o) => o.value === mode) ?? PERMISSION_MODES[0];
		if (!option) return;
		if (this.permissionLabelEl) {
			this.permissionLabelEl.setText(option.label);
		}
		if (this.permissionIconEl) {
			this.permissionIconEl.empty();
			setIcon(this.permissionIconEl, option.icon);
		}
		if (this.permissionPillEl) {
			setTooltip(this.permissionPillEl, `${option.label} mode (Shift+Tab to cycle)`);
		}
	}

	private togglePermissionMenu(anchorEl: HTMLElement = this.permissionPillEl): void {
		if (this.permissionMenu) {
			this.closePermissionMenu();
			return;
		}
		// The native menu hides on the pointerdown that precedes this click.
		if (Date.now() - this.permissionMenuHiddenAt < 300) return;

		const currentMode = this.plugin.settings.permissionMode ?? 'ask';
		const menu = new Menu();
		attachNativeMenuGlider(menu);
		menu.addItem((item) => item.setTitle('Permission').setIsLabel(true));
		for (const option of PERMISSION_MODES) {
			menu.addItem((item) => {
				const title = createFragment();
				title.appendText(option.label);
				title.createDiv({ cls: 'antidian-menu-item-desc', text: option.desc });
				item
					.setTitle(title)
					.setIcon(option.icon)
					.setChecked(option.value === currentMode)
					.onClick(() => {
						this.plugin.settings.permissionMode = option.value;
						this.updatePermissionPill();
						this.callbacks.onPermissionChange(option.value);
					});
			});
		}
		menu.onHide(() => {
			if (this.permissionMenu === menu) this.permissionMenu = null;
			this.permissionMenuHiddenAt = Date.now();
			this.permissionPillEl.setAttribute('aria-expanded', 'false');
		});

		this.permissionMenu = menu;
		this.permissionPillEl.setAttribute('aria-expanded', 'true');
		const rect = anchorEl.getBoundingClientRect();
		const alignLeft = anchorEl === this.permissionPillEl;
		menu.showAtPosition(
			{
				x: alignLeft ? rect.right : rect.left,
				y: rect.bottom + 4,
				width: rect.width,
				left: alignLeft,
			},
			anchorEl.doc,
		);
	}

	private closePermissionMenu(): void {
		this.permissionMenu?.hide();
		this.permissionMenu = null;
		this.permissionPillEl?.setAttribute('aria-expanded', 'false');
	}

	private canSend(): boolean {
		const text = this.inputEl?.value.trim() ?? '';
		return (
			text.length > 0 ||
			this.stagedMedia.length > 0 ||
			this.stagedSelections.length > 0
		);
	}

	private updateSendButtonState(): void {
		const ready = this.canSend();
		if (this.queueActionBtnEl) {
			this.queueActionBtnEl.toggleClass('antidian-hidden', !(this.isSending && ready));
		}
		if (!this.sendBtnEl || this.isSending) return;
		this.sendBtnEl.disabled = !ready;
		if (ready) {
			this.sendBtnEl.addClass('is-active');
		} else {
			this.sendBtnEl.removeClass('is-active');
		}
	}

	private adjustTextareaHeight(): void {
		const input = this.inputEl;
		if (!input) return;

		input.setCssProps({ height: 'auto' });
		const scrollH = input.scrollHeight;
		const isZen = Boolean(this.rootEl.closest('.antidian-zen'));
		const minH = isZen ? 22 : 28;
		const maxH = 120;
		const nextH = Math.min(Math.max(scrollH, minH), maxH);
		input.setCssProps({
			height: `${nextH}px`,
		});

		if (scrollH > maxH) {
			input.addClass('is-scrollable');
		} else {
			input.removeClass('is-scrollable');
		}
		// Same scrollbar gutter on the chip mirror, so its lines wrap identically.
		this.highlightEl?.toggleClass('is-scrollable', scrollH > maxH);

		// Check if controls should be stacked or inline
		if (nextH > 36 || input.value.includes('\n')) {
			this.cardEl.addClass('is-expanded');
		} else {
			this.cardEl.removeClass('is-expanded');
		}
	}

	private captureComposerPayload(): QueuedTurnPayload | null {
		if (!this.canSend()) return null;

		this.syncChips();
		const rawValue = this.inputEl.value;
		const typedText = rawValue.trim();
		const media = [...this.stagedMedia];
		const selections = [...this.stagedSelections];

		const text =
			selections.length > 0
				? [...selections.map((s) => formatSelectionBlock(s)), typedText]
						.filter(Boolean)
						.join('\n\n')
				: typedText;
		// Typed text is last in `text`; move chips from the raw input to it.
		const shift =
			text.length - typedText.length - (rawValue.length - rawValue.trimStart().length);
		const sentChips = typedText
			? this.chips
					.map((c) => ({ ...c, start: c.start + shift, end: c.end + shift }))
					.filter((c) => c.start >= text.length - typedText.length && c.end <= text.length)
			: [];

		this.inputEl.value = '';
		this.chips = [];
		this.syncChips();
		this.promptHistory.reset();
		this.stagedMedia = [];
		this.stagedSelections = [];
		this.renderMediaTray();
		this.adjustTextareaHeight();
		this.closeAutocompleteMenu();
		this.updateSendButtonState();

		return {
			text,
			rawDraft: rawValue,
			media,
			chips: sentChips,
			selections,
		};
	}

	private async triggerSend(): Promise<void> {
		if (this.isSending) return;
		const exactCmd =
			this.stagedMedia.length === 0 && this.stagedSelections.length === 0
				? this.inputEl?.value.trim().toLowerCase()
				: '';
		if (exactCmd === '/new' || exactCmd === '/clear') {
			this.clearInputForAction();
			this.callbacks.onStartNewSession?.();
			return;
		}
		if (exactCmd === '/sessions' || exactCmd === '/resume') {
			this.clearInputForAction();
			await this.openSessionPicker();
			return;
		}
		const payload = this.captureComposerPayload();
		if (!payload) return;
		await this.callbacks.onSend(payload.text, payload.media, payload.chips);
	}

	private clearInputForAction(): void {
		this.inputEl.value = '';
		this.chips = [];
		this.syncChips();
		this.promptHistory.reset();
		this.closeAutocompleteMenu();
		this.adjustTextareaHeight();
		this.updateSendButtonState();
	}

	private triggerQueue(): void {
		if (!this.isSending) return;
		const payload = this.captureComposerPayload();
		if (!payload) return;
		this.callbacks.onQueue?.(payload);
	}

	private async triggerSteer(): Promise<void> {
		if (!this.isSending) return;
		const payload = this.captureComposerPayload();
		if (!payload) return;
		await this.callbacks.onSteer?.(payload);
	}

	/** Labels that autocomplete can insert as chips (for messages replayed from history). */
	getKnownChipLabels(): { sources: string[]; commands: string[] } {
		return {
			sources: ['Web search'],
			commands: this.getAgentCommands().map((c) => c.name),
		};
	}

	/** Slash commands and skills the backend offers in this session. */
	private getAgentCommands(): AutocompleteItem[] {
		return this.plugin.antigravityProvider.getAvailableCommands().map((c) => ({
			key: `command:${c.name}`,
			name: `/${c.name}`,
			desc: c.description,
			icon: 'square-slash',
			type: 'command',
		}));
	}

	/** Toggles active note inclusion; returns new state, or null if no active note exists. */
	public toggleActiveNoteContext(): boolean | null {
		const ctx = this.callbacks.getActiveContext();
		if (!ctx.activeFile) return null;
		this.includeActiveNote = !this.includeActiveNote;
		this.updateActiveNotePill(ctx);
		return this.includeActiveNote;
	}

	private toggleActiveNote(): void {
		this.toggleActiveNoteContext();
	}

	/* ------------------------------------------------------------- */
	/* Drag & drop                                                   */
	/* ------------------------------------------------------------- */

	/**
	 * Drop files from the OS (images, video, audio are attached) or items dragged
	 * from Obsidian's file explorer (notes become @note chips, media is attached).
	 */
	private setupDropZone(zoneEl: HTMLElement): void {
		let depth = 0;
		const setActive = (active: boolean) => zoneEl.toggleClass('is-drag-over', active);
		const accepts = (e: DragEvent) =>
			Boolean(e.dataTransfer?.types.includes('Files')) || this.getDraggedVaultFiles().length > 0;

		zoneEl.addEventListener('dragenter', (e) => {
			if (!accepts(e)) return;
			e.preventDefault();
			depth++;
			setActive(true);
		});
		zoneEl.addEventListener('dragover', (e) => {
			if (!accepts(e)) return;
			// Required for the drop to fire; also keeps Obsidian from handling it.
			e.preventDefault();
			e.stopPropagation();
			if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
		});
		zoneEl.addEventListener('dragleave', () => {
			depth = Math.max(0, depth - 1);
			if (depth === 0) setActive(false);
		});
		zoneEl.addEventListener('drop', (e) => {
			depth = 0;
			setActive(false);
			if (!accepts(e)) return;
			e.preventDefault();
			e.stopPropagation();
			const vaultFiles = this.getDraggedVaultFiles();
			if (vaultFiles.length > 0) {
				void this.addVaultFiles(vaultFiles);
			} else {
				const files = Array.from(e.dataTransfer?.files ?? []);
				const paths = files.length > 0 ? [] : parseFileUriList(e.dataTransfer?.getData('text/uri-list') ?? '');
				if (paths.length > 0) void this.addLocalPaths(paths);
				else this.addDroppedFiles(files);
			}
			this.inputEl.focus();
		});
	}

	/** Files being dragged from Obsidian's own UI (file explorer, tabs, links). */
	private getDraggedVaultFiles(): TFile[] {
		// `dragManager` is not in the public typings; read it defensively.
		const draggable = (this.app as App & {
			dragManager?: { draggable?: { type?: string; file?: TAbstractFile; files?: TAbstractFile[] } | null };
		}).dragManager?.draggable;
		if (!draggable) return [];
		const items = draggable.files ?? (draggable.file ? [draggable.file] : []);
		return items.filter((f): f is TFile => f instanceof TFile);
	}

	private addDroppedFiles(files: File[]): void {
		let skipped = 0;
		for (const file of files) {
			if (isAttachableMime(file.type || mediaMimeForName(file.name) || '')) void this.addMediaFile(file);
			else skipped++;
		}
		if (skipped > 0) {
			new Notice(`Only images, video and audio can be attached (${skipped} skipped).`);
		}
	}

	private async pasteLocalPaths(paths: string[], fallbackText: string): Promise<void> {
		const exists = await Promise.all(
			paths.map((p) =>
				fsp.stat(p).then(
					(st) => st.isFile(),
					() => false,
				),
			),
		);
		if (exists.every(Boolean)) {
			await this.addLocalPaths(paths);
			return;
		}
		// Not files on this machine: paste the text as the user expected.
		const input = this.inputEl;
		input.setRangeText(fallbackText, input.selectionStart, input.selectionEnd, 'end');
		input.dispatchEvent(new Event('input', { bubbles: true }));
	}

	/** Attach media files by absolute path (desktop only: copied in a file manager). */
	private async addLocalPaths(paths: string[]): Promise<void> {
		let skipped = 0;
		for (const path of paths) {
			const mimeType = mediaMimeForName(path);
			if (!mimeType) {
				skipped++;
				continue;
			}
			try {
				const st = await fsp.stat(path);
				if (st.size > MAX_ATTACHMENT_BYTES) {
					new Notice(`${nodePath.basename(path)} exceeds the 25 MB attachment limit.`);
					continue;
				}
				const bytes = await fsp.readFile(path);
				this.stagedMedia.push({
					type: mediaKind(mimeType),
					mimeType,
					data: `data:${mimeType};base64,${bytes.toString('base64')}`,
				});
			} catch {
				new Notice(`Could not read ${nodePath.basename(path)}.`);
			}
		}
		this.renderMediaTray();
		this.updateSendButtonState();
		if (skipped > 0) {
			new Notice(`Only images, video and audio can be attached (${skipped} skipped).`);
		}
	}

	public async addVaultFiles(files: TFile[]): Promise<void> {
		let skipped = 0;
		for (const file of files) {
			if (file.extension === 'md') {
				const current = this.inputEl.value;
				const needsSpace = current.length > 0 && !/\s$/.test(current);
				this.insertChip(`${current}${needsSpace ? ' ' : ''}`, `@${file.basename}`, 'file');
				this.adjustTextareaHeight();
				this.updateSendButtonState();
				continue;
			}
			const mimeType = mediaMimeForName(file.name);
			if (!mimeType) {
				skipped++;
				continue;
			}
			if (file.stat.size > MAX_ATTACHMENT_BYTES) {
				new Notice(`${file.name} exceeds the 25 MB attachment limit.`);
				continue;
			}
			const data = `data:${mimeType};base64,${arrayBufferToBase64(await this.app.vault.readBinary(file))}`;
			this.stagedMedia.push({ type: mediaKind(mimeType), mimeType, data });
			this.renderMediaTray();
			this.updateSendButtonState();
		}
		if (skipped > 0) {
			new Notice(`Only notes, images, video and audio can be added (${skipped} skipped).`);
		}
		this.focus();
	}

	private async addMediaFile(file: File): Promise<void> {
		if (file.size > MAX_ATTACHMENT_BYTES) {
			new Notice(`${file.name} exceeds the 25 MB attachment limit.`);
			return;
		}
		const data = await new Promise<string>((resolve, reject) => {
			const reader = new FileReader();
			reader.onload = () => resolve(reader.result as string);
			reader.onerror = reject;
			reader.readAsDataURL(file);
		});

		// Some files (e.g. .mkv, .flac) come without a MIME type; fall back to the extension.
		const mimeType = file.type || mediaMimeForName(file.name) || 'image/png';
		const dataUrl = data.replace(/^data:[^;,]*;/, `data:${mimeType};`);

		this.stagedMedia.push({
			type: mediaKind(mimeType),
			mimeType,
			data: dataUrl,
		});

		this.renderMediaTray();
		this.updateSendButtonState();
	}

	/**
	 * Animates the emptied tray shut (height, padding and the card's gap to the
	 * textarea), keeping its last contents visible while they fade, then hides it.
	 */
	private collapseMediaTray(): void {
		const tray = this.mediaTrayEl;
		const finish = () => {
			tray.empty();
			tray.removeClass('has-tiles');
			tray.addClass('antidian-hidden');
			tray.removeClass('is-collapsing');
			this.adjustTextareaHeight();
		};
		const reduceMotion = tray.win.matchMedia('(prefers-reduced-motion: reduce)').matches;
		if (tray.hasClass('antidian-hidden') || reduceMotion) {
			finish();
			return;
		}

		const styles = tray.win.getComputedStyle(tray);
		const gap = this.cardEl.win.getComputedStyle(this.cardEl).rowGap || '0px';
		tray.addClass('is-collapsing');
		const anim = tray.animate(
			[
				{
					height: `${tray.offsetHeight}px`,
					paddingTop: styles.paddingTop,
					paddingBottom: styles.paddingBottom,
					marginBottom: '0px',
					opacity: 1,
				},
				{
					height: '0px',
					paddingTop: '0px',
					paddingBottom: '0px',
					marginBottom: `calc(-1 * ${gap})`,
					opacity: 0,
				},
			],
			{ duration: 220, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' },
		);
		this.trayCollapse = anim;
		anim.finished
			.then(() => {
				if (this.trayCollapse !== anim) return;
				this.trayCollapse = null;
				finish();
			})
			.catch(() => {
				// Cancelled because new media arrived; renderMediaTray took over.
			});
	}

	private createMediaRemoveButton(parent: HTMLElement, cls: string, onRemove: () => void): void {
		const removeBtn = parent.createEl('button', {
			cls,
			attr: { type: 'button', 'aria-label': 'Remove attachment' },
		});
		setIcon(removeBtn, 'x');
		setTooltip(removeBtn, 'Remove attachment');
		removeBtn.onclick = (e) => {
			e.stopPropagation();
			onRemove();
		};
	}

	private renderMediaTray(): void {
		if (!this.mediaTrayEl) return;
		const tray = this.mediaTrayEl;
		// Where the tray's box is right now, so growing starts from there.
		const wasHidden = tray.hasClass('antidian-hidden');
		const from = wasHidden ? null : this.measureTray();
		// New media while collapsing: stop the collapse and grow back from its current size.
		if (this.trayCollapse) {
			this.trayCollapse.cancel();
			this.trayCollapse = null;
			tray.removeClass('is-collapsing');
		}
		this.trayResize?.cancel();
		this.trayResize = null;

		if (this.stagedMedia.length === 0 && this.stagedSelections.length === 0) {
			this.collapseMediaTray();
			return;
		}

		tray.empty();
		tray.removeClass('antidian-hidden');
		tray.toggleClass('has-tiles', this.stagedMedia.some(isPreviewable));
		this.renderMediaTrayItems();
		this.animateTrayOpen(from);
	}

	/** Current animatable box of the tray (mid-animation values included). */
	private measureTray(): { height: number; paddingTop: string; paddingBottom: string; marginBottom: string; opacity: string } {
		const tray = this.mediaTrayEl;
		const styles = tray.win.getComputedStyle(tray);
		return {
			height: tray.getBoundingClientRect().height,
			paddingTop: styles.paddingTop,
			paddingBottom: styles.paddingBottom,
			marginBottom: styles.marginBottom,
			opacity: styles.opacity,
		};
	}

	/**
	 * Grows the tray from `from` (null = fully closed) to its natural size, so it
	 * opens smoothly when the first file is added and when tiles wrap to a new row.
	 */
	private animateTrayOpen(
		from: ReturnType<PromptBarView['measureTray']> | null,
	): void {
		const tray = this.mediaTrayEl;
		if (tray.win.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
		const to = this.measureTray();
		const gap = this.cardEl.win.getComputedStyle(this.cardEl).rowGap || '0px';
		const start = from ?? {
			height: 0,
			paddingTop: '0px',
			paddingBottom: '0px',
			marginBottom: `calc(-1 * ${gap})`,
			opacity: '0',
		};
		if (Math.abs(start.height - to.height) < 1 && start.opacity === to.opacity) return;

		tray.addClass('is-resizing');
		const anim = tray.animate(
			[
				{
					height: `${start.height}px`,
					paddingTop: start.paddingTop,
					paddingBottom: start.paddingBottom,
					marginBottom: start.marginBottom,
					opacity: start.opacity,
				},
				{
					height: `${to.height}px`,
					paddingTop: to.paddingTop,
					paddingBottom: to.paddingBottom,
					marginBottom: to.marginBottom,
					opacity: to.opacity,
				},
			],
			{ duration: 240, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' },
		);
		this.trayResize = anim;
		const done = () => {
			if (this.trayResize !== anim) return;
			this.trayResize = null;
			tray.removeClass('is-resizing');
		};
		anim.finished.then(done).catch(() => {
			tray.removeClass('is-resizing');
		});
	}

	private renderMediaTrayItems(): void {
		for (let i = 0; i < this.stagedSelections.length; i++) {
			const snippet = this.stagedSelections[i];
			if (!snippet) continue;
			const idx = i;
			const noteName =
				snippet.filePath?.replace(/\.md$/, '').split('/').pop() || 'Selection';
			const lineRange =
				snippet.startLine !== undefined
					? snippet.endLine !== undefined && snippet.endLine !== snippet.startLine
						? `:${snippet.startLine}-${snippet.endLine}`
						: `:${snippet.startLine}`
					: '';
			const chip = this.mediaTrayEl.createDiv({
				cls: 'antidian-promptbar-media-chip antidian-promptbar-selection-chip',
			});
			const iconSpan = chip.createSpan({
				cls: 'antidian-promptbar-chip-icon',
			});
			setIcon(iconSpan, 'text-quote');
			chip.createSpan({
				cls: 'antidian-promptbar-chip-name',
				text: `${noteName}${lineRange}`,
			});
			const preview =
				snippet.text.length > 240
					? `${snippet.text.slice(0, 240)}…`
					: snippet.text;
			setTooltip(chip, preview);
			this.createMediaRemoveButton(chip, 'antidian-promptbar-chip-remove', () => {
				this.stagedSelections.splice(idx, 1);
				this.renderMediaTray();
				this.updateSendButtonState();
			});
		}

		for (let i = 0; i < this.stagedMedia.length; i++) {
			const item = this.stagedMedia[i];
			if (!item) continue;
			const idx = i;
			const remove = () => {
				this.stagedMedia.splice(idx, 1);
				this.renderMediaTray();
				this.updateSendButtonState();
			};

			// Images and videos get a preview tile; anything else a compact chip.
			if (isPreviewable(item) && item.data) {
				const tile = this.mediaTrayEl.createDiv({
					cls: 'antidian-promptbar-media-tile',
					attr: {
						role: 'button',
						tabindex: '0',
						'aria-label': item.type === 'image' ? 'Preview image' : 'Preview video',
					},
				});
				const openPreview = () => new MediaPreviewModal(this.app, item).open();
				tile.addEventListener('click', openPreview);
				tile.addEventListener('keydown', (e) => {
					if (e.key === 'Enter' || e.key === ' ') {
						e.preventDefault();
						openPreview();
					} else if (e.key === 'Delete' || e.key === 'Backspace') {
						e.preventDefault();
						remove();
						this.inputEl.focus();
					}
				});
				if (item.type === 'image') {
					tile.createEl('img', {
						cls: 'antidian-promptbar-media-preview',
						attr: { src: item.data, alt: 'Attached image', draggable: 'false' },
					});
				} else {
					const video = tile.createEl('video', {
						cls: 'antidian-promptbar-media-preview',
						attr: { src: item.data, preload: 'metadata', 'aria-label': 'Attached video' },
					});
					video.muted = true;
					video.playsInline = true;
					const badge = tile.createSpan({ cls: 'antidian-promptbar-media-badge' });
					setIcon(badge, 'play');
				}
				this.createMediaRemoveButton(tile, 'antidian-promptbar-media-tile-remove', remove);
				continue;
			}

			const chip = this.mediaTrayEl.createDiv({
				cls: 'antidian-promptbar-media-chip',
			});
			const iconSpan = chip.createSpan({
				cls: 'antidian-promptbar-chip-icon',
			});
			setIcon(iconSpan, item.type === 'video' ? 'video' : item.type === 'audio' ? 'audio-lines' : 'file');
			chip.createSpan({
				cls: 'antidian-promptbar-chip-name',
				text: item.type === 'image' ? 'Image' : item.type,
			});
			this.createMediaRemoveButton(chip, 'antidian-promptbar-chip-remove', remove);
		}
	}

	/* ------------------------------------------------------------- */
	/* Autocomplete & @ / / Menus                                    */
	/* ------------------------------------------------------------- */

	private parseToken(text: string): { kind: 'at' | 'slash'; query: string; start: number } | null {
		const match = /(^|\s)([@/])([\w-]*)$/.exec(text);
		if (!match || match[1] === undefined || !match[2]) return null;
		return {
			kind: match[2] === '@' ? 'at' : 'slash',
			query: match[3]?.toLowerCase() ?? '',
			start: match.index + match[1].length,
		};
	}

	private togglePlusMenu(): void {
		if (this.contextMenuEl) {
			this.closePlusMenu();
		} else {
			this.closeAutocompleteMenu();
			this.closePermissionMenu();
			this.renderPlusMenu();
		}
	}

	private closePlusMenu(): void {
		if (this.contextMenuEl) {
			this.contextMenuEl.remove();
			this.contextMenuEl = null;
		}
		this.plusBtnEl?.setAttribute('aria-expanded', 'false');
	}

	private insertTriggerAndOpen(trigger: '@' | '/'): void {
		this.closePlusMenu();
		const current = this.inputEl.value;
		const needsSpace = current.length > 0 && !/\s$/.test(current);
		this.inputEl.value = `${current}${needsSpace ? ' ' : ''}${trigger}`;
		this.syncChips();
		this.isMenuDismissed = false;
		this.adjustTextareaHeight();
		this.updateSendButtonState();
		this.inputEl.focus();
		this.inputEl.setSelectionRange(this.inputEl.value.length, this.inputEl.value.length);
		this.checkAndRenderAutocomplete();
	}

	private renderPlusMenu(): void {
		this.closePlusMenu();

		const ctx = this.callbacks.getActiveContext();
		const hasActiveNote = Boolean(ctx.activeFile);

		const items: ContextMenuItem[] = [
			{
				key: 'files',
				label: 'Files',
				icon: 'paperclip',
				action: () => {
					this.closePlusMenu();
					this.fileInputEl.click();
				},
			},
			{
				key: 'mentions',
				label: 'Mentions',
				icon: 'at-sign',
				action: () => this.insertTriggerAndOpen('@'),
			},
			{
				key: 'actions',
				label: 'Actions',
				icon: 'square-pen',
				action: () => this.insertTriggerAndOpen('/'),
			},
			{
				key: 'active-note',
				label: 'Active note',
				icon: 'file-text',
				badge: hasActiveNote ? (this.includeActiveNote ? 'On' : 'Off') : 'None',
				disabled: !hasActiveNote,
				action: () => {
					this.toggleActiveNote();
					this.closePlusMenu();
				},
			},
			{
				key: 'web',
				label: 'Web search',
				icon: 'globe',
				action: () => {
					this.closePlusMenu();
					const current = this.inputEl.value;
					const needsSpace = current.length > 0 && !/\s$/.test(current);
					this.insertChip(`${current}${needsSpace ? ' ' : ''}`, '@Web search', 'source');
					this.adjustTextareaHeight();
					this.updateSendButtonState();
					this.inputEl.focus();
				},
			},
		];

		if (this.rootEl.closest('.antidian-zen')) {
			const permMode = this.plugin.settings.permissionMode ?? 'ask';
			const permOption = PERMISSION_MODES.find((o) => o.value === permMode);
			items.push({
				key: 'permission',
				label: 'Permission',
				icon: permOption?.icon ?? 'shield',
				badge: permOption?.label ?? 'Ask',
				action: () => {
					this.closePlusMenu();
					this.togglePermissionMenu(this.plusBtnEl);
				},
			});
			if (this.callbacks.listSessions) {
				items.push({
					key: 'sessions',
					label: 'Conversations',
					icon: 'panel-left',
					badge: '/sessions',
					action: () => {
						this.closePlusMenu();
						void this.openSessionPicker();
					},
				});
			}
		}

		const menuEl = this.composerAnchorEl.createDiv({
			cls: 'antidian-context-menu',
			attr: { role: 'menu', 'aria-label': 'Add context' },
		});
		this.contextMenuEl = menuEl;
		this.plusBtnEl.setAttribute('aria-expanded', 'true');

		menuEl.createDiv({
			cls: 'antidian-context-menu-header',
			text: 'Add context',
		});

		const listEl = menuEl.createDiv({
			cls: 'antidian-context-menu-list',
		});
		new MenuGlider(listEl).trackHover('.antidian-context-menu-row');

		for (const item of items) {
			const rowBtn = listEl.createEl('button', {
				cls: 'antidian-context-menu-row',
				attr: {
					type: 'button',
					role: 'menuitem',
					...(item.disabled ? { disabled: 'true' } : {}),
				},
			});

			const iconEl = rowBtn.createSpan({
				cls: 'antidian-context-menu-icon',
			});
			setIcon(iconEl, item.icon);

			rowBtn.createSpan({
				cls: 'antidian-context-menu-label',
				text: item.label,
			});

			if (item.badge) {
				rowBtn.createSpan({
					cls: `antidian-context-menu-badge${item.badge === 'On' ? ' is-on' : ''}`,
					text: item.badge,
				});
			}

			rowBtn.onclick = (e) => {
				e.stopPropagation();
				if (!item.disabled) {
					item.action();
				}
			};
		}
	}

	private checkAndRenderAutocomplete(): void {
		if (this.isMenuDismissed) {
			this.closeAutocompleteMenu();
			return;
		}

		const token = this.parseToken(this.inputEl.value);
		if (!token) {
			this.closeAutocompleteMenu();
			return;
		}

		this.renderAutocomplete(token.kind, token.query);
	}

	private getItems(kind: 'at' | 'slash', query: string): AutocompleteItem[] {
		const fuzzy = query ? prepareFuzzySearch(query) : null;

		if (kind === 'slash') {
			const commands = [
				...(this.callbacks.listSessions ? [SESSIONS_COMMAND] : []),
				NEW_COMMAND,
				CLEAR_COMMAND,
				...this.getAgentCommands(),
			];
			if (!fuzzy) return commands;
			return commands
				.flatMap((c) => {
					const nameMatch = fuzzy(c.name.slice(1));
					if (nameMatch) return [{ ...c, match: nameMatch }];
					for (const alias of c.aliases ?? []) {
						if (fuzzy(alias)) return [{ ...c }];
					}
					return [];
				})
				.sort((a, b) => (b.match?.score ?? 0) - (a.match?.score ?? 0));
		}

		// '@' Sources and Vault Notes
		const items: AutocompleteItem[] = [
			{
				key: 'attach',
				name: 'Add photos & files',
				desc: 'Upload from your device',
				icon: 'paperclip',
				type: 'source',
				action: () => this.fileInputEl.click(),
			},
			{
				key: 'web',
				name: 'Web search',
				desc: 'Live real-time search',
				icon: 'globe',
				type: 'source',
			},
		];

		// Active note
		const ctx = this.callbacks.getActiveContext();
		if (ctx.activeFile) {
			const name = ctx.activeFile.replace(/\.md$/, '').split('/').pop() || 'Active Note';
			items.push({
				key: 'active-note',
				name: name,
				desc: 'Active note in editor',
				icon: 'file-text',
				type: 'file',
			});
		}

		// Vault Markdown files, ranked by fuzzy match on the basename.
		const matches: AutocompleteItem[] = [];
		for (const file of this.app.vault.getMarkdownFiles()) {
			// Avoid duplicating active note
			if (ctx.activeFile && file.path === ctx.activeFile) continue;
			const match = fuzzy ? fuzzy(file.basename) : null;
			if (fuzzy && !match) continue;
			matches.push({
				key: file.path,
				name: file.basename,
				desc: file.parent ? file.parent.path : 'Vault root',
				icon: 'file',
				type: 'file',
				match: match ?? undefined,
			});
			if (!fuzzy && items.length + matches.length >= MAX_AT_ITEMS) break;
		}
		matches.sort((a, b) => (b.match?.score ?? 0) - (a.match?.score ?? 0));
		items.push(...matches.slice(0, Math.max(0, MAX_AT_ITEMS - items.length)));

		return items;
	}

	private renderAutocomplete(kind: 'at' | 'slash', query: string): void {
		const items = this.getItems(kind, query);

		if (!this.menuContainerEl) {
			this.menuContainerEl = this.composerAnchorEl.createDiv({
				cls: 'antidian-promptbar-autocomplete',
			});
		} else {
			this.menuContainerEl.empty();
		}

		this.menuRowEls = [];
		this.activeRowIndex = 0;
		this.isGliderEngaged = false;

		const listEl = this.menuContainerEl.createDiv({
			cls: 'antidian-promptbar-menu-list',
		});

		// Gliding highlight element (inside listEl so offsetTop aligns 1:1 with rows)
		this.gliderEl = listEl.createSpan({
			cls: 'antidian-promptbar-glider',
			attr: { 'aria-hidden': 'true' },
		});

		if (items.length === 0) {
			listEl.createDiv({
				cls: 'antidian-promptbar-menu-empty',
				text: `No matches for "${query}"`,
			});
		} else {
			for (let i = 0; i < items.length; i++) {
				const item = items[i];
				if (!item) continue;

				const rowBtn = listEl.createEl('button', {
					cls: 'antidian-promptbar-menu-row',
					attr: { type: 'button' },
				});

				const iconWrapper = rowBtn.createSpan({
					cls: 'antidian-promptbar-menu-icon',
				});
				if (item.icon) {
					setIcon(iconWrapper, item.icon);
				}

				const nameEl = rowBtn.createSpan({
					cls: 'antidian-promptbar-menu-name',
				});
				if (item.type === 'command') {
					// Slash command matches are computed without the leading "/".
					nameEl.appendText('/');
					this.renderName(nameEl, item.name.slice(1), item.match);
				} else {
					nameEl.appendText('@');
					this.renderName(nameEl, item.name, item.match);
				}

				rowBtn.createSpan({
					cls: 'antidian-promptbar-menu-desc',
					text: item.desc,
				});

				rowBtn.onmouseenter = () => {
					this.activeRowIndex = i;
					this.isGliderEngaged = true;
					this.updateGliderPosition();
				};

				rowBtn.onclick = (e) => {
					e.stopPropagation();
					this.pickAutocompleteItem(item, kind);
				};

				this.menuRowEls.push(rowBtn);
			}
		}

		// Menu footer guide
		const footer = this.menuContainerEl.createDiv({
			cls: 'antidian-promptbar-menu-footer',
		});
		footer.setText(
			kind === 'at'
				? 'Type to search notes & sources'
				: 'Type to search commands',
		);

		this.updateGliderPosition();
	}

	private renderName(el: HTMLElement, text: string, match?: SearchResult): void {
		if (match) {
			renderResults(el, text, match);
		} else {
			el.appendText(text);
		}
	}

	private updateGliderPosition(): void {
		if (!this.gliderEl || this.menuRowEls.length === 0) return;
		const target = this.menuRowEls[this.activeRowIndex];
		if (!target) return;

		this.gliderEl.setCssProps({
			top: `${target.offsetTop}px`,
			height: `${target.offsetHeight}px`,
			opacity: this.isGliderEngaged ? '1' : '0.5',
		});
		target.scrollIntoView({ block: 'nearest' });
	}

	private pickAutocompleteItem(item: AutocompleteItem, kind: 'at' | 'slash'): void {
		if (item.action) {
			item.action();
			this.closeAutocompleteMenu();
			this.inputEl.focus();
			return;
		}

		const token = this.parseToken(this.inputEl.value);
		const currentVal = this.inputEl.value;

		if (item.key === 'clear' || item.key === 'new') {
			this.clearInputForAction();
			this.callbacks.onStartNewSession?.();
			this.inputEl.focus();
			return;
		}

		if (item.key === 'sessions') {
			const beforeToken = token ? currentVal.slice(0, token.start).trimEnd() : '';
			this.inputEl.value = beforeToken;
			this.chips = [];
			this.syncChips();
			this.closeAutocompleteMenu();
			this.adjustTextareaHeight();
			this.updateSendButtonState();
			void this.openSessionPicker();
			return;
		}

		const prefix = token ? currentVal.slice(0, token.start) : currentVal;
		if (kind === 'at') {
			this.insertChip(prefix, `@${item.name}`, item.type === 'source' ? 'source' : 'file');
		} else {
			this.insertChip(prefix, item.name, 'command');
		}

		this.closeAutocompleteMenu();
		this.adjustTextareaHeight();
		this.updateSendButtonState();
		this.inputEl.focus();
	}

	/* ------------------------------------------------------------- */
	/* Chips                                                         */
	/* ------------------------------------------------------------- */

	/** Sets the value to `prefix + label + ' '` and marks `label` as a chip. */
	private insertChip(prefix: string, label: string, kind: PromptChipKind): void {
		this.inputEl.value = `${prefix}${label} `;
		this.syncChips();
		this.chips.push({ start: prefix.length, end: prefix.length + label.length, kind });
		this.renderHighlight();
		const caret = this.inputEl.value.length;
		this.inputEl.setSelectionRange(caret, caret);
	}

	/** Re-anchors chips to the current value and repaints them. */
	private syncChips(): void {
		const value = this.inputEl.value;
		this.chips = rebaseChips(this.chips, this.chipsText, value);
		this.chipsText = value;
		this.renderHighlight();
	}

	/** Backspace after / Delete before a chip removes the whole chip. */
	private deleteChipAtCaret(key: 'Backspace' | 'Delete'): boolean {
		const input = this.inputEl;
		if (input.selectionStart !== input.selectionEnd) return false;
		const chip = chipAtCaret(this.chips, input.selectionStart, key);
		if (!chip) return false;
		input.setRangeText('', chip.start, chip.end, 'start');
		input.dispatchEvent(new Event('input', { bubbles: true }));
		return true;
	}

	private renderHighlight(): void {
		const el = this.highlightEl;
		if (!el) return;
		el.empty();
		if (this.chips.length === 0) return;
		for (const segment of segmentPrompt(this.inputEl.value, this.chips)) {
			if (segment.chip) {
				el.createSpan({
					cls: `antidian-prompt-chip is-${segment.chip.kind}`,
					text: segment.text,
				});
			} else {
				el.appendText(segment.text);
			}
		}
		// A trailing newline needs a character after it to take up a line.
		if (this.inputEl.value.endsWith('\n')) el.appendText(' ');
		el.scrollTop = this.inputEl.scrollTop;
	}

	public closeAutocompleteMenu(): void {
		if (this.menuContainerEl) {
			this.menuContainerEl.remove();
			this.menuContainerEl = null;
		}
		this.menuRowEls = [];
	}

	public closeSessionPicker(): void {
		if (this.sessionPickerEl) {
			this.sessionPickerEl.remove();
			this.sessionPickerEl = null;
		}
	}

	/** Opens an inline session switcher anchored to the composer (for `/sessions`). */
	public async openSessionPicker(): Promise<void> {
		if (!this.callbacks.listSessions) return;
		this.closePlusMenu();
		this.closeAutocompleteMenu();
		this.closePermissionMenu();
		this.closeSessionPicker();

		const pickerEl = this.composerAnchorEl.createDiv({
			cls: 'antidian-promptbar-autocomplete antidian-session-picker',
			attr: { role: 'dialog', 'aria-label': 'Switch conversation' },
		});
		this.sessionPickerEl = pickerEl;

		const filterWrap = pickerEl.createDiv({ cls: 'antidian-session-picker-search' });
		const searchIcon = filterWrap.createSpan({ cls: 'antidian-session-picker-search-icon' });
		setIcon(searchIcon, 'search');
		const filterInput = filterWrap.createEl('input', {
			type: 'text',
			cls: 'antidian-session-picker-input',
			attr: { placeholder: 'Filter conversations…', spellcheck: 'false' },
		});

		const listEl = pickerEl.createDiv({
			cls: 'antidian-promptbar-menu-list antidian-session-picker-list',
		});
		const gliderEl = listEl.createSpan({
			cls: 'antidian-promptbar-glider',
			attr: { 'aria-hidden': 'true' },
		});
		listEl.createDiv({
			cls: 'antidian-promptbar-menu-empty',
			text: 'Loading conversations…',
		});

		let rowEls: HTMLElement[] = [];
		let activeIdx = 0;
		let gliderEngaged = false;
		let allSessions: AcpSessionSummary[] = [];

		const updateGlider = () => {
			if (rowEls.length === 0) {
				gliderEl.setCssProps({ opacity: '0' });
				return;
			}
			const target = rowEls[activeIdx];
			if (!target) return;
			gliderEl.setCssProps({
				top: `${target.offsetTop}px`,
				height: `${target.offsetHeight}px`,
				opacity: gliderEngaged ? '1' : '0.5',
			});
			target.scrollIntoView({ block: 'nearest' });
		};

		const renderRows = () => {
			for (const row of rowEls) row.remove();
			listEl.querySelectorAll('.antidian-promptbar-menu-empty').forEach((el) => el.remove());
			rowEls = [];
			activeIdx = 0;
			gliderEngaged = false;

			const query = filterInput.value.trim();
			const forks = this.callbacks.getSessionForks?.() ?? {};
			const customTitles = this.callbacks.getSessionTitles?.() ?? {};
			const archived = new Set(this.callbacks.getArchivedSessions?.() ?? []);
			const currentId = this.callbacks.getCurrentSessionId?.() ?? null;

			const visible = query
				? allSessions
				: allSessions.filter((s) => !archived.has(s.sessionId));
			const prepared = visible.map((s) => ({
				...s,
				title: formatForkedTitle(s, forks[s.sessionId], customTitles[s.sessionId]),
			}));
			const hits = searchSessions(prepared, query);

			// Always offer "+ New conversation" at top when not filtered away.
			if (!query || 'new conversation'.includes(query.toLowerCase())) {
				const newRow = listEl.createEl('button', {
					cls: 'antidian-promptbar-menu-row',
					attr: { type: 'button' },
				});
				const iconWrap = newRow.createSpan({ cls: 'antidian-promptbar-menu-icon' });
				setIcon(iconWrap, 'square-pen');
				newRow.createSpan({
					cls: 'antidian-promptbar-menu-name',
					text: 'New conversation',
				});
				newRow.createSpan({
					cls: 'antidian-promptbar-menu-desc',
					text: 'Start fresh',
				});
				const idx = rowEls.length;
				newRow.onmouseenter = () => {
					activeIdx = idx;
					gliderEngaged = true;
					updateGlider();
				};
				newRow.onclick = (e) => {
					e.stopPropagation();
					this.closeSessionPicker();
					this.callbacks.onStartNewSession?.();
					this.inputEl.focus();
				};
				rowEls.push(newRow);
			}

			for (const hit of hits.slice(0, 20)) {
				const isCurrent = hit.session.sessionId === currentId;
				const row = listEl.createEl('button', {
					cls: `antidian-promptbar-menu-row${isCurrent ? ' is-current' : ''}`,
					attr: { type: 'button' },
				});
				const iconWrap = row.createSpan({ cls: 'antidian-promptbar-menu-icon' });
				setIcon(iconWrap, isCurrent ? 'check' : 'message-square');
				row.createSpan({
					cls: 'antidian-promptbar-menu-name antidian-session-picker-title',
					text: hit.session.title,
				});
				const time = formatRelativeTime(hit.session.updatedAt);
				if (time) {
					row.createSpan({
						cls: 'antidian-promptbar-menu-desc',
						text: time,
					});
				}
				const idx = rowEls.length;
				row.onmouseenter = () => {
					activeIdx = idx;
					gliderEngaged = true;
					updateGlider();
				};
				row.onclick = (e) => {
					e.stopPropagation();
					this.closeSessionPicker();
					void this.callbacks.onSelectSession?.(hit.session);
				};
				rowEls.push(row);
			}

			if (rowEls.length === 0) {
				listEl.createDiv({
					cls: 'antidian-promptbar-menu-empty',
					text: 'No matching conversations',
				});
			}
			updateGlider();
		};

		filterInput.addEventListener('input', () => renderRows());
		filterInput.addEventListener('keydown', (e: KeyboardEvent) => {
			if (e.key === 'Escape') {
				e.preventDefault();
				e.stopPropagation();
				this.closeSessionPicker();
				this.inputEl.focus();
				return;
			}
			if (rowEls.length === 0) return;
			if (e.key === 'ArrowDown') {
				e.preventDefault();
				gliderEngaged = true;
				activeIdx = (activeIdx + 1) % rowEls.length;
				updateGlider();
			} else if (e.key === 'ArrowUp') {
				e.preventDefault();
				gliderEngaged = true;
				activeIdx = (activeIdx - 1 + rowEls.length) % rowEls.length;
				updateGlider();
			} else if (e.key === 'Enter') {
				e.preventDefault();
				rowEls[activeIdx]?.click();
			}
		});

		window.setTimeout(() => {
			if (this.sessionPickerEl === pickerEl) filterInput.focus();
		}, 0);

		try {
			allSessions = await this.callbacks.listSessions();
		} catch {
			allSessions = [];
		}
		if (this.sessionPickerEl === pickerEl) {
			renderRows();
		}
	}
}
