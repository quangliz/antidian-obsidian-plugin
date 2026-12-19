import type { ChangeOperation, FileDiff } from '../types/changes';

/**
 * Risk tiers for Auto mode. Most writes are applied at once in Auto mode; the
 * kinds below still wait for the user's approval, as in Ask mode, because they
 * are hard to spot afterwards or reach beyond the note being edited. Pure: it
 * looks only at the operation and its diff.
 */

/** Lines removed (or replaced) by one change at which Auto mode asks first. */
export const LARGE_REMOVAL_LINES = 20;

export type ChangeRiskReason =
	/** `delete_note`: the note goes to the trash. */
	| 'delete'
	/** `move_note` on a file other notes link to: Obsidian rewrites those links. */
	| 'move-with-links'
	/** `update_frontmatter` removing properties. */
	| 'remove-properties'
	/** Any edit that removes or replaces at least `LARGE_REMOVAL_LINES` lines. */
	| 'large-removal';

export interface ChangeRisk {
	reasons: ChangeRiskReason[];
	/** One line for the user and the model, e.g. "deletes the note". */
	summary: string;
}

/** Why Auto mode should ask before applying this change, or `undefined` to apply it. */
export function assessChangeRisk(operation: ChangeOperation, diff: FileDiff): ChangeRisk | undefined {
	const reasons: ChangeRiskReason[] = [];
	const parts: string[] = [];

	if (operation.type === 'delete') {
		reasons.push('delete');
		parts.push('deletes the note');
	} else {
		if (operation.type === 'move' && (diff.linkingNotes ?? 0) > 0) {
			const n = diff.linkingNotes!;
			reasons.push('move-with-links');
			parts.push(`moves a file ${n === 1 ? '1 note links' : `${n} notes link`} to`);
		}
		if (operation.type === 'update-frontmatter') {
			const removed = (operation.remove ?? []).filter((key) => key.trim().length > 0);
			if (removed.length > 0) {
				reasons.push('remove-properties');
				parts.push(`removes ${removed.length === 1 ? 'property' : 'properties'} ${removed.join(', ')}`);
			}
		}
		if (diff.deletions >= LARGE_REMOVAL_LINES) {
			reasons.push('large-removal');
			parts.push(`removes or replaces ${diff.deletions} lines`);
		}
	}

	if (reasons.length === 0) return undefined;
	return { reasons, summary: parts.join('; ') };
}
