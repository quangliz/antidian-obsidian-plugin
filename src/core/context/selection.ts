import type {
	ActiveContext,
	CanvasSelectionContext,
	ExcalidrawSelectionContext,
} from '../types/context';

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

export interface ExcalidrawElementSnapshot {
	id?: unknown;
	type?: unknown;
	text?: unknown;
	name?: unknown;
	isDeleted?: unknown;
}

const MAX_EXCALIDRAW_ELEMENTS = 20;
const MAX_EXCALIDRAW_ELEMENT_SUMMARY_CHARS = 180;

/** Formats the compact label displayed on the PromptBar Excalidraw selection pill. */
export function formatExcalidrawSelectionPillLabel(count: number): string {
	return count === 1 ? '1 element selected' : `${count} elements selected`;
}

/** Summarizes selected local Excalidraw elements, skipping deleted or duplicate entries. */
export function buildExcalidrawSelection(
	filePath: string,
	elements: Iterable<ExcalidrawElementSnapshot>,
): ExcalidrawSelectionContext | undefined {
	const elementIds: string[] = [];
	const elementSummaries: string[] = [];
	const seen = new Set<string>();
	for (const element of elements) {
		if (element.isDeleted === true) continue;
		if (typeof element.id !== 'string' || !element.id || seen.has(element.id)) continue;
		seen.add(element.id);
		// Count every selected element, but only summarize the first few.
		if (elementIds.length >= MAX_EXCALIDRAW_ELEMENTS) continue;
		const type = typeof element.type === 'string' && element.type.trim() ? element.type.trim() : '';
		const rawLabel =
			typeof element.text === 'string' && element.text.trim()
				? element.text.replace(/\s+/g, ' ').trim()
				: typeof element.name === 'string' && element.name.trim()
					? element.name.replace(/\s+/g, ' ').trim()
					: '';
		const label =
			rawLabel.length > MAX_EXCALIDRAW_ELEMENT_SUMMARY_CHARS
				? `${rawLabel.slice(0, MAX_EXCALIDRAW_ELEMENT_SUMMARY_CHARS)}…`
				: rawLabel;
		const header = type ? `- ${element.id} (${type})` : `- ${element.id}`;
		elementIds.push(element.id);
		elementSummaries.push(label ? `${header}: ${label}` : header);
	}
	return filePath && elementIds.length
		? { filePath, elementIds, elementSummaries, totalCount: seen.size }
		: undefined;
}

/** How many Excalidraw elements are selected, including ones past the summary limit. */
export function excalidrawSelectionCount(context: ExcalidrawSelectionContext): number {
	return Math.max(context.totalCount ?? 0, context.elementIds.length);
}

/** One identity for the adapter, composer and compiler, including the summaries actually sent. */
export function excalidrawSelectionKey(context?: ExcalidrawSelectionContext): string | undefined {
	return context?.elementIds.length
		? JSON.stringify([
				context.filePath,
				context.elementIds,
				context.elementSummaries ?? [],
				excalidrawSelectionCount(context),
			])
		: undefined;
}

export interface VisibleSelectionContext {
	editor?: { path?: string; text: string };
	canvasKey?: string;
	excalidrawKey?: string;
}

/** An automatic selection can be attached only if the composer displayed it and it is still current. */
export function resolveVisibleSelections(
	current: ActiveContext,
	visible: VisibleSelectionContext,
): Pick<ActiveContext, 'selection' | 'canvasSelection' | 'excalidrawSelection'> {
	const result: Pick<ActiveContext, 'selection' | 'canvasSelection' | 'excalidrawSelection'> = {};
	if (visible.editor && visible.editor.path === current.activeFile &&
		visible.editor.text === current.selection && current.selection?.trim()) {
		result.selection = current.selection;
	}
	if (visible.canvasKey && visible.canvasKey === canvasSelectionKey(current.canvasSelection)) {
		result.canvasSelection = current.canvasSelection;
	}
	if (visible.excalidrawKey && visible.excalidrawKey === excalidrawSelectionKey(current.excalidrawSelection)) {
		result.excalidrawSelection = current.excalidrawSelection;
	}
	return result;
}
