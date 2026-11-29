import type { DiffHunk, FileDiff } from '../types/changes';

export interface InlineDiffBlock {
	/** 1-based line number in the current document where removed lines start/end. */
	removedLines: number[];
	/** 1-based line number after which added lines are rendered (0 = top of doc). */
	anchorLine: number;
	addedLines: string[];
	showActions: boolean;
}

/**
 * Maps a `FileDiff` onto 1-based line numbers in the currently open document.
 */
export function computeInlineDiffBlocks(
	diff: FileDiff,
	docLineCount: number,
): InlineDiffBlock[] {
	const clamp = (line: number): number =>
		Math.max(1, Math.min(Math.max(1, docLineCount), line));
	const blocks: InlineDiffBlock[] = [];
	// Snippet diffs (replace-block, patch-section) number lines from the snippet; shift them to file lines.
	const lineOffset = Math.max(0, (diff.oldStartLine ?? 1) - 1);

	const processHunk = (hunk: DiffHunk, isFirstHunk: boolean): void => {
		const removed: number[] = [];
		let currentAdded: string[] = [];
		let lastOldLine = 0;
		let emittedActionBar = false;

		const flushAdded = () => {
			if (currentAdded.length === 0 && removed.length === 0) return;
			const anchor =
				lastOldLine > 0
					? clamp(lastOldLine)
					: removed.length > 0
						? clamp(removed[removed.length - 1] ?? 1)
						: lineOffset > 0
							? clamp(lineOffset)
							: 0;
			blocks.push({
				removedLines: [...removed],
				anchorLine: anchor,
				addedLines: [...currentAdded],
				showActions: isFirstHunk && !emittedActionBar,
			});
			emittedActionBar = true;
			removed.length = 0;
			currentAdded = [];
		};

		for (const line of hunk.lines) {
			if (line.type === 'context') {
				if (currentAdded.length > 0 || removed.length > 0) {
					flushAdded();
				}
				if (line.oldLineNumber !== undefined) {
					lastOldLine = line.oldLineNumber + lineOffset;
				}
			} else if (line.type === 'removed') {
				if (currentAdded.length > 0) {
					flushAdded();
				}
				if (line.oldLineNumber !== undefined) {
					removed.push(clamp(line.oldLineNumber + lineOffset));
					lastOldLine = line.oldLineNumber + lineOffset;
				}
			} else if (line.type === 'added') {
				currentAdded.push(line.content);
			}
		}

		flushAdded();
	};

	diff.hunks.forEach((hunk, idx) => processHunk(hunk, idx === 0));

	if (blocks.length > 0 && !blocks.some((b) => b.showActions)) {
		const first = blocks[0];
		if (first) first.showActions = true;
	}
	return blocks;
}
