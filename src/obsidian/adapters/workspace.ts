import type { EditorView } from '@codemirror/view';
import { FileView, MarkdownView, WorkspaceWindow, type App, type ItemView, type WorkspaceLeaf } from 'obsidian';
import { IgnoreRules, withoutIgnoredContext, type IgnoreMatcher } from '../../core/ignore';
import type {
	ActiveContext,
	CanvasSelectionContext,
	ContextService,
	ExcalidrawSelectionContext,
} from '../../core/types/context';
import {
	buildCanvasSelection,
	buildExcalidrawSelection,
	canvasSelectionKey,
	excalidrawSelectionKey,
	type CachedEditorSelection,
	type CanvasNodeSnapshot,
	type ExcalidrawElementSnapshot,
	resolveNextEditorSelection,
} from '../../core/context/selection';
import {
	cancelHighlightRetriesForWindow,
	hideDomSelectionHighlight,
	hideEditorSelectionHighlight,
	showDomSelectionHighlight,
	showEditorSelectionHighlight,
} from '../editor/selection-highlight';
import { ObsidianEditorAdapter } from './editor';

type VisualSelection =
	| { editorView: EditorView; from: number; to: number }
	| { domRanges: Range[] };

type CanvasCardData = {
	id?: unknown;
	text?: unknown;
	file?: unknown;
	label?: unknown;
	url?: unknown;
};
type CanvasNode = CanvasCardData & { getData?: () => CanvasCardData };
type CanvasView = ItemView & {
	canvas?: { selection?: Set<CanvasNode> };
	file?: { path?: unknown };
};
type ExcalidrawRawElement = ExcalidrawElementSnapshot & {
	containerId?: unknown;
};
type ExcalidrawView = ItemView & {
	file?: { path?: unknown };
	excalidrawAPI?: {
		getAppState?: () => { selectedElementIds?: Record<string, boolean> } | null | undefined;
		getSceneElements?: () => readonly ExcalidrawRawElement[] | null | undefined;
	};
	getViewSelectedElements?: () => readonly ExcalidrawRawElement[] | null | undefined;
};

const CANVAS_REFRESH_MS = 450;
const HANDOFF_GRACE_MS = 1500;
/** Antidian's own UI, including menus and popovers mounted outside the sidebar. */
const ANTIDIAN_FOCUS_SELECTOR = [
	'.antidian-sidebar-container',
	'.antidian-session-drawer',
	'.antidian-model-menu',
	'.antidian-usage-popup',
	'.antidian-quote-popover',
].join(', ');

export interface WorkspaceAdapterOptions {
	/** Whether to list the other notes open in tabs (a user setting). */
	includeOpenTabs?: () => boolean;
	/** Files kept from the agent: nothing of them is in the context. */
	ignored?: IgnoreMatcher;
}

interface DocumentBinding {
	schedule: () => void;
	dispose: () => void;
}

export class ObsidianWorkspaceAdapter implements ContextService {
	private readonly app: App;
	private readonly includeOpenTabs: () => boolean;
	private readonly ignored: IgnoreMatcher;
	private readonly listeners = new Set<(context: ActiveContext) => void>();
	private readonly cleanups: (() => void)[] = [];
	private readonly documents = new Map<Document, DocumentBinding>();
	private contentLeaf: WorkspaceLeaf | null = null;
	private selectionView: MarkdownView | null = null;
	private cachedEditorSelection: CachedEditorSelection | undefined;
	private cachedVisualSelection: VisualSelection | undefined;
	private cachedCanvasSelection: CanvasSelectionContext | undefined;
	private cachedExcalidrawSelection: ExcalidrawSelectionContext | undefined;
	private handoffUntil = 0;
	private canvasTimer: number | null = null;
	private destroyed = false;
	/** What listeners were last told, so unchanged context is not sent again. */
	private notifiedKey: string | null = null;

	constructor(app: App, options: WorkspaceAdapterOptions = {}) {
		this.app = app;
		this.includeOpenTabs = options.includeOpenTabs ?? (() => false);
		this.ignored = options.ignored ?? new IgnoreRules();
		this.initListeners();
	}

