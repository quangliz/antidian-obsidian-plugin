import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
	ChangeHistory,
	hashContent,
	parseHistoryEntries,
} from '../src/core/transactions/history.ts';
import { ChangeSetApplicator } from '../src/core/transactions/applicator.ts';

const changeSet = (id, operations) => ({ id, operations, createdAt: 0, status: 'staged' });
const snapshot = (id, content = 'before') => ({
	changeSetId: id,
	createdAt: 0,
	files: [{ path: 'Note.md', content, existed: true }],
});

function memoryStorage(initial = null) {
	const saves = [];
	return {
		saves,
		data: initial,
		async load() {
			return this.data;
		},
		async save(entries) {
			saves.push(entries);
			this.data = JSON.parse(JSON.stringify({ version: 1, entries }));
		},
	};
}

/** A vault of one note, enough for the applicator to apply and roll back. */
function memoryMutations(files) {
	return {
		async captureSnapshot(cs) {
			return {
				changeSetId: cs.id,
				createdAt: 0,
				files: cs.operations.map((op) => ({ path: op.path, content: files.get(op.path), existed: files.has(op.path) })),
			};
		},
		async apply(cs) {
			for (const op of cs.operations) files.set(op.path, op.content);
			return { id: cs.id, appliedAt: 5000, operations: [] };
		},
		async rollback(snap) {
			for (const f of snap.files) files.set(f.path, f.content);
			return { success: true, restoredCount: snap.files.length, errors: [] };
		},
	};
}

test('records applied changes newest first and finds the last undoable one', () => {
	const history = new ChangeHistory();
	history.record(changeSet('a', [{ type: 'edit', path: 'A.md', content: 'x' }]), snapshot('a'), 1);
	history.record(
		changeSet('b', [{ type: 'move', path: 'B.md', newPath: 'Done/B.md' }]),
		snapshot('b'),
		2,
	);

	assert.deepEqual(history.list().map((e) => e.changeSetId), ['b', 'a']);
	assert.deepEqual(history.get('b').operations, [{ type: 'move', path: 'B.md', newPath: 'Done/B.md' }]);
	assert.equal(history.lastUndoable(), 'b');

	history.markUndone('b', 3);
	assert.equal(history.get('b').status, 'undone');
	assert.equal(history.get('b').undoneAt, 3);
	assert.equal(history.get('b').snapshot, undefined, 'an undone change keeps no copy');
	assert.equal(history.lastUndoable(), 'a');
});

test('keeps the newest entries and drops old copies past the size limit', () => {
	const history = new ChangeHistory(undefined, { maxEntries: 3, maxSnapshotChars: 10 });
	for (const [i, id] of ['a', 'b', 'c', 'd'].entries()) {
		history.record(changeSet(id, [{ type: 'edit', path: 'N.md', content: '' }]), snapshot(id, '1234'), i);
	}
	assert.deepEqual(history.list().map((e) => e.changeSetId), ['d', 'c', 'b']);
	// 3 × 4 chars > 10: the oldest kept entry loses its copy but stays listed.
	assert.equal(history.get('b').snapshot, undefined);
	assert.ok(history.get('c').snapshot);
	assert.ok(history.get('d').snapshot);
});

test('saves changes and loads entries back after a restart', async () => {
	const storage = memoryStorage();
	const first = new ChangeHistory(storage);
	await first.load();
	first.record(changeSet('a', [{ type: 'create', path: 'New.md', content: 'x' }]), snapshot('a'), 10);
	first.markUndone('a', 11);
	first.record(changeSet('b', [{ type: 'edit', path: 'Note.md', content: 'y' }]), snapshot('b'), 12);
	await first.flush();
	// Three changes in one burst share one write of the latest state.
	assert.equal(storage.saves.length, 1);
	assert.equal(storage.saves[0].length, 2);

	const second = new ChangeHistory(storage);
	await second.load();
	assert.deepEqual(second.list().map((e) => [e.changeSetId, e.status]), [
		['b', 'applied'],
		['a', 'undone'],
	]);
	assert.deepEqual(second.get('b').snapshot.files, snapshot('b').files);
	assert.equal(second.lastUndoable(), 'b');
});

test('entries recorded before loading finishes are kept', async () => {
	const storage = memoryStorage({
		version: 1,
		entries: [{ changeSetId: 'old', appliedAt: 1, operations: [], status: 'applied', snapshot: snapshot('old') }],
	});
	const history = new ChangeHistory(storage);
	history.record(changeSet('new', [{ type: 'edit', path: 'N.md', content: '' }]), snapshot('new'), 2);
	await history.load();
	assert.deepEqual(history.list().map((e) => e.changeSetId), ['new', 'old']);
});

