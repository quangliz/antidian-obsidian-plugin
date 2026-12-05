import { EditorView } from '@codemirror/view';
import { App, ItemView, MarkdownView, type WorkspaceLeaf } from 'obsidian';
import {
	ActiveContext,
	type BrowserSelectionContext,
	type CanvasSelectionContext,
	ContextService,
} from '../../core/types/context';
import {
	type CachedEditorSelection,
	resolveNextEditorSelection,
} from '../../core/context/selection';
import {
	hideDomSelectionHighlight,
	hideEditorSelectionHighlight,
	showDomSelectionHighlight,
	showEditorSelectionHighlight,
} from '../editor/selection-highlight';
import { ObsidianEditorAdapter } from './editor';

type VisualSelectionRange = {
	editorView?: EditorView;
	from?: number;
	to?: number;
	domRanges?: Range[];
};

type CanvasSelectionNode = {
	id?: unknown;
	text?: unknown;
	file?: { path?: unknown };
	label?: unknown;
	url?: unknown;
};

type CanvasViewLike = ItemView & {
	canvas?: { selection?: Set<CanvasSelectionNode> };
	file?: { path?: unknown };
};

type BrowserLikeWebview = HTMLElement & {
	executeJavaScript?: (code: string, userGesture?: boolean) => Promise<unknown>;
	getURL?: () => string;
	getTitle?: () => string;
};

const MAX_CANVAS_NODES = 20;
const MAX_CANVAS_NODE_SUMMARY_CHARS = 180;
const MAX_BROWSER_SELECTION_CHARS = 4000;
const SELECTION_POLL_MS = 450;
const SELECTION_HANDOFF_GRACE_MS = 1500;
const ANTIDIAN_FOCUS_SELECTOR =
	'.antidian-sidebar-container, .antidian-zen, .antidian-session-drawer, .antidian-usage-popup';

export interface WorkspaceAdapterOptions {
	/** Whether to list the other notes open in tabs (a user setting). */
	includeOpenTabs?: () => boolean;
}

export class ObsidianWorkspaceAdapter implements ContextService {
	private app: App;
	private includeOpenTabs: () => boolean;
	private listeners: Set<(context: ActiveContext) => void> = new Set();
	private cleanups: (() => void)[] = [];
	private lastContentLeaf: WorkspaceLeaf | null = null;
	private cachedEditorSelection: CachedEditorSelection | undefined;
	private cachedVisualSelection: VisualSelectionRange | undefined;
	private cachedCanvasSelection: CanvasSelectionContext | undefined;
	private cachedBrowserSelection: BrowserSelectionContext | undefined;
	private handoffGraceUntil = 0;
	private pollTimer: number | null = null;
	private pollGeneration = 0;

	constructor(app: App, options: WorkspaceAdapterOptions = {}) {
		this.app = app;
		this.includeOpenTabs = options.includeOpenTabs ?? (() => false);
		this.initListeners();
	}

	getActiveContext(): ActiveContext {
		this.updateEditorSelectionSync();
		const activeFile = this.app.workspace.getActiveFile();
		const markdownView = this.getActiveMarkdownView();
		const editor = markdownView?.editor;
		const resolvedPath = activeFile?.path ?? markdownView?.file?.path;

		return {
			activeFile: resolvedPath,
			selection: this.cachedEditorSelection?.text,
			cursor: ObsidianEditorAdapter.getCursor(editor),
			openFiles: this.includeOpenTabs() ? this.getOpenNotePaths(resolvedPath) : undefined,
			canvasSelection: this.cachedCanvasSelection,
			browserSelection: this.cachedBrowserSelection,
		};
	}

	private getActiveMarkdownView(): MarkdownView | null {
		const active = this.app.workspace.getActiveViewOfType(MarkdownView);
		if (active) return active;
		const recent = this.resolveContentLeaf()?.view;
		return recent instanceof MarkdownView ? recent : null;
	}

	/** Notes open in the main area's tabs, including ones not loaded since startup. */
	private getOpenNotePaths(activePath?: string): string[] {
		const paths = new Set<string>();
		this.app.workspace.iterateRootLeaves((leaf) => {
			const state = leaf.getViewState();
			const file: unknown = state.state?.file;
			if (state.type === 'markdown' && typeof file === 'string' && file !== activePath) {
				paths.add(file);
			}
		});
		return [...paths];
	}

