import type { ChangeOperationType, FileDiff } from '../types/changes';
import { computeInlineDiffBlocks } from './inline-blocks';

export interface PendingReviewItem {
	callId: string;
	path: string;
	toolName: string;
	operationType: ChangeOperationType;
	additions: number;
	deletions: number;
	/** Destination path for `move` operations. */
	newPath?: string;
	/** Full diff used for first-hunk line calculation. */
	diff?: FileDiff;
	/** Zero-based turn index for deterministic ordering across turns. */
	turnIndex?: number;
	/** Zero-based step index within a turn. */
	stepIndex?: number;
}

export interface PendingReviewSummary {
	count: number;
	fileCount: number;
	totalAdditions: number;
	totalDeletions: number;
	countLabel: string;
	statsLabel: string;
}

/**
 * Returns pending reviews in stable review order (oldest turn first, then step
 * order within each turn), deduplicating repeated `callId` entries.
 */
export function orderPendingReviews(
	items: readonly PendingReviewItem[],
): PendingReviewItem[] {
	const seen = new Set<string>();
	const indexed: Array<{ item: PendingReviewItem; index: number }> = [];

	items.forEach((item, index) => {
		if (!item.callId || seen.has(item.callId)) return;
		seen.add(item.callId);
		indexed.push({ item, index });
	});

	indexed.sort((a, b) => {
		const turnDiff = (a.item.turnIndex ?? 0) - (b.item.turnIndex ?? 0);
		if (turnDiff !== 0) return turnDiff;
		const stepDiff =
			(a.item.stepIndex ?? a.index) - (b.item.stepIndex ?? b.index);
		if (stepDiff !== 0) return stepDiff;
		return a.index - b.index;
	});

	return indexed.map((entry) => entry.item);
}

/**
 * Cycles to the next or previous pending review target relative to
 * `currentCallId`. When `currentCallId` is absent or no longer pending, picks
 * the first item (`next`) or last item (`prev`).
 */
export function pickNextPendingReview(
	items: readonly PendingReviewItem[],
	currentCallId?: string | null,
	direction: 'next' | 'prev' = 'next',
): PendingReviewItem | null {
	if (items.length === 0) return null;
	if (!currentCallId) {
		return direction === 'prev'
			? (items[items.length - 1] ?? null)
			: (items[0] ?? null);
	}

	const currentIndex = items.findIndex((item) => item.callId === currentCallId);
	if (currentIndex === -1) {
		return direction === 'prev'
			? (items[items.length - 1] ?? null)
			: (items[0] ?? null);
	}

	const delta = direction === 'prev' ? -1 : 1;
	const nextIndex = (currentIndex + delta + items.length) % items.length;
	return items[nextIndex] ?? null;
}

/**
 * Computes the 1-based line number of the first inline diff hunk in the open
 * document using `computeInlineDiffBlocks`. Always clamped to `1..max(1, docLineCount)`.
 */
export function getFirstPendingDiffLine(
	diff: FileDiff,
	docLineCount: number,
): number {
	const maxLine = Math.max(1, docLineCount);
	const clamp = (line: number): number => Math.max(1, Math.min(maxLine, line));

	const blocks = computeInlineDiffBlocks(diff, maxLine);
	const first = blocks.find((block) => block.showActions) ?? blocks[0];
	if (!first) {
		if (diff.oldStartLine !== undefined && diff.oldStartLine >= 1) {
			return clamp(diff.oldStartLine);
		}
		return 1;
	}

	const firstRemoved = first.removedLines[0];
	if (firstRemoved !== undefined) {
		return clamp(firstRemoved);
	}
	if (first.anchorLine >= 1) {
		return clamp(first.anchorLine);
	}
	return 1;
}

/**
 * Whether a pending review item has inline editor diff decorations on an
 * existing vault file. Newly created files (`create`) do not exist on disk yet,
 * and `move` operations have no text hunks to decorate in the editor.
 */
export function canRevealInlineInEditor(
	item: Pick<PendingReviewItem, 'operationType' | 'diff'>,
): boolean {
	if (item.operationType === 'create' || item.operationType === 'move') {
		return false;
	}
	if (item.diff && item.diff.hunks.length === 0) {
		return false;
	}
	return true;
}

/** Extracts a concise display name from a vault path (stripping `.md`). */
export function pendingNoteName(path: string): string {
	const cleaned = path.replace(/\.md$/, '');
	const parts = cleaned.split('/');
	return parts[parts.length - 1] || path;
}

/** Formats `+add / -del` concisely for pills and headers. */
export function formatPendingStats(
	additions: number,
	deletions: number,
): string {
	const add = Math.max(0, additions);
	const del = Math.max(0, deletions);
	if (add > 0 && del > 0) return `+${add} / -${del}`;
	if (add > 0) return `+${add}`;
	if (del > 0) return `-${del}`;
	return '';
}

/** Concise count label in sentence case for the docked bar header. */
export function formatPendingCountLabel(count: number): string {
	return count === 1 ? '1 pending change' : `${count} pending changes`;
}

/** Concise badge text for settled thinking trace headers. */
export function formatWaitingApprovalBadge(count: number): string {
	return `${count} waiting approval`;
}

/** Short operation tag for non-edit mutations on file pills. */
export function formatPendingOperationTag(
	operationType: ChangeOperationType,
): string | null {
	switch (operationType) {
		case 'create':
			return 'New';
		case 'move':
			return 'Move';
		case 'delete':
			return 'Delete';
		default:
			return null;
	}
}

/** Aggregates pending reviews into header summary statistics. */
export function summarizePendingReviews(
	items: readonly PendingReviewItem[],
): PendingReviewSummary {
	const files = new Set<string>();
	let totalAdditions = 0;
	let totalDeletions = 0;

	for (const item of items) {
		files.add(item.path);
		totalAdditions += Math.max(0, item.additions);
		totalDeletions += Math.max(0, item.deletions);
	}

	return {
		count: items.length,
		fileCount: files.size,
		totalAdditions,
		totalDeletions,
		countLabel: formatPendingCountLabel(items.length),
		statsLabel: formatPendingStats(totalAdditions, totalDeletions),
	};
}
