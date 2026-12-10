import type { ActiveContext, CanvasSelectionContext } from '../types/context';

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
	return text.split(/\r\n|\r|\n/).filter((line) => line.trim().length > 0).length;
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
		input.isMarkdownTarget &&
		input.liveFilePath === input.cached.filePath
	) {
		return input.cached;
	}

	return undefined;
}

export interface CanvasNodeSnapshot {
	id?: unknown;
	text?: unknown;
	filePath?: unknown;
	label?: unknown;
	isLink?: boolean;
}

const MAX_CANVAS_NODES = 20;
const MAX_CANVAS_NODE_SUMMARY_CHARS = 180;

/** Summarize selected local cards only; a link card contributes no address or page contents. */
export function buildCanvasSelection(
	canvasPath: string,
	nodes: Iterable<CanvasNodeSnapshot>,
): CanvasSelectionContext | undefined {
	const nodeIds: string[] = [];
	const nodeSummaries: string[] = [];
	for (const node of nodes) {
		if (nodeIds.length >= MAX_CANVAS_NODES) break;
		if (typeof node.id !== 'string' || !node.id || nodeIds.includes(node.id)) continue;
		const item = typeof node.filePath === 'string' && node.filePath
			? `file: [[${node.filePath}]]`
			: typeof node.text === 'string' && node.text.trim()
				? node.text.replace(/\s+/g, ' ').trim()
				: typeof node.label === 'string' && node.label.trim()
					? `group: ${node.label.trim()}`
					: node.isLink ? 'link card' : '';
		const detail = item.length > MAX_CANVAS_NODE_SUMMARY_CHARS
			? `${item.slice(0, MAX_CANVAS_NODE_SUMMARY_CHARS)}…`
			: item;
		nodeIds.push(node.id);
		nodeSummaries.push(detail ? `- ${node.id}: ${detail}` : `- ${node.id}`);
	}
	return canvasPath && nodeIds.length ? { canvasPath, nodeIds, nodeSummaries } : undefined;
}

/** One identity for the adapter, composer and compiler, including the text actually sent. */
export function canvasSelectionKey(context?: CanvasSelectionContext): string | undefined {
	return context?.nodeIds.length
		? JSON.stringify([context.canvasPath, context.nodeIds, context.nodeSummaries ?? []])
		: undefined;
}

export interface VisibleSelectionContext {
	editor?: { path?: string; text: string };
	canvasKey?: string;
}

/** An automatic selection can be attached only if the composer displayed it and it is still current. */
export function resolveVisibleSelections(
	current: ActiveContext,
	visible: VisibleSelectionContext,
): Pick<ActiveContext, 'selection' | 'canvasSelection'> {
	const result: Pick<ActiveContext, 'selection' | 'canvasSelection'> = {};
	if (visible.editor && visible.editor.path === current.activeFile &&
		visible.editor.text === current.selection && current.selection?.trim()) {
		result.selection = current.selection;
	}
	if (visible.canvasKey && visible.canvasKey === canvasSelectionKey(current.canvasSelection)) {
		result.canvasSelection = current.canvasSelection;
	}
	return result;
}
