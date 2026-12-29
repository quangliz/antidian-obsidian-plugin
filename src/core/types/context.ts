export interface CanvasSelectionContext {
	canvasPath: string;
	nodeIds: string[];
	/** Optional human-readable summaries of selected nodes (text/file/label). */
	nodeSummaries?: string[];
}

export interface ExcalidrawSelectionContext {
	filePath: string;
	elementIds: string[];
	/** Optional human-readable summaries of selected elements (type/text/name). */
	elementSummaries?: string[];
	/** How many elements are selected; `elementIds` holds at most the first 20. */
	totalCount?: number;
}

export interface ActiveContext {
	activeFile?: string;
	selection?: string;
	cursor?: {
		line: number;
		ch: number;
	};
	/** Other notes open in tabs (only when the user turned this on); their outlines are sent, not their text. */
	openFiles?: string[];
	canvasSelection?: CanvasSelectionContext;
	excalidrawSelection?: ExcalidrawSelectionContext;
	/** The open file when `.antidianignore` hides it: shown in the composer, never sent. */
	ignoredFile?: string;
	/** Notes the user mentioned with `@` in this message: the message has the name, this the path. */
	mentionedNotes?: Array<{ name: string; path: string }>;
	/** Earlier conversations the user mentioned with `@` in this message. */
	mentionedConversations?: Array<{ id: string; title: string }>;
}

export interface ContextReference {
	path: string;
	heading?: string;
	reason: string;
	snippet?: string;
	chars?: number;
}

export interface ContextService {
	getActiveContext(): ActiveContext;
	onContextChange(callback: (context: ActiveContext) => void): () => void;
}