	getActiveContext(): ActiveContext {
		if (this.destroyed) return {};
		return this.refreshContext(true).context;
	}

	onContextChange(callback: (context: ActiveContext) => void): () => void {
		if (this.destroyed) return () => {};
		this.listeners.add(callback);
		this.notifiedKey = null;
		callback(this.getActiveContext());
		return () => {
			this.listeners.delete(callback);
			if (this.listeners.size === 0) this.stopCanvasRefresh();
		};
	}

	/** Tells listeners about the context again after the ignore rules changed. */
	refresh(): void {
		this.notify();
	}

	private get hostWindow(): Window | null {
		return this.app.workspace.containerEl.ownerDocument.defaultView;
	}

	private isContentLeaf(leaf: WorkspaceLeaf): boolean {
		if (leaf.view.getViewType() === 'antidian-sidebar') return false;
		const root = leaf.getRoot();
		return root === this.app.workspace.rootSplit || root instanceof WorkspaceWindow;
	}

	private resolveContentLeaf(): WorkspaceLeaf | null {
		if (this.contentLeaf?.view.containerEl.isConnected && this.isContentLeaf(this.contentLeaf)) {
			return this.contentLeaf;
		}
		const recent = this.app.workspace.getMostRecentLeaf();
		this.contentLeaf = recent && this.isContentLeaf(recent) ? recent : null;
		return this.contentLeaf;
	}

	/**
	 * Reads the active note, selection and cursor. `withOpenFiles` also lists
	 * the notes open in other tabs (only a turn's context needs them).
	 */
	private refreshContext(withOpenFiles: boolean): { context: ActiveContext; selectionChanged: boolean } {
		const leaf = this.resolveContentLeaf();
		const view = leaf?.view;
		const markdown = view instanceof MarkdownView ? view : null;
		// Any open file counts as the active one (a canvas, PDF, or base too), as
		// before; only a Markdown editor has a text selection and a cursor.
		const path = view instanceof FileView ? view.file?.path : undefined;
		const editorChanged = this.updateEditorSelection(markdown);
		const canvas = view?.getViewType() === 'canvas' ? view as CanvasView : undefined;
		const nextCanvas = this.readCanvasSelection(canvas);
		const canvasChanged = canvasSelectionKey(this.cachedCanvasSelection) !== canvasSelectionKey(nextCanvas);
		this.cachedCanvasSelection = nextCanvas;
		const excalidraw = view?.getViewType() === 'excalidraw' ? view as ExcalidrawView : undefined;
		const nextExcalidraw = this.readExcalidrawSelection(excalidraw);
		const excalidrawChanged =
			excalidrawSelectionKey(this.cachedExcalidrawSelection) !== excalidrawSelectionKey(nextExcalidraw);
		this.cachedExcalidrawSelection = nextExcalidraw;
		this.syncCanvasRefresh(Boolean(canvas || excalidraw));
		return {
			context: withoutIgnoredContext({
				activeFile: path,
				selection: this.cachedEditorSelection?.text,
				cursor: ObsidianEditorAdapter.getCursor(markdown?.editor),
				openFiles: withOpenFiles && this.includeOpenTabs() ? this.getOpenNotePaths(path) : undefined,
				canvasSelection: nextCanvas,
				excalidrawSelection: nextExcalidraw,
			}, this.ignored),
			selectionChanged: editorChanged || canvasChanged || excalidrawChanged,
		};
	}

	/**
	 * Tells listeners about a changed context. Runs on events as frequent as
	 * keystrokes, so it does nothing while no conversation tab listens, and
	 * listeners hear only of changes to what they show (the cursor is read when
	 * a turn is sent, not here).
	 */
	private notify(onlyWhenSelectionChanges = false): void {
		if (this.destroyed || this.listeners.size === 0) return;
		const { context, selectionChanged } = this.refreshContext(false);
		if (onlyWhenSelectionChanges && !selectionChanged) return;
		const key = JSON.stringify([
			context.activeFile,
			context.ignoredFile,
			context.selection,
			canvasSelectionKey(context.canvasSelection),
			excalidrawSelectionKey(context.excalidrawSelection),
		]);
		if (key === this.notifiedKey) return;
		this.notifiedKey = key;
		for (const listener of this.listeners) listener(context);
	}

