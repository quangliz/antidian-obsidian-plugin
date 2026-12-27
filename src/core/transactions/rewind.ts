/**
 * Which applied changes a rewind would undo, for turns Antidian only knows
 * from a reopened conversation (their tool rows no longer hold the change
 * IDs). Pure.
 */

import type { ChangeHistoryEntry } from './history';

/** A turn of a reopened conversation. */
export interface ReplayedTurnWrites {
	/** When the user sent it, as Antidian saved it (ms); unset when it saved nothing for the turn. */
	sentAt?: number;
	/** When agy logged the message (ms, but to the second, and up to some seconds after it was sent). */
	loggedAt: number;
	/** When the turn's answer ended (ms). */
	endedAt?: number;
	/** Paths the turn's write tool calls named (including a move's new path), as the model spelled them. */
	paths: string[];
}

/** agy logs times to the second. */
const CLOCK_SLACK_MS = 1000;
/** Longest wait between sending a message and agy logging it, as when it has to start first. */
const MAX_LOG_DELAY_MS = 15_000;

/** Whether a path the model wrote ("Foo", "foo.md") can mean the file at `path`. */
function canName(written: string, path: string): boolean {
	const plain = (p: string): string => p.trim().replace(/^\/+/, '').replace(/\.md$/i, '').toLowerCase();
	const name = plain(written);
	return name !== '' && (plain(path) === name || plain(path).endsWith(`/${name}`));
}

/**
 * Whether the turn made this change. Undoing another turn's change would throw
 * away work the user kept, so a change that cannot be told apart is left out
 * (the user can still undo it from the change history).
 */
function isChangeOfTurn(entry: ChangeHistoryEntry, turn: ReplayedTurnWrites): boolean {
	if (entry.turnStartedAt !== undefined && turn.sentAt !== undefined) {
		return entry.turnStartedAt === turn.sentAt;
	}
	const namesNote = entry.operations.some((op) =>
		turn.paths.some((p) => canName(p, op.path) || (op.newPath !== undefined && canName(p, op.newPath))),
	);
	if (!namesNote) return false;
	if (entry.turnStartedAt !== undefined) {
		const delay = turn.loggedAt - entry.turnStartedAt;
		return delay >= -CLOCK_SLACK_MS && delay <= MAX_LOG_DELAY_MS;
	}
	// Recorded by a version that did not keep the turn: only while the turn ran,
	// since any conversation can have changed the note after that.
	return (
		turn.endedAt !== undefined &&
		entry.appliedAt >= turn.loggedAt - CLOCK_SLACK_MS &&
		entry.appliedAt <= turn.endedAt + CLOCK_SLACK_MS
	);
}

/** History entries still applied (and undoable) that the given turns made. Oldest first. */
export function historyEntriesForTurns(
	entries: readonly ChangeHistoryEntry[],
	turns: readonly ReplayedTurnWrites[],
): ChangeHistoryEntry[] {
	return entries
		.filter(
			(entry) =>
				entry.status === 'applied' &&
				entry.snapshot !== undefined &&
				turns.some((turn) => isChangeOfTurn(entry, turn)),
		)
		.sort((a, b) => a.appliedAt - b.appliedAt);
}

/**
 * The note paths a write tool call names, from its arguments (`path`, and
 * `newPath` for a move). agy wraps vault tools in `call_mcp_tool`, whose
 * `Arguments` hold the tool's own.
 */
export function writePathsOfCall(args: Record<string, unknown>): string[] {
	const inner = args.Arguments ?? args.arguments;
	const own = inner && typeof inner === 'object' && !Array.isArray(inner) ? (inner as Record<string, unknown>) : args;
	return [own.path, own.newPath].filter((p): p is string => typeof p === 'string' && p.trim() !== '');
}

/** The tool a call ran: `ToolName` inside agy's `call_mcp_tool`, else the call's own name. */
export function toolNameOfCall(toolName: string, args: Record<string, unknown>): string {
	if (toolName !== 'call_mcp_tool') return toolName;
	const inner = args.ToolName ?? args.toolName;
	return typeof inner === 'string' ? inner : toolName;
}