test('a missing, corrupt, or failing store leaves an empty working history', async () => {
	for (const storage of [
		memoryStorage(null),
		memoryStorage('not json'),
		{ load: async () => { throw new Error('read failed'); }, save: async () => { throw new Error('write failed'); } },
	]) {
		const history = new ChangeHistory(storage);
		await history.load();
		assert.deepEqual(history.list(), []);
		history.record(changeSet('a', []), snapshot('a'));
		await history.flush();
		assert.equal(history.lastUndoable(), 'a');
	}
});

test('parseHistoryEntries skips malformed entries and copies', () => {
	const entries = parseHistoryEntries({
		entries: [
			{ changeSetId: 'ok', appliedAt: 2, status: 'applied', operations: [{ type: 'edit', path: 'A.md' }, { type: 'rm -rf', path: '/' }], snapshot: snapshot('ok') },
			{ changeSetId: 'badsnap', appliedAt: 1, status: 'applied', operations: [], snapshot: { changeSetId: 'x', files: [{ path: 1 }] } },
			{ changeSetId: 'move', appliedAt: 3, status: 'applied', operations: [], snapshot: { changeSetId: 'm', files: [], moves: [{ from: 'A.md', to: 'B.md' }] } },
			{ changeSetId: 'nostatus', appliedAt: 4, operations: [] },
			'junk',
		],
	});
	assert.deepEqual(entries.map((e) => e.changeSetId), ['badsnap', 'ok', 'move']);
	assert.deepEqual(entries[1].operations, [{ type: 'edit', path: 'A.md' }]);
	assert.equal(entries[0].snapshot, undefined, 'a malformed copy is not used for undo');
	assert.deepEqual(entries[2].snapshot.moves, [{ from: 'A.md', to: 'B.md' }]);
	assert.deepEqual(parseHistoryEntries(null), []);
});

test('applicator undoes a change from a history loaded after a restart', async () => {
	const files = new Map([['Note.md', 'v1']]);
	const storage = memoryStorage();
	const before = new ChangeSetApplicator(memoryMutations(files), undefined, new ChangeHistory(storage));
	await before.apply(changeSet('cs1', [{ type: 'edit', path: 'Note.md', content: 'v2' }]));
	await before.history.flush();
	assert.equal(files.get('Note.md'), 'v2');

	const afterHistory = new ChangeHistory(storage);
	await afterHistory.load();
	const after = new ChangeSetApplicator(memoryMutations(files), undefined, afterHistory);
	assert.equal(after.getLastUndoableChangeSetId(), 'cs1');
	assert.equal(after.history.get('cs1').appliedAt, 5000);

	const undone = await after.rollbackLast();
	assert.equal(undone.result.success, true);
	assert.equal(files.get('Note.md'), 'v1');
	assert.equal(after.getLastUndoableChangeSetId(), undefined);
	await assert.rejects(() => after.rollback('cs1'), /already undone/);
	await assert.rejects(() => after.rollback('nope'), /No before-state snapshot/);
});

/** In-memory MutationService with readCurrentFile for conflict detection, create/delete, and redo. */
function fullMemoryMutations(files) {
	return {
		async readCurrentFile(path) {
			if (!files.has(path)) return { exists: false };
			return { exists: true, content: files.get(path) };
		},
		async captureSnapshot(cs) {
			return {
				changeSetId: cs.id,
				createdAt: 0,
				files: cs.operations.map((op) => ({
					path: op.path,
					content: files.get(op.path),
					existed: files.has(op.path),
				})),
			};
		},
		async apply(cs) {
			for (const op of cs.operations) {
				if (op.type === 'delete') {
					files.delete(op.path);
				} else {
					files.set(op.path, op.content);
				}
			}
			return { id: cs.id, appliedAt: 5000, operations: [] };
		},
		async rollback(snap) {
			let restoredCount = 0;
			for (const f of snap.files) {
				if (f.existed && f.content !== undefined) {
					files.set(f.path, f.content);
					restoredCount++;
				} else if (!f.existed && files.has(f.path)) {
					files.delete(f.path);
					restoredCount++;
				}
			}
			return { success: true, rolledBack: true, restoredCount, errors: [] };
		},
	};
}