	/** Notifies on the next frame of `doc`, once however many events arrive before it. */
	private scheduleNotify(doc: Document = this.app.workspace.containerEl.ownerDocument): void {
		const binding = this.documents.get(doc);
		if (binding) binding.schedule();
		else this.notify();
	}

	private getOpenNotePaths(activePath?: string): string[] {
		const paths = new Set<string>();
		this.app.workspace.iterateRootLeaves((leaf) => {
			const view = leaf.getViewState();
			const file: unknown = view.state?.file;
			if (view.type === 'markdown' && typeof file === 'string' && file !== activePath) paths.add(file);
		});
		return [...paths];
	}

	private initListeners(): void {
		const workspace = this.app.workspace;
		const bindExistingDocuments = () => {
			this.bindDocument(workspace.containerEl.ownerDocument);
			workspace.iterateAllLeaves((leaf) => this.bindDocument(leaf.view.containerEl.ownerDocument));
		};
		const refs = [
			workspace.on('active-leaf-change', (leaf) => {
				if (leaf && this.isContentLeaf(leaf) && leaf !== this.contentLeaf) {
					this.handoffUntil = 0;
					this.contentLeaf = leaf;
				}
				this.notify();
			}),
			workspace.on('file-open', () => this.notify()),
			workspace.on('editor-change', (editor) => {
				if (editor === this.selectionView?.editor) this.clearEditorSelection();
				// Fires on every keystroke: the input event's frame covers it.
				const cm = (editor as unknown as { cm?: EditorView }).cm;
				this.scheduleNotify(cm?.dom.ownerDocument);
			}),
			workspace.on('layout-change', () => { bindExistingDocuments(); this.notify(); }),
			workspace.on('window-open', (_root, win) => this.bindDocument(win.document)),
			workspace.on('window-close', (_root, win) => this.unbindWindow(win)),
		];
		for (const ref of refs) this.cleanups.push(() => workspace.offref(ref));
		bindExistingDocuments();
	}

	private bindDocument(doc: Document): void {
		if (this.destroyed || this.documents.has(doc)) return;
		const win = doc.defaultView;
		if (!win) return;
		let frame: number | null = null;
		const schedule = () => {
			if (frame !== null) return;
			frame = win.requestAnimationFrame(() => {
				frame = null;
				this.notify();
			});
		};
		const pointerDown = (event: PointerEvent) => {
			const target = event.target as Element | null;
			this.handoffUntil = target?.closest?.(ANTIDIAN_FOCUS_SELECTOR)
				? Date.now() + HANDOFF_GRACE_MS : 0;
			schedule();
		};
		doc.addEventListener('pointerdown', pointerDown, true);
		doc.addEventListener('pointerup', schedule);
		doc.addEventListener('selectionchange', schedule);
		doc.addEventListener('focusin', schedule);
		doc.addEventListener('focusout', schedule);
		doc.addEventListener('input', schedule);
		doc.addEventListener('keyup', schedule);
		win.addEventListener('focus', schedule);
		this.documents.set(doc, {
			schedule,
			dispose: () => {
				if (frame !== null) win.cancelAnimationFrame(frame);
				doc.removeEventListener('pointerdown', pointerDown, true);
				doc.removeEventListener('pointerup', schedule);
				doc.removeEventListener('selectionchange', schedule);
				doc.removeEventListener('focusin', schedule);
				doc.removeEventListener('focusout', schedule);
				doc.removeEventListener('input', schedule);
				doc.removeEventListener('keyup', schedule);
				win.removeEventListener('focus', schedule);
			},
		});
	}

