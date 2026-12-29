import type { MediaInput } from '../types/model';
import type { VisibleSelectionContext } from './selection';

export interface QueuedSelectionSnippet {
	text: string;
	filePath?: string;
	startLine?: number;
	endLine?: number;
}

export interface QueuedPromptChip {
	start: number;
	end: number;
	kind: 'file' | 'source' | 'command' | 'quote' | 'conversation';
	/** What the chip names: a note's path or a conversation's ID. */
	ref?: string;
}

export interface QueuedTurnPayload {
	text: string;
	rawDraft: string;
	media: MediaInput[];
	chips: QueuedPromptChip[];
	selections: QueuedSelectionSnippet[];
	/** Selected context shown at the most recent click to add to the queue. */
	visibleSelections?: VisibleSelectionContext;
}

export function mergeQueuedTurns(
	existing: QueuedTurnPayload | null,
	incoming: QueuedTurnPayload,
): QueuedTurnPayload {
	if (!existing) {
		return {
			text: incoming.text,
			rawDraft: incoming.rawDraft,
			media: [...incoming.media],
			chips: [...incoming.chips],
			selections: [...incoming.selections],
			...(incoming.visibleSelections ? { visibleSelections: incoming.visibleSelections } : {}),
		};
	}

	const mergedText = [existing.text, incoming.text].filter(Boolean).join('\n\n');
	const mergedDraft = [existing.rawDraft, incoming.rawDraft].filter(Boolean).join('\n\n');
	const shift = existing.text && incoming.text ? existing.text.length + 2 : 0;
	const shiftedChips = incoming.chips.map((c) => ({
		...c,
		start: c.start + shift,
		end: c.end + shift,
	}));

	return {
		text: mergedText,
		rawDraft: mergedDraft,
		media: [...existing.media, ...incoming.media],
		chips: [...existing.chips, ...shiftedChips],
		selections: [...existing.selections, ...incoming.selections],
		...(incoming.visibleSelections ? { visibleSelections: incoming.visibleSelections } : {}),
	};
}

/**
 * Single-slot follow-up queue for prompts submitted while a turn is running.
 * Consecutive queued prompts are merged in arrival order so none are lost.
 */
export class TurnQueueManager {
	private current: QueuedTurnPayload | null = null;

	peek(): QueuedTurnPayload | null {
		return this.current;
	}

	hasPending(): boolean {
		return this.current !== null;
	}

	enqueue(item: QueuedTurnPayload): QueuedTurnPayload {
		this.current = mergeQueuedTurns(this.current, item);
		return this.current;
	}

	take(): QueuedTurnPayload | null {
		const item = this.current;
		this.current = null;
		return item;
	}

	clear(): void {
		this.current = null;
	}
}