	onContextChange(callback: (context: ActiveContext) => void): () => void {
		this.listeners.add(callback);
		callback(this.getActiveContext());
		return () => {
			this.listeners.delete(callback);
		};
	}

	private notify(): void {
		const context = this.getActiveContext();
		for (const listener of this.listeners) {
			listener(context);
		}
	}

	private initListeners(): void {
		const update = () => {
			this.updateEditorSelectionSync();
			this.updateCanvasSelectionSync();
			void this.pollBrowserSelection();
			this.notify();
		};

		const leafRef = this.app.workspace.on('active-leaf-change', (leaf) => {
			if (leaf && (leaf.view?.getViewType?.() ?? '') !== 'antidian-sidebar') {
				this.lastContentLeaf = leaf;
			}
			update();
		});
		const fileRef = this.app.workspace.on('file-open', update);
		const editorRef = this.app.workspace.on('editor-change', update);
		const layoutRef = this.app.workspace.on('layout-change', update);

		let highlightFrameId: number | null = null;
		const scheduleHighlightSync = () => {
			this.syncSelectionVisualHighlight();
			if (highlightFrameId !== null) window.cancelAnimationFrame(highlightFrameId);
			highlightFrameId = window.requestAnimationFrame(() => {
				highlightFrameId = null;
				this.syncSelectionVisualHighlight();
			});
		};

		const onSelectionChange = () => {
			update();
		};
		const onFocusChange = () => {
			scheduleHighlightSync();
		};
		const onPointerDown = (evt: PointerEvent) => {
			const target = evt.target as Element | null;
			if (target?.closest?.(ANTIDIAN_FOCUS_SELECTOR)) {
				this.handoffGraceUntil = Date.now() + SELECTION_HANDOFF_GRACE_MS;
			} else {
				this.handoffGraceUntil = 0;
			}
			scheduleHighlightSync();
		};

		document.addEventListener('selectionchange', onSelectionChange);
		document.addEventListener('focusin', onFocusChange, true);
		document.addEventListener('focusout', onFocusChange, true);
		document.addEventListener('pointerdown', onPointerDown, true);
		this.pollTimer = window.setInterval(() => {
			this.pollExternalSelections();
		}, SELECTION_POLL_MS);

		this.cleanups.push(
			() => this.app.workspace.offref(leafRef),
			() => this.app.workspace.offref(fileRef),
			() => this.app.workspace.offref(editorRef),
			() => this.app.workspace.offref(layoutRef),
			() => document.removeEventListener('selectionchange', onSelectionChange),
			() => document.removeEventListener('focusin', onFocusChange, true),
			() => document.removeEventListener('focusout', onFocusChange, true),
			() => document.removeEventListener('pointerdown', onPointerDown, true),
			() => {
				if (highlightFrameId !== null) {
					window.cancelAnimationFrame(highlightFrameId);
					highlightFrameId = null;
				}
			},
		);
	}

	private pollExternalSelections(): void {
		if (this.listeners.size === 0) return;
		const editorChanged = this.updateEditorSelectionSync();
		this.syncSelectionVisualHighlight();
		const leaf = this.getCandidateContentLeaf();
		const view = leaf?.view as (ItemView & { containerEl?: HTMLElement }) | undefined;
		const viewType = view?.getViewType?.() ?? '';
		const needsCanvas = viewType === 'canvas' || Boolean(this.cachedCanvasSelection);
		const needsBrowser =
			Boolean(view?.containerEl && this.isBrowserLikeView(viewType, view.containerEl)) ||
			Boolean(this.cachedBrowserSelection);
		const canvasChanged = needsCanvas && this.updateCanvasSelectionSync();
		if (editorChanged || canvasChanged) {
			this.notify();
		}
		if (needsBrowser) {
			void this.pollBrowserSelection();
		}
	}