	private unbindWindow(win: Window): void {
		cancelHighlightRetriesForWindow(win);
		for (const [doc, binding] of this.documents) {
			if (doc.defaultView !== win && doc !== win.document) continue;
			binding.dispose();
			this.documents.delete(doc);
			if (this.selectionView?.containerEl.ownerDocument === doc) this.clearEditorSelection(false);
			if (this.contentLeaf?.view.containerEl.ownerDocument === doc) {
				this.contentLeaf = null;
				this.cachedCanvasSelection = undefined;
				this.cachedExcalidrawSelection = undefined;
				this.stopCanvasRefresh();
			}
		}
		this.handoffUntil = 0;
		const main = this.app.workspace.containerEl.ownerDocument;
		this.documents.get(main)?.schedule();
	}

	private syncCanvasRefresh(hasCanvas: boolean): void {
		if (!hasCanvas || this.listeners.size === 0) {
			this.stopCanvasRefresh();
			return;
		}
		if (this.canvasTimer !== null) return;
		// Canvas has no public selection-change event. Poll only the selected local cards
		// in the current Canvas, while a composer is present; never poll guest webpages.
		this.canvasTimer = this.hostWindow?.setInterval(() => this.notify(true), CANVAS_REFRESH_MS) ?? null;
	}

	private stopCanvasRefresh(): void {
		if (this.canvasTimer !== null) this.hostWindow?.clearInterval(this.canvasTimer);
		this.canvasTimer = null;
	}

	private readCanvasSelection(view?: CanvasView): CanvasSelectionContext | undefined {
		const canvasPath = view?.file?.path;
		if (typeof canvasPath !== 'string' || !view?.canvas?.selection) return;
		function* snapshots(nodes: Iterable<CanvasNode>): Iterable<CanvasNodeSnapshot> {
			for (const node of nodes) {
				const data = node.getData?.() ?? node;
				const file = data.file ?? node.file;
				yield {
					id: data.id ?? node.id,
					text: data.text ?? node.text,
					filePath: typeof file === 'string' ? file : (file as { path?: unknown } | undefined)?.path,
					label: data.label ?? node.label,
					isLink: typeof (data.url ?? node.url) === 'string',
				};
			}
		}
		return buildCanvasSelection(canvasPath, snapshots(view.canvas.selection));
	}

	private readExcalidrawSelection(view?: ExcalidrawView): ExcalidrawSelectionContext | undefined {
		const filePath = view?.file?.path;
		if (typeof filePath !== 'string' || !filePath || !view) return;
		try {
			const api = view.excalidrawAPI;
			const selectedMap = api?.getAppState?.()?.selectedElementIds;
			const rawElements = api?.getSceneElements?.();
			if (selectedMap && typeof selectedMap === 'object' && Array.isArray(rawElements)) {
				// One pass (this runs on every poll): keep the selected elements, and the
				// text bound to a selected container, which can come before or after it.
				const allElements: readonly ExcalidrawRawElement[] = rawElements;
				const boundTextByContainer = new Map<string, string>();
				const selectedElements: ExcalidrawRawElement[] = [];
				for (const el of allElements) {
					if (el.isDeleted === true) continue;
					if (typeof el.id === 'string' && selectedMap[el.id]) selectedElements.push(el);
					if (
						el.type === 'text' &&
						typeof el.containerId === 'string' &&
						selectedMap[el.containerId] &&
						typeof el.text === 'string' &&
						el.text.trim()
					) {
						boundTextByContainer.set(el.containerId, el.text);
					}
				}
				const selected: ExcalidrawElementSnapshot[] = selectedElements.map((el) => ({
					id: el.id,
					type: el.type,
					text:
						typeof el.text === 'string' && el.text.trim()
							? el.text
							: boundTextByContainer.get(el.id as string),
					name: el.name,
					isDeleted: el.isDeleted,
				}));
				return buildExcalidrawSelection(filePath, selected);
			}
			const fallbackSelected = view.getViewSelectedElements?.();
			if (Array.isArray(fallbackSelected)) {
				const fallbackElements: readonly ExcalidrawRawElement[] = fallbackSelected;
				return buildExcalidrawSelection(filePath, fallbackElements);
			}
		} catch {
			// Ignore malformed third-party Excalidraw view state.
		}
		return undefined;
	}

