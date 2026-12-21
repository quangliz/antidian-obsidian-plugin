/**
 * Which applied changes a rewind would undo, for turns Antidian only knows
 * from a reopened conversation (their tool rows no longer hold the change
 * IDs). Pure.
 */

import type { ChangeHistoryEntry } from './history';

/** A reopened turn: when it started and the notes its write calls named. */
export interface ReplayedTurnWrites {
	/** When the user sent it (ms; agy logs it to the second). */
	startedAt: number;
	/** When the next turn started, if there is one (ms). */
	endsBefore?: number;
	/** Paths the turn's write tool calls named (including a move's new path). */
	paths: string[];
}

/** agy logs a turn's start to the second; a change can come in the same second. */
const START_SLACK_MS = 1000;

/**
 * History entries still applied (and undoable) that the given turns made: in
 * a turn's time span and on a note it wrote to. Oldest first.
 */
export function historyEntriesForTurns(
	entries: readonly ChangeHistoryEntry[],
	turns: readonly ReplayedTurnWrites[],
): ChangeHistoryEntry[] {
	return entries
		.filter(
			(entry) =>
				entry.status === 'applied' &&
				entry.snapshot !== undefined &&
				turns.some(
					(turn) =>
						turn.paths.length > 0 &&
						entry.appliedAt >= turn.startedAt - START_SLACK_MS &&
						(turn.endsBefore === undefined || entry.appliedAt < turn.endsBefore) &&
						entry.operations.some(
							(op) => turn.paths.includes(op.path) || (op.newPath !== undefined && turn.paths.includes(op.newPath)),
						),
				),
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