test('hashContent is deterministic, 64-bit hex, and sensitive to edits', () => {
	const empty = hashContent('');
	const a = hashContent('hello world');
	const b = hashContent('hello world!');
	const unicode = hashContent('hello 🌍 世界');
	assert.match(empty, /^[0-9a-f]{16}$/);
	assert.match(a, /^[0-9a-f]{16}$/);
	assert.equal(a, hashContent('hello world'));
	assert.notEqual(a, empty);
	assert.notEqual(a, b);
	assert.notEqual(a, unicode);
	assert.notEqual(hashContent('line\n'), hashContent('line'));
});

test('parseHistoryEntries keeps backwards compatibility and validates afterHash, diffSummary, and redoSnapshot', () => {
	const entries = parseHistoryEntries({
		version: 1,
		entries: [
			// Legacy entry without afterHash / diffSummary / redoSnapshot
			{
				changeSetId: 'legacy',
				appliedAt: 1,
				status: 'applied',
				operations: [{ type: 'edit', path: 'Old.md' }],
				snapshot: { changeSetId: 'legacy', createdAt: 1, files: [{ path: 'Old.md', existed: true, content: 'v1' }] },
			},
			// Modern applied entry with afterHash, afterExisted, move afterHashes, diffSummary
			{
				changeSetId: 'modern',
				appliedAt: 2,
				status: 'applied',
				operations: [{ type: 'move', path: 'A.md', newPath: 'B.md' }],
				diffSummary: { added: 3, removed: 1 },
				snapshot: {
					changeSetId: 'modern',
					createdAt: 2,
					files: [{ path: 'Link.md', existed: true, content: '[[A]]', afterHash: '0123456789abcdef', afterExisted: true }],
					moves: [{ from: 'A.md', to: 'B.md', afterHashes: { 'Link.md': '0123456789abcdef' } }],
				},
			},
			// Undone entry with redoSnapshot
			{
				changeSetId: 'undone-ok',
				appliedAt: 3,
				undoneAt: 4,
				status: 'undone',
				operations: [{ type: 'edit', path: 'N.md' }],
				diffSummary: { added: 1, removed: 0 },
				redoSnapshot: {
					changeSetId: 'undone-ok',
					createdAt: 4,
					files: [{ path: 'N.md', existed: true, content: 'after', afterHash: 'fedcba9876543210', afterExisted: true }],
				},
			},
			// Malformed optional fields should safely drop only the bad structures
			{
				changeSetId: 'bad-opt',
				appliedAt: 5,
				status: 'undone',
				operations: [{ type: 'edit', path: 'Bad.md' }],
				diffSummary: { added: -1, removed: 2 },
				redoSnapshot: {
					changeSetId: 'bad-opt',
					files: [{ path: 'Bad.md', existed: true, afterHash: 12345 }],
				},
			},
		],
	});

	assert.deepEqual(entries.map((e) => e.changeSetId), ['legacy', 'modern', 'undone-ok', 'bad-opt']);
	assert.equal(entries[0].snapshot.files[0].afterHash, undefined);
	assert.equal(entries[0].diffSummary, undefined);
	assert.deepEqual(entries[1].diffSummary, { added: 3, removed: 1 });
	assert.equal(entries[1].snapshot.files[0].afterHash, '0123456789abcdef');
	assert.deepEqual(entries[1].snapshot.moves[0].afterHashes, { 'Link.md': '0123456789abcdef' });
	assert.ok(entries[2].redoSnapshot);
	assert.equal(entries[2].redoSnapshot.files[0].content, 'after');
	assert.equal(entries[3].diffSummary, undefined, 'negative diffSummary is discarded');
	assert.equal(entries[3].redoSnapshot, undefined, 'malformed redoSnapshot is discarded');
});