	private isHandoff(): boolean {
		const focused = typeof activeDocument !== 'undefined' ? activeDocument.activeElement : null;
		return Boolean(focused?.closest(ANTIDIAN_FOCUS_SELECTOR)) || Date.now() <= this.handoffUntil;
	}

	private extractMarkdownSelection(view: MarkdownView, handoff: boolean): {
		text: string;
		visual?: VisualSelection;
	} | null {
		const preview = view.getMode() === 'preview';
		if (!preview) {
			const text = ObsidianEditorAdapter.getSelection(view.editor);
			if (text?.trim()) {
				const cm = (view.editor as unknown as { cm?: EditorView }).cm;
				const range = cm?.state.selection.main;
				return { text, visual: cm && range && range.from < range.to
					? { editorView: cm, from: range.from, to: range.to }
					: undefined };
			}
		}
		if (!preview && handoff) return null;

		const container = view.containerEl;
		const selection = container.ownerDocument.getSelection();
		if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
		const ranges: Range[] = [];
		for (let i = 0; i < selection.rangeCount; i++) {
			const range = selection.getRangeAt(i);
			// Both ends must stay inside this note; never pick up adjacent UI text.
			if (!container.contains(range.startContainer) || !container.contains(range.endContainer)) return null;
			ranges.push(range.cloneRange());
		}
		const text = selection.toString();
		return text.trim() ? { text, visual: { domRanges: ranges } } : null;
	}

	private updateEditorSelection(view: MarkdownView | null): boolean {
		const previous = this.cachedEditorSelection;
		if (view !== this.selectionView) this.clearEditorSelection();
		this.selectionView = view;
		const handoff = this.isHandoff();
		const details = view ? this.extractMarkdownSelection(view, handoff) : null;
		const next = resolveNextEditorSelection({
			cached: this.cachedEditorSelection,
			liveSelection: details?.text,
			liveFilePath: view?.file?.path,
			isMarkdownTarget: Boolean(view),
			preserveOnBlur: handoff,
		});
		if (details || !next) {
			const old = this.cachedVisualSelection;
			const visual = details?.visual;
			if (old && 'editorView' in old && (!visual || !('editorView' in visual) || old.editorView !== visual.editorView)) {
				hideEditorSelectionHighlight(old.editorView);
			}
			this.cachedVisualSelection = visual;
		}
		this.cachedEditorSelection = next;
		const visual = this.cachedVisualSelection;
		if (visual && 'editorView' in visual) {
			hideDomSelectionHighlight();
			if (handoff && !visual.editorView.hasFocus) {
				showEditorSelectionHighlight(visual.editorView, visual.from, visual.to);
			} else hideEditorSelectionHighlight(visual.editorView);
		} else if (visual && handoff) {
			showDomSelectionHighlight(visual.domRanges);
		} else hideDomSelectionHighlight();
		return previous?.filePath !== next?.filePath || previous?.text !== next?.text;
	}

	private clearEditorSelection(allowRetry = true): void {
		const visual = this.cachedVisualSelection;
		if (visual && 'editorView' in visual) hideEditorSelectionHighlight(visual.editorView, allowRetry);
		hideDomSelectionHighlight();
		this.cachedVisualSelection = undefined;
		this.cachedEditorSelection = undefined;
		this.selectionView = null;
	}

	destroy(): void {
		this.destroyed = true;
		this.stopCanvasRefresh();
		this.clearEditorSelection(false);
		cancelHighlightRetriesForWindow();
		this.contentLeaf = null;
		this.cachedCanvasSelection = undefined;
		this.cachedExcalidrawSelection = undefined;
		for (const binding of this.documents.values()) binding.dispose();
		this.documents.clear();
		for (const cleanup of this.cleanups) cleanup();
		this.cleanups.length = 0;
		this.listeners.clear();
		this.notifiedKey = null;
	}
}