	private resolveContentLeaf(): WorkspaceLeaf | null {
		const recent = this.app.workspace.getMostRecentLeaf?.();
		if (recent && (recent.view?.getViewType?.() ?? '') !== 'antidian-sidebar') {
			return recent;
		}
		const rootSplit = (this.app.workspace as { rootSplit?: unknown }).rootSplit;
		if (rootSplit) {
			const rootRecent = (
				this.app.workspace as { getMostRecentLeaf?: (root?: unknown) => WorkspaceLeaf | null }
			).getMostRecentLeaf?.(rootSplit);
			if (rootRecent && (rootRecent.view?.getViewType?.() ?? '') !== 'antidian-sidebar') {
				return rootRecent;
			}
		}
		if (
			this.lastContentLeaf &&
			(this.lastContentLeaf.view?.getViewType?.() ?? '') !== 'antidian-sidebar' &&
			this.lastContentLeaf.view?.containerEl?.isConnected !== false
		) {
			return this.lastContentLeaf;
		}
		return null;
	}

	private getCandidateContentLeaf(): WorkspaceLeaf | null {
		return this.resolveContentLeaf();
	}

	private extractMarkdownSelectionDetails(view: MarkdownView): {
		text: string;
		visual: VisualSelectionRange;
	} | null {
		const isPreview = view.getMode?.() === 'preview';
		if (!isPreview) {
			const cmSel = ObsidianEditorAdapter.getSelection(view.editor);
			if (cmSel && cmSel.trim().length > 0) {
				const cm = (view.editor as unknown as { cm?: EditorView }).cm;
				const main = cm?.state.selection.main;
				const visual: VisualSelectionRange =
					cm && main && main.from < main.to
						? { editorView: cm, from: main.from, to: main.to }
						: {};
				return { text: cmSel, visual };
			}
		}

		// Reading View (or embedded blocks when editor DOM holds the selection)
		if (isPreview || !this.isAntidianFocused()) {
			const containerEl = view.containerEl;
			const docSel = containerEl?.ownerDocument?.getSelection?.();
			if (docSel && docSel.rangeCount > 0 && !docSel.isCollapsed) {
				const anchorInView = Boolean(docSel.anchorNode && containerEl.contains(docSel.anchorNode));
				const focusInView = Boolean(docSel.focusNode && containerEl.contains(docSel.focusNode));
				if (anchorInView || focusInView) {
					const text = docSel.toString();
					if (text.trim().length > 0) {
						const domRanges: Range[] = [];
						for (let i = 0; i < docSel.rangeCount; i++) {
							domRanges.push(docSel.getRangeAt(i).cloneRange());
						}
						return { text, visual: { domRanges } };
					}
				}
			}
		}
		return null;
	}

	private clearSelectionVisualHighlight(target = this.cachedVisualSelection): void {
		if (target?.editorView) {
			hideEditorSelectionHighlight(target.editorView);
		}
		hideDomSelectionHighlight();
	}

	private syncSelectionVisualHighlight(): void {
		const visual = this.cachedVisualSelection;
		if (!visual || !this.cachedEditorSelection) {
			this.clearSelectionVisualHighlight();
			return;
		}
		if (visual.editorView && visual.from !== undefined && visual.to !== undefined) {
			const doc = visual.editorView.dom.ownerDocument ?? document;
			const activeEl = doc.activeElement as Node | null;
			const editorFocused = Boolean(
				visual.editorView.hasFocus ||
				(activeEl && visual.editorView.dom.contains(activeEl)),
			);
			if (editorFocused && !this.isAntidianFocused()) {
				hideEditorSelectionHighlight(visual.editorView);
			} else {
				showEditorSelectionHighlight(visual.editorView, visual.from, visual.to);
			}
			return;
		}
		if (visual.domRanges && visual.domRanges.length > 0) {
			if (this.isAntidianFocused() || Date.now() <= this.handoffGraceUntil) {
				showDomSelectionHighlight(visual.domRanges);
			} else {
				hideDomSelectionHighlight();
			}
		}
	}

