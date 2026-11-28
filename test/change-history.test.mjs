import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { ChangeHistory, parseHistoryEntries } from '../src/core/transactions/history.ts';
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

test('saves on every change and loads entries back after a restart', async () => {
	const storage = memoryStorage();
	const first = new ChangeHistory(storage);
	await first.load();
	first.record(changeSet('a', [{ type: 'create', path: 'New.md', content: 'x' }]), snapshot('a'), 10);
	first.markUndone('a', 11);
	first.record(changeSet('b', [{ type: 'edit', path: 'Note.md', content: 'y' }]), snapshot('b'), 12);
	await first.flush();
	assert.equal(storage.saves.length, 3);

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