test('ChangeHistory accounts for redoSnapshot inside maxSnapshotChars and supports markRedone', async () => {
	const storage = memoryStorage();
	const history = new ChangeHistory(storage, { maxEntries: 10, maxSnapshotChars: 10 });
	history.record(changeSet('a', [{ type: 'edit', path: 'A.md', content: 'x' }]), snapshot('a', '12345'), 1, { added: 1, removed: 1 });
	history.record(changeSet('b', [{ type: 'edit', path: 'B.md', content: 'y' }]), snapshot('b', '12345'), 2);

	// Total is 10 chars (a: 5 + b: 5). Undoing 'b' with a 7-char redoSnapshot pushes total to 12 > 10,
	// so oldest entry 'a' loses its snapshot while 'b' keeps its redoSnapshot.
	history.markUndone('b', snapshot('b', '1234567'), 3);
	assert.equal(history.get('a').snapshot, undefined);
	assert.equal(history.get('b').status, 'undone');
	assert.equal(history.get('b').redoSnapshot.files[0].content, '1234567');
	assert.equal(history.lastRedoable(), 'b');

	// Redoing 'b' restores it to applied with a fresh undo snapshot
	history.markRedone('b', snapshot('b', '12345'));
	assert.equal(history.get('b').status, 'applied');
	assert.equal(history.get('b').undoneAt, undefined);
	assert.equal(history.get('b').redoSnapshot, undefined);
	assert.equal(history.get('b').snapshot.files[0].content, '12345');
	assert.equal(history.lastUndoable(), 'b');
	assert.equal(history.lastRedoable(), undefined);

	await history.flush();
	const reloaded = new ChangeHistory(storage, { maxEntries: 10, maxSnapshotChars: 10 });
	await reloaded.load();
	assert.deepEqual(reloaded.get('a').diffSummary, { added: 1, removed: 1 });
	assert.equal(reloaded.get('b').status, 'applied');
	assert.equal(reloaded.get('b').snapshot.files[0].content, '12345');
});

test('applicator detects post-apply modification conflicts and supports force undo and redo', async () => {
	const files = new Map([['Note.md', 'line 1\nline 2']]);
	const applicator = new ChangeSetApplicator(fullMemoryMutations(files));

	await applicator.apply(
		changeSet('cs1', [{ type: 'edit', path: 'Note.md', content: 'line 1\nline 2 edited\nline 3' }]),
	);

	const entry = applicator.history.get('cs1');
	assert.equal(entry.snapshot.files[0].afterHash, hashContent('line 1\nline 2 edited\nline 3'));
	assert.deepEqual(entry.diffSummary, { added: 2, removed: 1 });

	// Clean check before any manual drift
	assert.deepEqual(await applicator.inspectRollback('cs1'), { canRollback: true, conflicts: [] });

	// User manually edits Note.md after the agent's change
	files.set('Note.md', 'line 1\nuser manual edit\nline 3');
	const check = await applicator.inspectRollback('cs1');
	assert.equal(check.canRollback, false);
	assert.equal(check.conflicts.length, 1);
	assert.equal(check.conflicts[0].path, 'Note.md');
	assert.equal(check.conflicts[0].reason, 'modified');

	// Non-forced rollback refuses without mutating the file or marking undone
	const refused = await applicator.rollback('cs1');
	assert.equal(refused.success, false);
	assert.equal(refused.rolledBack, false);
	assert.equal(refused.conflicts.length, 1);
	assert.equal(files.get('Note.md'), 'line 1\nuser manual edit\nline 3');
	assert.equal(applicator.history.get('cs1').status, 'applied');

	// Forced rollback reverts and captures the current state into redoSnapshot
	const forced = await applicator.rollback('cs1', { force: true });
	assert.equal(forced.success, true);
	assert.equal(forced.rolledBack, true);
	assert.equal(files.get('Note.md'), 'line 1\nline 2');
	assert.equal(applicator.history.get('cs1').status, 'undone');
	assert.ok(applicator.history.get('cs1').redoSnapshot);

	// Clean redo restores the pre-undo state (even recovering the manual edit!)
	assert.deepEqual(await applicator.inspectRedo('cs1'), { canRollback: true, conflicts: [] });
	const redone = await applicator.redo('cs1');
	assert.equal(redone.success, true);
	assert.equal(redone.rolledBack, true);
	assert.equal(files.get('Note.md'), 'line 1\nuser manual edit\nline 3');
	assert.equal(applicator.history.get('cs1').status, 'applied');

	// Can be undone a second time cleanly
	const undoneAgain = await applicator.rollback('cs1');
	assert.equal(undoneAgain.success, true);
	assert.equal(files.get('Note.md'), 'line 1\nline 2');
});

