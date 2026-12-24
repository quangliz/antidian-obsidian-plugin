/**
 * What an open conversation needs from the user, which one a saved tab had, and
 * how wide its list of conversations may be (no Obsidian imports, so all are
 * unit-testable).
 */
import type { AcpSessionSummary } from '../../core/models/antigravity-acp';
import { SESSION_ID_PATTERN } from '../../core/sessions/transcript';

/** What is going on in one conversation tab. */
export interface TabActivity {
	/** A question or permission request is open. */
	asking: boolean;
	/** Edits waiting for Approve / Reject. */
	pendingEdits: number;
	/** An answer is coming. */
	answering: boolean;
	/** An answer ended while the tab was out of sight. */
	unseen: boolean;
}

/** The mark a tab shows: `asking` and `review` wait for the user. */
export type TabState = 'asking' | 'review' | 'answering' | 'unseen';

/** The most urgent thing about a tab, and its tooltip; null when there is nothing to show. */
export function describeTab(activity: TabActivity): { state: TabState; label: string } | null {
	const { asking, pendingEdits, answering, unseen } = activity;
	if (asking) return { state: 'asking', label: 'Waiting for your answer' };
	if (pendingEdits > 0) {
		const label = `${pendingEdits} ${pendingEdits === 1 ? 'edit' : 'edits'} to review`;
		return { state: 'review', label: answering ? `${label}, still answering` : label };
	}
	if (answering) return { state: 'answering', label: 'Answering' };
	return unseen ? { state: 'unseen', label: 'New answer' } : null;
}

/** The conversation in a tab's saved state, which comes from a file anything may have changed. */
export function savedConversation(state: unknown): AcpSessionSummary | null {
	const { sessionId, title } = (state ?? {}) as { sessionId?: unknown; title?: unknown };
	if (typeof sessionId !== 'string' || !SESSION_ID_PATTERN.test(sessionId)) return null;
	return typeof title === 'string' ? { sessionId, title } : { sessionId };
}

export const DEFAULT_LIST_WIDTH = 260;
export const MIN_LIST_WIDTH = 200;
/** Narrower views show the list over the chat instead of beside it. */
const MIN_COLUMN_VIEW_WIDTH = 600;
/** What the column always leaves to the chat. */
const MIN_CHAT_WIDTH = 340;

/** Width of the conversation column in a view this wide, or null when it has no room for one. */
export function columnWidth(viewWidth: number, preferred: number | null): number | null {
	if (viewWidth < MIN_COLUMN_VIEW_WIDTH) return null;
	const width = Math.max(preferred ?? DEFAULT_LIST_WIDTH, MIN_LIST_WIDTH);
	return Math.round(Math.min(width, viewWidth - MIN_CHAT_WIDTH));
}