	private updateEditorSelectionSync(): boolean {
		const markdownView = this.getActiveMarkdownView();
		const isMarkdownTarget = Boolean(markdownView);
		const liveFilePath = markdownView?.file?.path;
		const details = markdownView ? this.extractMarkdownSelectionDetails(markdownView) : null;
		const liveSelection = details?.text;
		const preserveOnBlur =
			this.isAntidianFocused() || Date.now() <= this.handoffGraceUntil;

		const next = resolveNextEditorSelection({
			cached: this.cachedEditorSelection,
			liveSelection,
			liveFilePath,
			isMarkdownTarget,
			preserveOnBlur,
		});

		const visualChanged =
			Boolean(details) &&
			(this.cachedVisualSelection?.editorView !== details?.visual.editorView ||
				this.cachedVisualSelection?.from !== details?.visual.from ||
				this.cachedVisualSelection?.to !== details?.visual.to);

		if (details && next) {
			if (
				this.cachedVisualSelection?.editorView &&
				this.cachedVisualSelection.editorView !== details.visual.editorView
			) {
				hideEditorSelectionHighlight(this.cachedVisualSelection.editorView);
			}
			this.cachedVisualSelection = details.visual;
		} else if (!next) {
			this.clearSelectionVisualHighlight();
			this.cachedVisualSelection = undefined;
		}

		const textChanged =
			this.cachedEditorSelection?.filePath !== next?.filePath ||
			this.cachedEditorSelection?.text !== next?.text;

		this.cachedEditorSelection = next;
		if (textChanged || visualChanged) {
			this.syncSelectionVisualHighlight();
		}
		return textChanged;
	}

	private updateCanvasSelectionSync(): boolean {
		const leaf = this.getCandidateContentLeaf();
		const view = leaf?.view as CanvasViewLike | undefined;
		let next: CanvasSelectionContext | undefined;

		if (view?.getViewType?.() === 'canvas' && view.canvas?.selection) {
			const canvasPath = typeof view.file?.path === 'string' ? view.file.path : '';
			if (canvasPath) {
				const selected = [...view.canvas.selection].slice(0, MAX_CANVAS_NODES);
				const nodeIds: string[] = [];
				const nodeSummaries: string[] = [];
				for (const node of selected) {
					if (typeof node.id !== 'string' || !node.id) continue;
					nodeIds.push(node.id);
					nodeSummaries.push(this.formatCanvasNodeSummary(node.id, node));
				}
				if (nodeIds.length > 0) {
					next = { canvasPath, nodeIds, nodeSummaries };
				}
			}
		} else if (
			this.cachedCanvasSelection &&
			this.isAntidianFocused() &&
			this.app.workspace
				.getLeavesOfType('canvas')
				.some((l) => (l.view as CanvasViewLike).file?.path === this.cachedCanvasSelection?.canvasPath)
		) {
			return false;
		}

		if (this.isSameCanvasSelection(this.cachedCanvasSelection, next)) {
			return false;
		}
		this.cachedCanvasSelection = next;
		return true;
	}

	private formatCanvasNodeSummary(id: string, node: CanvasSelectionNode): string {
		let detail = '';
		if (typeof node.file?.path === 'string' && node.file.path) {
			detail = `file: [[${node.file.path}]]`;
		} else if (typeof node.text === 'string' && node.text.trim()) {
			detail = node.text.replace(/\s+/g, ' ').trim();
		} else if (typeof node.label === 'string' && node.label.trim()) {
			detail = `group: ${node.label.trim()}`;
		} else if (typeof node.url === 'string' && node.url.trim()) {
			detail = node.url.trim();
		}
		if (detail.length > MAX_CANVAS_NODE_SUMMARY_CHARS) {
			detail = `${detail.slice(0, MAX_CANVAS_NODE_SUMMARY_CHARS)}…`;
		}
		return detail ? `- ${id}: ${detail}` : `- ${id}`;
	}

	private isSameCanvasSelection(
		a: CanvasSelectionContext | undefined,
		b: CanvasSelectionContext | undefined,
	): boolean {
		if (!a && !b) return true;
		if (!a || !b) return false;
		return (
			a.canvasPath === b.canvasPath &&
			a.nodeIds.length === b.nodeIds.length &&
			a.nodeIds.every((id, i) => id === b.nodeIds[i])
		);
	}

	private isAntidianFocused(): boolean {
		const activeEl = activeDocument?.activeElement ?? document.activeElement;
		return Boolean(activeEl?.closest?.(ANTIDIAN_FOCUS_SELECTOR));
	}

