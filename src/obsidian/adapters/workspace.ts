import { App, MarkdownView } from 'obsidian';
import { ActiveContext, ContextService } from '../../core/types/context';
import { ObsidianEditorAdapter } from './editor';

export interface WorkspaceAdapterOptions {
	/** Whether to list the other notes open in tabs (a user setting). */
	includeOpenTabs?: () => boolean;
}

export class ObsidianWorkspaceAdapter implements ContextService {
	private app: App;
	private includeOpenTabs: () => boolean;
	private listeners: Set<(context: ActiveContext) => void> = new Set();
	private cleanups: (() => void)[] = [];

	constructor(app: App, options: WorkspaceAdapterOptions = {}) {
		this.app = app;
		this.includeOpenTabs = options.includeOpenTabs ?? (() => false);
		this.initListeners();
	}

	getActiveContext(): ActiveContext {
		const activeFile = this.app.workspace.getActiveFile();
		const markdownView =
			this.app.workspace.getActiveViewOfType(MarkdownView);
		const editor = markdownView?.editor;

		return {
			activeFile: activeFile ? activeFile.path : undefined,
			selection: ObsidianEditorAdapter.getSelection(editor),
			cursor: ObsidianEditorAdapter.getCursor(editor),
			openFiles: this.includeOpenTabs() ? this.getOpenNotePaths(activeFile?.path) : undefined,
		};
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
		const update = () => this.notify();

		const leafRef = this.app.workspace.on('active-leaf-change', update);
		const fileRef = this.app.workspace.on('file-open', update);
		const editorRef = this.app.workspace.on('editor-change', update);

		const onSelectionChange = () => {
			update();
		};

		activeDocument.addEventListener('selectionchange', onSelectionChange);

		this.cleanups.push(
			() => this.app.workspace.offref(leafRef),
			() => this.app.workspace.offref(fileRef),
			() => this.app.workspace.offref(editorRef),
			() =>
				activeDocument.removeEventListener(
					'selectionchange',
					onSelectionChange,
				),
		);
	}

	destroy(): void {
		for (const cleanup of this.cleanups) {
			cleanup();
		}
		this.cleanups = [];
		this.listeners.clear();
	}
}
