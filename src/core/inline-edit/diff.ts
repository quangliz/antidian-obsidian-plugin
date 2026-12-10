import { computeLineDiff } from '../transactions/diff';

export type InlineDiffOpType = 'equal' | 'insert' | 'delete';

export interface InlineDiffOp {
	type: InlineDiffOpType;
	text: string;
}

export interface InlineWordToken {
	type: InlineDiffOpType;
	text: string;
}

export interface InlineLinePair {
	kind: 'equal' | 'delete' | 'insert' | 'replace';
	oldLine?: string;
	newLine?: string;
	oldTokens?: InlineWordToken[];
	newTokens?: InlineWordToken[];
}

export function computeInlineDiffOps(oldText: string, newText: string): InlineDiffOp[] {
	const lines = computeLineDiff(oldText, newText);
	return lines.map((line) => ({
		type:
			line.type === 'added'
				? 'insert'
				: line.type === 'removed'
					? 'delete'
					: 'equal',
		text: line.content,
	}));
}

function tokenizeWords(line: string): string[] {
	if (!line) return [];
	return line.match(/\s+|[\p{L}\p{N}_-]+|[^\s\p{L}\p{N}_-]+/gu) ?? [line];
}

export function computeWordDiffTokens(
	oldLine: string,
	newLine: string,
): { oldTokens: InlineWordToken[]; newTokens: InlineWordToken[] } {
	const a = tokenizeWords(oldLine);
	const b = tokenizeWords(newLine);
	const m = a.length;
	const n = b.length;

	if (m * n > 4096) {
		return {
			oldTokens: [{ type: 'delete', text: oldLine }],
			newTokens: [{ type: 'insert', text: newLine }],
		};
	}

	const dp: number[][] = Array.from({ length: m + 1 }, () =>
		new Array<number>(n + 1).fill(0),
	);
	for (let i = 1; i <= m; i++) {
		for (let j = 1; j <= n; j++) {
			if (a[i - 1] === b[j - 1]) {
				dp[i]![j] = dp[i - 1]![j - 1]! + 1;
			} else {
				dp[i]![j] = Math.max(dp[i - 1]![j]!, dp[i]![j - 1]!);
			}
		}
	}

	const oldRev: InlineWordToken[] = [];
	const newRev: InlineWordToken[] = [];
	let i = m;
	let j = n;
	while (i > 0 || j > 0) {
		if (i > 0 && j > 0 && a[i - 1] === b[j - 1]) {
			oldRev.push({ type: 'equal', text: a[i - 1]! });
			newRev.push({ type: 'equal', text: b[j - 1]! });
			i--;
			j--;
		} else if (j > 0 && (i === 0 || dp[i]![j - 1]! >= dp[i - 1]![j]!)) {
			newRev.push({ type: 'insert', text: b[j - 1]! });
			j--;
		} else {
			oldRev.push({ type: 'delete', text: a[i - 1]! });
			i--;
		}
	}

	return {
		oldTokens: mergeAdjacentTokens(oldRev.reverse()),
		newTokens: mergeAdjacentTokens(newRev.reverse()),
	};
}

function mergeAdjacentTokens(tokens: InlineWordToken[]): InlineWordToken[] {
	const out: InlineWordToken[] = [];
	for (const tok of tokens) {
		const prev = out[out.length - 1];
		if (prev && prev.type === tok.type) {
			prev.text += tok.text;
		} else {
			out.push({ ...tok });
		}
	}
	return out;
}

/**
 * Groups consecutive delete/insert ops into paired word-diffed lines so the UI
 * can highlight intra-line changes cleanly.
 */
export function buildInlineDiffPairs(ops: InlineDiffOp[]): InlineLinePair[] {
	const pairs: InlineLinePair[] = [];
	let i = 0;
	while (i < ops.length) {
		const op = ops[i]!;
		if (op.type === 'equal') {
			pairs.push({ kind: 'equal', oldLine: op.text, newLine: op.text });
			i++;
			continue;
		}

		const deletes: string[] = [];
		while (i < ops.length && ops[i]!.type === 'delete') {
			deletes.push(ops[i]!.text);
			i++;
		}
		const inserts: string[] = [];
		while (i < ops.length && ops[i]!.type === 'insert') {
			inserts.push(ops[i]!.text);
			i++;
		}

		const paired = Math.min(deletes.length, inserts.length);
		for (let k = 0; k < paired; k++) {
			const oldLine = deletes[k]!;
			const newLine = inserts[k]!;
			const { oldTokens, newTokens } = computeWordDiffTokens(oldLine, newLine);
			pairs.push({
				kind: 'replace',
				oldLine,
				newLine,
				oldTokens,
				newTokens,
			});
		}
		for (let k = paired; k < deletes.length; k++) {
			pairs.push({ kind: 'delete', oldLine: deletes[k]! });
		}
		for (let k = paired; k < inserts.length; k++) {
			pairs.push({ kind: 'insert', newLine: inserts[k]! });
		}
	}
	return pairs;
}