	private isBrowserLikeView(viewType: string, containerEl: HTMLElement): boolean {
		const normalized = viewType.toLowerCase();
		if (
			normalized.includes('surfing') ||
			normalized.includes('browser') ||
			normalized.includes('webview') ||
			normalized === 'webviewer'
		) {
			return true;
		}
		return Boolean(containerEl.querySelector('webview, iframe'));
	}

	private async pollBrowserSelection(): Promise<void> {
		const gen = ++this.pollGeneration;
		const leaf = this.getCandidateContentLeaf();
		const view = leaf?.view as (ItemView & { containerEl?: HTMLElement }) | undefined;
		const containerEl = view?.containerEl;
		const viewType = view?.getViewType?.() ?? '';

		if (!view || !containerEl || !this.isBrowserLikeView(viewType, containerEl)) {
			if (this.cachedBrowserSelection && !this.isAntidianFocused()) {
				this.cachedBrowserSelection = undefined;
				this.notify();
			}
			return;
		}

		const text = await this.extractBrowserSelectedText(containerEl);
		if (gen !== this.pollGeneration) return;

		if (!text) {
			if (this.cachedBrowserSelection && !this.isAntidianFocused()) {
				this.cachedBrowserSelection = undefined;
				this.notify();
			}
			return;
		}

		const clipped =
			text.length > MAX_BROWSER_SELECTION_CHARS
				? text.slice(0, MAX_BROWSER_SELECTION_CHARS)
				: text;
		const { url, title } = this.extractBrowserMeta(view, containerEl);
		const next: BrowserSelectionContext = {
			text: clipped,
			url,
			title,
			source: viewType || undefined,
		};

		if (
			this.cachedBrowserSelection?.text === next.text &&
			this.cachedBrowserSelection?.url === next.url &&
			this.cachedBrowserSelection?.title === next.title
		) {
			return;
		}
		this.cachedBrowserSelection = next;
		this.notify();
	}

	private extractBrowserMeta(
		view: ItemView,
		containerEl: HTMLElement,
	): { url?: string; title?: string } {
		const state = view.getState?.() as Record<string, unknown> | undefined;
		const webview = containerEl.querySelector<BrowserLikeWebview>('webview');
		let url: string | undefined;
		if (typeof webview?.getURL === 'function') {
			try {
				url = webview.getURL() || undefined;
			} catch {
				// ignore
			}
		}
		if (!url) {
			const attrUrl = webview?.getAttribute('src');
			if (attrUrl) url = attrUrl;
			else if (typeof state?.url === 'string' && state.url) url = state.url;
		}

		let title: string | undefined;
		if (typeof webview?.getTitle === 'function') {
			try {
				title = webview.getTitle() || undefined;
			} catch {
				// ignore
			}
		}
		if (!title && typeof view.getDisplayText === 'function') {
			const display = view.getDisplayText();
			if (display) title = display;
		}
		return { url, title };
	}

	private async extractBrowserSelectedText(containerEl: HTMLElement): Promise<string | null> {
		const webview = containerEl.querySelector<BrowserLikeWebview>('webview');
		if (webview && typeof webview.executeJavaScript === 'function') {
			try {
				const res = await webview.executeJavaScript('window.getSelection()?.toString() ?? ""', false);
				if (typeof res === 'string' && res.trim()) {
					return res.trim();
				}
			} catch {
				// ignore cross-origin or disposed webview errors
			}
		}

		const iframe = containerEl.querySelector('iframe');
		if (iframe) {
			try {
				const sel = iframe.contentWindow?.getSelection()?.toString();
				if (sel && sel.trim()) return sel.trim();
			} catch {
				// cross-origin iframe
			}
		}

		const docSel = containerEl.ownerDocument?.getSelection?.();
		if (docSel && docSel.rangeCount > 0 && containerEl.contains(docSel.anchorNode)) {
			const text = docSel.toString().trim();
			if (text) return text;
		}
		return null;
	}

	destroy(): void {
		this.clearSelectionVisualHighlight();
		this.cachedVisualSelection = undefined;
		this.cachedEditorSelection = undefined;
		if (this.pollTimer !== null) {
			window.clearInterval(this.pollTimer);
			this.pollTimer = null;
		}
		for (const cleanup of this.cleanups) {
			cleanup();
		}
		this.cleanups = [];
		this.listeners.clear();
	}
}