test('applicator detects conflicts on create undo and redo (modified, deleted, recreated)', async () => {
	const files = new Map();
	const applicator = new ChangeSetApplicator(fullMemoryMutations(files));

	await applicator.apply(
		changeSet('cs-create', [{ type: 'create', path: 'New.md', content: '# Fresh' }]),
	);
	assert.equal(files.get('New.md'), '# Fresh');

	// Created file modified manually -> conflict
	files.set('New.md', '# Fresh\n+ manual note');
	let check = await applicator.inspectRollback('cs-create');
	assert.equal(check.canRollback, false);
	assert.equal(check.conflicts[0].reason, 'modified');

	// Created file deleted manually -> conflict
	files.delete('New.md');
	check = await applicator.inspectRollback('cs-create');
	assert.equal(check.canRollback, false);
	assert.equal(check.conflicts[0].reason, 'deleted');

	// Restore exact created content -> clean undo trashes the file
	files.set('New.md', '# Fresh');
	const undone = await applicator.rollback('cs-create');
	assert.equal(undone.success, true);
	assert.equal(files.has('New.md'), false);

	// User creates a new file at the same path -> redo detects recreated conflict
	files.set('New.md', 'manual replacement');
	const redoCheck = await applicator.inspectRedo('cs-create');
	assert.equal(redoCheck.canRollback, false);
	assert.equal(redoCheck.conflicts[0].reason, 'recreated');

	const refusedRedo = await applicator.redo('cs-create');
	assert.equal(refusedRedo.rolledBack, false);
	assert.equal(files.get('New.md'), 'manual replacement');

	// Force redo overwrites with original created content
	const forcedRedo = await applicator.redo('cs-create', { force: true });
	assert.equal(forcedRedo.success, true);
	assert.equal(files.get('New.md'), '# Fresh');
});

test('applicator detects redo conflicts when note is edited after undo', async () => {
	const files = new Map([['Doc.md', 'v1']]);
	const applicator = new ChangeSetApplicator(fullMemoryMutations(files));

	await applicator.apply(changeSet('cs-edit', [{ type: 'edit', path: 'Doc.md', content: 'v2' }]));
	const undone = await applicator.rollback('cs-edit');
	assert.equal(undone.success, true);
	assert.equal(files.get('Doc.md'), 'v1');

	// User edits Doc.md after undo
	files.set('Doc.md', 'v1 + post-undo edit');
	const check = await applicator.inspectRedo('cs-edit');
	assert.equal(check.canRollback, false);
	assert.equal(check.conflicts[0].reason, 'modified');

	const blocked = await applicator.redo('cs-edit');
	assert.equal(blocked.rolledBack, false);
	assert.equal(files.get('Doc.md'), 'v1 + post-undo edit');

	const forced = await applicator.redo('cs-edit', { force: true });
	assert.equal(forced.success, true);
	assert.equal(files.get('Doc.md'), 'v2');

	await assert.rejects(() => applicator.redo('cs-edit'), /already applied/);
	await assert.rejects(() => applicator.redo('missing'), /No redo snapshot/);
});

test('legacy entries without afterHash pass inspectRollback without false conflicts', async () => {
	const files = new Map([['Legacy.md', 'edited manually']]);
	const storage = memoryStorage({
		version: 1,
		entries: [
			{
				changeSetId: 'old',
				appliedAt: 1,
				status: 'applied',
				operations: [{ type: 'edit', path: 'Legacy.md' }],
				snapshot: {
					changeSetId: 'old',
					createdAt: 1,
					files: [{ path: 'Legacy.md', existed: true, content: 'original' }],
				},
			},
		],
	});
	const history = new ChangeHistory(storage);
	await history.load();
	const applicator = new ChangeSetApplicator(fullMemoryMutations(files), undefined, history);

	assert.deepEqual(await applicator.inspectRollback('old'), { canRollback: true, conflicts: [] });
	const res = await applicator.rollback('old');
	assert.equal(res.success, true);
	assert.equal(files.get('Legacy.md'), 'original');
});

test('changes made while a write runs collapse into one more write', async () => {
	const saves = [];
	let release;
	const storage = {
		async load() {
			return null;
		},
		save(entries) {
			saves.push(entries.map((e) => e.changeSetId));
			// The first write stays open until released.
			if (saves.length === 1) return new Promise((resolve) => (release = resolve));
			return Promise.resolve();
		},
	};
	const history = new ChangeHistory(storage);
	await history.load();
	history.record(changeSet('a', []), snapshot('a'));
	await Promise.resolve();
	await Promise.resolve();
	assert.equal(saves.length, 1, 'the first write has started');
	for (const id of ['b', 'c', 'd', 'e']) history.record(changeSet(id, []), snapshot(id));
	release();
	await history.flush();
	assert.deepEqual(saves, [['a'], ['a', 'b', 'c', 'd', 'e']]);
});
