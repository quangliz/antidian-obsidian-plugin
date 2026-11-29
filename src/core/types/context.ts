export interface ActiveContext {
	activeFile?: string;
	selection?: string;
	cursor?: {
		line: number;
		ch: number;
	};
	/** Other notes open in tabs (only when the user turned this on); their outlines are sent, not their text. */
	openFiles?: string[];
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
