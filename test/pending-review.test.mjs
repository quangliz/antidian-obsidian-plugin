import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { ChangeSetDiffGenerator } from '../src/core/transactions/diff.ts';
import {
	canRevealInlineInEditor,
	formatPendingCountLabel,
	formatPendingOperationTag,
	formatPendingStats,
	formatWaitingApprovalBadge,
	getFirstPendingDiffLine,
	orderPendingReviews,
	pendingNoteName,
	pickNextPendingReview,
	summarizePendingReviews,
} from '../src/core/transactions/pending-review.ts';

function vaultWith(files) {
	return {
		normalizePath: (p) => p,
		async readNote({ path }) {
			return Object.prototype.hasOwnProperty.call(files, path)
				? { path, content: files[path] }
				: null;
		},
	};
}

async function diffFor(files, path, op) {
	const generator = new ChangeSetDiffGenerator(vaultWith(files));
	const diff = await generator.generate({
		id: 'cs',
		createdAt: 0,
		status: 'staged',
		operations: [{ path, ...op }],
	});
	return diff.files[0];
}

function makeItem(overrides) {
	return {
		callId: 'c1',
		path: 'Notes/Roadmap.md',
		toolName: 'replace_block',
		operationType: 'replace-block',
		additions: 2,
		deletions: 1,
		...overrides,
	};
}

test('orderPendingReviews sorts across turns, preserves step order, and deduplicates callIds', () => {
	const items = [
		makeItem({ callId: 't2-s1', path: 'B.md', turnIndex: 2, stepIndex: 1 }),
		makeItem({ callId: 't0-s2', path: 'A2.md', turnIndex: 0, stepIndex: 2 }),
		makeItem({ callId: 't0-s0', path: 'A1.md', turnIndex: 0, stepIndex: 0 }),
		makeItem({ callId: 't0-s2', path: 'Duplicate.md', turnIndex: 0, stepIndex: 9 }),
		makeItem({ callId: '', path: 'Invalid.md', turnIndex: 0, stepIndex: 0 }),
		makeItem({ callId: 't1-s0', path: 'C.md', turnIndex: 1, stepIndex: 0 }),
	];

	const ordered = orderPendingReviews(items);
	assert.deepEqual(
		ordered.map((item) => item.callId),
		['t0-s0', 't0-s2', 't1-s0', 't2-s1'],
	);
	assert.equal(ordered[1]?.path, 'A2.md');
});

test('orderPendingReviews keeps insertion order when turn and step indices are omitted', () => {
	const items = [
		makeItem({ callId: 'first', path: 'First.md' }),
		makeItem({ callId: 'second', path: 'Second.md' }),
		makeItem({ callId: 'third', path: 'Third.md' }),
	];

	assert.deepEqual(
		orderPendingReviews(items).map((item) => item.callId),
		['first', 'second', 'third'],
	);
});

test('pickNextPendingReview cycles forward, backward, wraps around, and recovers from removed items', () => {
	const items = [
		makeItem({ callId: 'c1', path: 'One.md' }),
		makeItem({ callId: 'c2', path: 'Two.md' }),
		makeItem({ callId: 'c3', path: 'Three.md' }),
	];

	assert.equal(pickNextPendingReview([], null, 'next'), null);
	assert.equal(pickNextPendingReview(items, null, 'next')?.callId, 'c1');
	assert.equal(pickNextPendingReview(items, undefined, 'prev')?.callId, 'c3');

	// Forward cycle with wrap-around
	assert.equal(pickNextPendingReview(items, 'c1', 'next')?.callId, 'c2');
	assert.equal(pickNextPendingReview(items, 'c2', 'next')?.callId, 'c3');
	assert.equal(pickNextPendingReview(items, 'c3', 'next')?.callId, 'c1');

	// Backward cycle with wrap-around
	assert.equal(pickNextPendingReview(items, 'c1', 'prev')?.callId, 'c3');
	assert.equal(pickNextPendingReview(items, 'c3', 'prev')?.callId, 'c2');

	// Previous active item was approved/removed from the queue
	assert.equal(pickNextPendingReview(items, 'decided-call', 'next')?.callId, 'c1');
	assert.equal(pickNextPendingReview(items, 'decided-call', 'prev')?.callId, 'c3');

	// Single-item queue stays on that item
	const single = [items[0]];
	assert.equal(pickNextPendingReview(single, 'c1', 'next')?.callId, 'c1');
	assert.equal(pickNextPendingReview(single, 'c1', 'prev')?.callId, 'c1');
});

test('getFirstPendingDiffLine locates the first hunk for replace-block, patch-section, edit, and append', async () => {
	const note = [
		'# Weekly Plan',
		'',
		'## Thursday',
		'- [ ] Return library books',
		'- [ ] Call the landlord',
		'- [ ] Water the plants',
		'',
		'## Friday',
		'- [ ] Pick up groceries',
	].join('\n');
	const lineCount = note.split('\n').length;

	const replaceDiff = await diffFor({ 'Week.md': note }, 'Week.md', {
		type: 'replace-block',
		oldText: '- [ ] Call the landlord',
		newText: '- [x] Call the landlord',
	});
	assert.equal(getFirstPendingDiffLine(replaceDiff, lineCount), 5);

	const patchDiff = await diffFor({ 'Week.md': note }, 'Week.md', {
		type: 'patch-section',
		heading: 'Friday',
		content: '- [ ] Pick up groceries\n- [ ] Book dentist',
	});
	assert.equal(getFirstPendingDiffLine(patchDiff, lineCount), 8);

	const fullEditDiff = await diffFor({ 'Week.md': note }, 'Week.md', {
		type: 'edit',
		content: note.replace('Water the plants', 'Water the garden'),
	});
	assert.equal(getFirstPendingDiffLine(fullEditDiff, lineCount), 6);

	const appendDiff = await diffFor({ 'Week.md': note }, 'Week.md', {
		type: 'append',
		content: '- [ ] Review weekend plans',
	});
	assert.equal(getFirstPendingDiffLine(appendDiff, lineCount), lineCount);
});

