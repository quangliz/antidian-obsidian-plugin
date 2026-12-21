import type { ChangeHistoryEntry } from '../../core/transactions/history';

/** An applied change, as the rewind dialog lists it. */
export interface AppliedChangeSummary {
	/** What was done, for example "Edit" or "Create". */
	action: string;
	/** The note's path (`old → new` for a move). */
	target: string;
	add?: number;
	del?: number;
}

const ACTIONS: Record<string, string> = {
	create: 'Create',
	edit: 'Edit',
	'patch-section': 'Edit',
	'replace-block': 'Edit',
	append: 'Append to',
	'update-frontmatter': 'Update properties of',
	move: 'Move',
	delete: 'Delete',
};

/** A history entry as the rewind dialog lists it. */
export function summarizeHistoryEntry(entry: ChangeHistoryEntry): AppliedChangeSummary {
	const ops = entry.operations;
	const first = ops[0];
	const action = first ? (ACTIONS[first.type] ?? first.type.charAt(0).toUpperCase() + first.type.slice(1)) : 'Change';
	const targets = [...new Set(ops.map((op) => (op.newPath ? `${op.path} → ${op.newPath}` : op.path)))];
	return {
		action,
		target: targets.join(', '),
		...(entry.diffSummary?.added ? { add: entry.diffSummary.added } : {}),
		...(entry.diffSummary?.removed ? { del: entry.diffSummary.removed } : {}),
	};
}

/** One line per change in the rewind dialog: what, where, and how many lines. */
export function describeAppliedChange(change: AppliedChangeSummary): string {
	const lines = [change.add ? `+${change.add}` : '', change.del ? `−${change.del}` : ''].filter(Boolean);
	return [change.action, change.target].filter(Boolean).join(' ') + (lines.length > 0 ? ` (${lines.join(' ')})` : '');
}
