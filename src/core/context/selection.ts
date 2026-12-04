export interface CachedEditorSelection {
	filePath?: string;
	text: string;
}

export interface SelectionRetentionInput {
	cached?: CachedEditorSelection;
	liveSelection?: string;
	liveFilePath?: string;
	isMarkdownTarget: boolean;
	preserveOnBlur: boolean;
}

/** Counts non-empty visual lines in a captured editor selection. */
export function countSelectionLines(text: string): number {
	const normalized = text.replace(/\r\n/g, '\n');
	return normalized.split('\n').length;
}

/** Formats the compact label displayed on the PromptBar selection pill. */
export function formatSelectionPillLabel(text: string): string {
	const lines = countSelectionLines(text);
	return lines === 1 ? '1 line selected' : `${lines} lines selected`;
}

/** Resolves the next cached editor selection across focus handoffs into chat UI. */
export function resolveNextEditorSelection(
	input: SelectionRetentionInput,
): CachedEditorSelection | undefined {
	const live = input.liveSelection;
	if (input.isMarkdownTarget && live && live.trim().length > 0) {
		return {
			filePath: input.liveFilePath,
			text: live,
		};
	}

	if (
		input.cached &&
		input.preserveOnBlur &&
		(!input.isMarkdownTarget || input.liveFilePath === input.cached.filePath)
	) {
		return input.cached;
	}

	return undefined;
}