test('multi-hunk replace-block diffs work with getFirstPendingDiffLine and canRevealInlineInEditor', async () => {
	const lines = Array.from({ length: 30 }, (_, i) => `Line ${i + 1}`);
	const note = lines.join('\n');

	const multiDiff = await diffFor({ 'Long.md': note }, 'Long.md', {
		type: 'replace-block',
		edits: [
			{ oldText: 'Line 25', newText: 'Line 25 updated' },
			{ oldText: 'Line 6', newText: 'Line 6 updated\nLine 6b added' },
		],
	});

	assert.equal(multiDiff.oldStartLine, undefined);
	assert.equal(multiDiff.hunks.length, 2);
	assert.equal(getFirstPendingDiffLine(multiDiff, lines.length), 6);
	assert.equal(
		canRevealInlineInEditor({ operationType: 'replace-block', diff: multiDiff }),
		true,
	);
	assert.deepEqual(
		summarizePendingReviews([
			makeItem({
				callId: 'multi-1',
				path: 'Long.md',
				additions: multiDiff.additions,
				deletions: multiDiff.deletions,
				diff: multiDiff,
			}),
		]),
		{
			count: 1,
			fileCount: 1,
			totalAdditions: 3,
			totalDeletions: 2,
			countLabel: '1 pending change',
			statsLabel: '+3 / -2',
		},
	);
});

test('getFirstPendingDiffLine clamps top-of-file insertions, empty hunks, and short documents safely', async () => {
	const topInsertDiff = {
		path: 'Empty.md',
		operationType: 'edit',
		oldContent: '',
		newContent: 'First line',
		hunks: [
			{
				lines: [{ type: 'added', content: 'First line', newLineNumber: 1 }],
			},
		],
		additions: 1,
		deletions: 0,
	};
	assert.equal(getFirstPendingDiffLine(topInsertDiff, 1), 1);
	assert.equal(getFirstPendingDiffLine(topInsertDiff, 0), 1);

	const moveDiff = await diffFor({ 'Old.md': 'Hello' }, 'Old.md', {
		type: 'move',
		newPath: 'Archive/Old.md',
	});
	assert.equal(getFirstPendingDiffLine(moveDiff, 10), 1);

	const fallbackOffsetDiff = {
		path: 'Note.md',
		operationType: 'replace-block',
		oldContent: '',
		newContent: '',
		hunks: [],
		additions: 0,
		deletions: 0,
		oldStartLine: 42,
	};
	assert.equal(getFirstPendingDiffLine(fallbackOffsetDiff, 10), 10);
	assert.equal(getFirstPendingDiffLine(fallbackOffsetDiff, 100), 42);
});

test('canRevealInlineInEditor excludes create, move, and empty-hunk diffs', async () => {
	assert.equal(canRevealInlineInEditor({ operationType: 'create' }), false);
	assert.equal(canRevealInlineInEditor({ operationType: 'move' }), false);
	assert.equal(canRevealInlineInEditor({ operationType: 'edit' }), true);
	assert.equal(canRevealInlineInEditor({ operationType: 'replace-block' }), true);
	assert.equal(canRevealInlineInEditor({ operationType: 'delete' }), true);

	const emptyDiff = {
		path: 'Noop.md',
		operationType: 'edit',
		oldContent: 'same',
		newContent: 'same',
		hunks: [],
		additions: 0,
		deletions: 0,
	};
	assert.equal(
		canRevealInlineInEditor({ operationType: 'edit', diff: emptyDiff }),
		false,
	);

	const deleteDiff = await diffFor({ 'Old.md': 'line 1\nline 2' }, 'Old.md', {
		type: 'delete',
	});
	assert.equal(
		canRevealInlineInEditor({ operationType: 'delete', diff: deleteDiff }),
		true,
	);
});

test('summary and label formatters produce concise sentence-case strings', () => {
	assert.equal(pendingNoteName('Projects/Q4/Roadmap.md'), 'Roadmap');
	assert.equal(pendingNoteName('Daily.md'), 'Daily');
	assert.equal(pendingNoteName('Assets/diagram.png'), 'diagram.png');

	assert.equal(formatPendingStats(4, 2), '+4 / -2');
	assert.equal(formatPendingStats(3, 0), '+3');
	assert.equal(formatPendingStats(0, 5), '-5');
	assert.equal(formatPendingStats(0, 0), '');
	assert.equal(formatPendingStats(-2, -1), '');

	assert.equal(formatPendingCountLabel(1), '1 pending change');
	assert.equal(formatPendingCountLabel(3), '3 pending changes');
	assert.equal(formatWaitingApprovalBadge(2), '2 waiting approval');

	assert.equal(formatPendingOperationTag('create'), 'New');
	assert.equal(formatPendingOperationTag('move'), 'Move');
	assert.equal(formatPendingOperationTag('delete'), 'Delete');
	assert.equal(formatPendingOperationTag('replace-block'), null);

	const summary = summarizePendingReviews([
		makeItem({ callId: 'c1', path: 'A.md', additions: 5, deletions: 2 }),
		makeItem({ callId: 'c2', path: 'B.md', additions: 3, deletions: 0 }),
		makeItem({ callId: 'c3', path: 'A.md', additions: 0, deletions: 1 }),
	]);
	assert.deepEqual(summary, {
		count: 3,
		fileCount: 2,
		totalAdditions: 8,
		totalDeletions: 3,
		countLabel: '3 pending changes',
		statsLabel: '+8 / -3',
	});
});
