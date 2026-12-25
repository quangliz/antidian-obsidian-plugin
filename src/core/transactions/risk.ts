import type { ChangeOperation, FileDiff } from '../types/changes';
import { isAgentInstructionPath } from '../vault-instructions';

/**
 * Risk tiers for Auto mode. Most writes are applied at once in Auto mode; the
 * kinds below still wait for the user's approval, as in Ask mode, because they
 * are hard to spot afterwards or reach beyond the note being edited. Pure: it
 * looks only at the operation and its diff.
 */

/** Lines removed (or replaced) by one change at which Auto mode asks first. */
export const LARGE_REMOVAL_LINES = 20;

/** Words gone after one change at which it asks, since a paragraph is one line however long it is. */
export const LARGE_REMOVAL_WORDS = 200;

/** Share of a note's words gone at which it asks, from `MIN_SHARE_WORDS` words on. */
export const LARGE_REMOVAL_SHARE = 0.5;
export const MIN_SHARE_WORDS = 20;

export type ChangeRiskReason =
	/** `delete_note`: the note goes to the trash. */
	| 'delete'
	/** `move_note` on a file other notes link to: Obsidian rewrites those links. */
	| 'move-with-links'
	/** Any write to `AGENTS.md`, `GEMINI.md`, or `.agents/`: it changes what the agent does from then on. */
	| 'instructions'
	/** `update_frontmatter` removing properties. */
	| 'remove-properties'
	/** Any edit that removes much: `LARGE_REMOVAL_LINES` lines, `LARGE_REMOVAL_WORDS` words, or `LARGE_REMOVAL_SHARE` of the note. */
	| 'large-removal';

export interface ChangeRisk {
	reasons: ChangeRiskReason[];
	/** One line for the user and the model, e.g. "deletes the note". */
	summary: string;
}

/**
 * Why Auto mode should ask before applying this change, or `undefined` to apply
 * it. `path` is the file it changes, when the model spelled it differently.
 */
export function assessChangeRisk(
	operation: ChangeOperation,
	diff: FileDiff,
	path: string = operation.path,
): ChangeRisk | undefined {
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
		if (
			isAgentInstructionPath(path) ||
			(operation.type === 'move' && isAgentInstructionPath(diff.newPath ?? operation.newPath))
		) {
			reasons.push('instructions');
			parts.push('changes instructions the agent follows');
		}
		if (operation.type === 'update-frontmatter') {
			const removed = (operation.remove ?? []).filter((key) => key.trim().length > 0);
			if (removed.length > 0) {
				reasons.push('remove-properties');
				parts.push(`removes ${removed.length === 1 ? 'property' : 'properties'} ${removed.join(', ')}`);
			}
		}
		const removal = describeLargeRemoval(diff);
		if (removal) {
			reasons.push('large-removal');
			parts.push(removal);
		}
	}

	if (reasons.length === 0) return undefined;
	return { reasons, summary: parts.join('; ') };
}

function describeLargeRemoval(diff: FileDiff): string | undefined {
	if (diff.deletions >= LARGE_REMOVAL_LINES) return `removes or replaces ${diff.deletions} lines`;
	if (diff.deletions === 0) return undefined;
	const { total, gone } = countWordsGone(
		diff.fullOldContent ?? diff.oldContent,
		diff.fullNewContent ?? diff.newContent,
	);
	if (gone >= MIN_SHARE_WORDS && gone >= total * LARGE_REMOVAL_SHARE) {
		return gone === total
			? 'removes or replaces all of the text'
			: `removes or replaces ${Math.round((gone / total) * 100)}% of the text`;
	}
	return gone >= LARGE_REMOVAL_WORDS ? `removes or replaces ${gone} words` : undefined;
}

/** Scripts written without spaces between words count by character. */
const WORD =
	/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]|[\p{L}\p{N}\p{M}]+/gu;

/** Words of `before` that `after` no longer has, wherever they stood: moving text removes nothing. */
function countWordsGone(before: string, after: string): { total: number; gone: number } {
	const left = new Map<string, number>();
	for (const [word] of after.matchAll(WORD)) left.set(word, (left.get(word) ?? 0) + 1);
	let total = 0;
	let gone = 0;
	for (const [word] of before.matchAll(WORD)) {
		total++;
		const count = left.get(word) ?? 0;
		if (count > 0) left.set(word, count - 1);
		else gone++;
	}
	return { total, gone };
}
