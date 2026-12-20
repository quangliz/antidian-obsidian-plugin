import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
	ChangeSetApplicator,
	ChangeStagingManager,
	hashContent,
} from '../src/core/transactions/index.ts';
import { StagedVaultOverlay } from '../src/core/transactions/overlay.ts';
import { ChangeSetValidator } from '../src/core/transactions/validator.ts';
import { ChangeSetDiffGenerator } from '../src/core/transactions/diff.ts';
import { MutationGate } from '../src/core/transactions/gate.ts';
import {
	createDeleteNoteTool,
	createMoveNoteTool,
	withSourceExtension,
} from '../src/core/tools/index.ts';

function createVault(initialFiles = {}, backlinks = {}) {
	const files = new Map(Object.entries(initialFiles));
	const mtimes = new Map(Object.keys(initialFiles).map((k) => [k, 1000]));
	const reads = [];
	const normalizePath = (p) => {
		let clean = p.trim().replace(/\\/g, '/').replace(/^\/+/, '');
		if (!(clean.split('/').pop() || '').includes('.')) clean += '.md';
		return clean;
	};
	return {
		files,
		mtimes,
		reads,
		normalizePath,
		isPathWithinVault: (p) => !p.includes('..') && !p.startsWith('/'),
		fileExists: async (p) => files.has(normalizePath(p)),
		getFileMtime: async (p) => mtimes.get(normalizePath(p)) ?? null,
		headingExists: async () => true,
		searchNotes: async () => [],
		getBacklinks: async (p) => backlinks[normalizePath(p)] ?? [],
		readNote: async ({ path }) => {
			const norm = normalizePath(path);
			reads.push(norm);
			return files.has(norm)
				? { path: norm, content: files.get(norm), mtime: mtimes.get(norm) }
				: null;
		},
	};
}

const changeSet = (...operations) => ({
	id: 'cs_test',
	operations,
	createdAt: Date.now(),
	status: 'staged',
});

test('withSourceExtension keeps the source extension for extensionless targets', () => {
	assert.equal(withSourceExtension('Archive/Board', 'Board.canvas'), 'Archive/Board.canvas');
	assert.equal(withSourceExtension('Archive/Idea', 'Inbox/Idea.md'), 'Archive/Idea.md');
	assert.equal(withSourceExtension('Archive/Idea.txt', 'Idea.md'), 'Archive/Idea.txt');
	assert.equal(withSourceExtension('Archive/Idea', 'Idea'), 'Archive/Idea');
	assert.equal(withSourceExtension('Archive/', 'Inbox/Idea.md'), 'Archive/Idea.md');
	assert.equal(withSourceExtension('Archive//', 'Board.canvas'), 'Archive/Board.canvas');
});

test('validator accepts a move without reading the file', async () => {
	const vault = createVault({ 'Inbox/Photo.png': '\0PNG' });
	const result = await new ChangeSetValidator(vault).validate(
		changeSet({ type: 'move', path: 'Inbox/Photo.png', newPath: 'Attachments/Photo.png' }),
	);
	assert.equal(result.valid, true, JSON.stringify(result.errors));
	assert.deepEqual(vault.reads, []);
});

test('validator rejects bad moves', async () => {
	const vault = createVault({ 'A.md': 'a', 'B.md': 'b' });
	const validator = new ChangeSetValidator(vault);
	const codeOf = async (op) => (await validator.validate(changeSet(op))).errors[0]?.code;

	assert.equal(await codeOf({ type: 'move', path: 'A.md', newPath: 'B.md' }), 'file_already_exists');
	assert.equal(await codeOf({ type: 'move', path: 'Missing.md', newPath: 'C.md' }), 'file_not_found');
	assert.equal(await codeOf({ type: 'move', path: 'A.md', newPath: 'A' }), 'invalid_content');
	assert.equal(await codeOf({ type: 'move', path: 'A.md', newPath: '../Out.md' }), 'path_traversal');
	assert.equal(await codeOf({ type: 'move', path: 'A.md', newPath: '' }), 'invalid_content');
});

test('validator follows a file through a move within one change set', async () => {
	const vault = createVault({ 'A.md': '# A\n\nold\n' });
	const result = await new ChangeSetValidator(vault).validate(
		changeSet(
			{ type: 'move', path: 'A.md', newPath: 'Done/A.md' },
			{ type: 'replace-block', path: 'Done/A.md', oldText: 'old', newText: 'new' },
			{ type: 'create', path: 'A.md', content: 'fresh' },
		),
	);
	assert.equal(result.valid, true, JSON.stringify(result.errors));

	const editOldPath = await new ChangeSetValidator(vault).validate(
		changeSet(
			{ type: 'move', path: 'A.md', newPath: 'Done/A.md' },
			{ type: 'append', path: 'A.md', content: 'more' },
		),
	);
	assert.equal(editOldPath.errors[0]?.code, 'file_not_found');
});

test('validator accepts deleting a note and rejects deleting a binary or missing file', async () => {
	const vault = createVault({ 'Old.md': 'old', 'Scan.pdf': '%PDF' });
	const validator = new ChangeSetValidator(vault);

	assert.equal((await validator.validate(changeSet({ type: 'delete', path: 'Old.md' }))).valid, true);
	assert.equal(
		(await validator.validate(changeSet({ type: 'delete', path: 'Scan.pdf' }))).errors[0]?.code,
		'binary_file',
	);
	assert.equal(
		(await validator.validate(changeSet({ type: 'delete', path: 'Gone.md' }))).errors[0]?.code,
		'file_not_found',
	);
	const twice = await validator.validate(
		changeSet({ type: 'delete', path: 'Old.md' }, { type: 'delete', path: 'Old.md' }),
	);
	assert.equal(twice.errors[0]?.code, 'file_not_found');
});

test('diff generator names both paths of a move and counts linking notes', async () => {
	const vault = createVault(
		{ 'Inbox/Idea.md': 'idea' },
		{ 'Inbox/Idea.md': ['Daily/2026-11-28.md', 'Projects/App.md'] },
	);
	const diff = await new ChangeSetDiffGenerator(vault).generate(
		changeSet({ type: 'move', path: 'Inbox/Idea.md', newPath: 'Projects/Idea' }),
	);
	const file = diff.files[0];
	assert.equal(file.operationType, 'move');
	assert.equal(file.newPath, 'Projects/Idea.md');
	assert.equal(file.linkingNotes, 2);
	assert.deepEqual(file.hunks, []);
	assert.deepEqual(vault.reads, []);
});

test('diff generator shows a deleted note as removed lines', async () => {
	const vault = createVault({ 'Old.md': 'one\ntwo' }, { 'Old.md': ['Index.md'] });
	const diff = await new ChangeSetDiffGenerator(vault).generate(
		changeSet({ type: 'delete', path: 'Old.md' }),
	);
	const file = diff.files[0];
	assert.equal(file.operationType, 'delete');
	assert.equal(file.deletions, 2);
	assert.equal(file.additions, 0);
	assert.equal(file.linkingNotes, 1);
	assert.match(file.hunks[0].header, /^Delete/);
});

test('overlay hides a file with a staged move or delete', async () => {
	const vault = createVault({ 'A.md': 'a', 'B.md': 'b' });
	const staging = new ChangeStagingManager();
	const overlay = new StagedVaultOverlay(vault, staging);
	staging.startTurn();
	staging.stage({ type: 'move', path: 'A.md', newPath: 'C.md' });
	staging.stage({ type: 'delete', path: 'B.md' });

	assert.equal(await overlay.readEffectiveNote({ path: 'A.md' }), null);
	assert.equal(await overlay.readEffectiveNote({ path: 'B.md' }), null);
	assert.deepEqual(staging.getAffectedFiles(staging.getActive()), ['A.md', 'C.md', 'B.md']);
});

test('move_note and delete_note stage operations for review', async () => {
	const staging = new ChangeStagingManager();
	staging.startTurn();
	const recorded = [];
	const ctx = { recordContext: (ref) => recorded.push(ref), getReadMtime: () => 1234 };

	const moved = await createMoveNoteTool(staging).execute(
		{ path: 'Board.canvas', newPath: 'Archive/Board' },
		ctx,
	);
	assert.equal(moved.staged, true);
	assert.deepEqual(moved.operation, { type: 'move', path: 'Board.canvas', newPath: 'Archive/Board.canvas' });

	const deleted = await createDeleteNoteTool(staging).execute({ path: 'Old.md' }, ctx);
	assert.equal(deleted.staged, true);

	const ops = staging.getActive().operations;
	assert.equal(ops[0].type, 'move');
	assert.equal(ops[0].baseMtime, 1234);
	assert.equal(ops[1].type, 'delete');
	assert.deepEqual(recorded.map((r) => r.reason), ['Staged move', 'Staged delete']);
	assert.equal(createMoveNoteTool(staging).mutates, true);
	assert.equal(createDeleteNoteTool(staging).mutates, true);
});

test('gate applies a valid move in auto mode', async () => {
	const vault = createVault({ 'A.md': 'a' });
	const staging = new ChangeStagingManager();
	const applied = [];
	const gate = new MutationGate({
		staging,
		validator: new ChangeSetValidator(vault),
		diffGenerator: new ChangeSetDiffGenerator(vault),
		applicator: {
			async apply(cs) {
				applied.push(cs);
				return { id: cs.id, appliedAt: Date.now(), operations: [] };
			},
		},
		vault,
	});
	staging.startTurn();
	const output = await createMoveNoteTool(staging).execute({ path: 'A.md', newPath: 'Done/A' });
	const result = await gate.review(
		{ callId: 'c1', toolName: 'move_note', toolArgs: {}, output },
		{ mode: 'auto' },
	);
	assert.equal(result.applied, true);
	assert.equal(result._diff.newPath, 'Done/A.md');
	assert.equal(applied[0].operations[0].type, 'move');
});

/** In-memory MutationService simulating Obsidian move (with link rewrites) and delete. */
function createMoveDeleteMutationService(files, backlinks = {}) {
	return {
		async readCurrentFile(path) {
			if (!files.has(path)) return { exists: false };
			return { exists: true, content: files.get(path) };
		},
		async captureSnapshot(cs) {
			const fileSnaps = [];
			const moves = [];
			const seen = new Set();
			for (const op of cs.operations) {
				if (op.type === 'move') {
					moves.push({ from: op.path, to: op.newPath });
					for (const linker of backlinks[op.path] ?? []) {
						if (seen.has(linker) || !files.has(linker)) continue;
						seen.add(linker);
						fileSnaps.push({
							path: linker,
							existed: true,
							content: files.get(linker),
						});
					}
					continue;
				}
				if (seen.has(op.path)) continue;
				seen.add(op.path);
				fileSnaps.push({
					path: op.path,
					existed: files.has(op.path),
					content: files.get(op.path),
				});
			}
			return {
				changeSetId: cs.id,
				createdAt: Date.now(),
				files: fileSnaps,
				...(moves.length > 0 ? { moves } : {}),
			};
		},
		async apply(cs) {
			for (const op of cs.operations) {
				if (op.type === 'move') {
					const content = files.get(op.path);
					files.delete(op.path);
					files.set(op.newPath, content);
					// Simulate Obsidian's FileManager.renameFile rewriting wikilinks in linking notes
					const oldName = op.path.replace(/\.md$/, '');
					const newName = op.newPath.replace(/\.md$/, '');
					for (const linker of backlinks[op.path] ?? []) {
						if (files.has(linker)) {
							files.set(
								linker,
								files.get(linker).replaceAll(`[[${oldName}]]`, `[[${newName}]]`),
							);
						}
					}
				} else if (op.type === 'delete') {
					files.delete(op.path);
				}
			}
			return { id: cs.id, appliedAt: 2000, operations: [] };
		},
		async rollback(snap) {
			const errors = [];
			let restoredCount = 0;
			for (const move of [...(snap.moves ?? [])].reverse()) {
				if (!files.has(move.to)) {
					errors.push(`"${move.to}" is no longer there`);
					continue;
				}
				if (files.has(move.from)) {
					errors.push(`a file already exists at "${move.from}"`);
					continue;
				}
				const content = files.get(move.to);
				files.delete(move.to);
				files.set(move.from, content);
				restoredCount++;
			}
			if (errors.length > 0) {
				return { success: false, rolledBack: false, restoredCount, errors };
			}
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

test('move_note captures post-rename link hashes, detects conflicts, and supports undo/redo', async () => {
	const files = new Map([
		['Inbox/Idea.md', '# Idea\nOriginal body'],
		['Index.md', 'See [[Inbox/Idea]] for details.'],
	]);
	const service = createMoveDeleteMutationService(files, {
		'Inbox/Idea.md': ['Index.md'],
	});
	const applicator = new ChangeSetApplicator(service);

	await applicator.apply({
		id: 'cs-move',
		createdAt: 1000,
		status: 'staged',
		operations: [{ type: 'move', path: 'Inbox/Idea.md', newPath: 'Projects/Idea.md' }],
	});

	assert.equal(files.has('Inbox/Idea.md'), false);
	assert.equal(files.get('Projects/Idea.md'), '# Idea\nOriginal body');
	assert.equal(files.get('Index.md'), 'See [[Projects/Idea]] for details.');

	const snap = applicator.history.get('cs-move').snapshot;
	const expectedLinkHash = hashContent('See [[Projects/Idea]] for details.');
	assert.equal(snap.files[0].afterHash, expectedLinkHash);
	assert.deepEqual(snap.moves[0].afterHashes, { 'Index.md': expectedLinkHash });

	// Editing the moved note itself does NOT block move rollback (moving back preserves its edits)
	files.set('Projects/Idea.md', '# Idea\nEdited after move');
	assert.deepEqual(await applicator.inspectRollback('cs-move'), {
		canRollback: true,
		conflicts: [],
	});

	// Editing a linking note DOES flag a modified conflict
	files.set('Index.md', 'See [[Projects/Idea]] and my manual note.');
	let check = await applicator.inspectRollback('cs-move');
	assert.equal(check.canRollback, false);
	assert.deepEqual(
		check.conflicts.map((c) => [c.path, c.reason]),
		[['Index.md', 'modified']],
	);
	const blocked = await applicator.rollback('cs-move');
	assert.equal(blocked.rolledBack, false);
	assert.equal(files.has('Projects/Idea.md'), true);

	// Restore linking note, then test missing target & occupied origin conflicts
	files.set('Index.md', 'See [[Projects/Idea]] for details.');
	files.delete('Projects/Idea.md');
	files.set('Inbox/Idea.md', 'replacement file');
	check = await applicator.inspectRollback('cs-move');
	assert.equal(check.canRollback, false);
	assert.deepEqual(
		check.conflicts.map((c) => [c.path, c.reason]),
		[
			['Projects/Idea.md', 'move_target_missing'],
			['Inbox/Idea.md', 'move_origin_occupied'],
		],
	);

	// Restore clean post-move state -> undo moves file back and restores linking note
	files.delete('Inbox/Idea.md');
	files.set('Projects/Idea.md', '# Idea\nEdited after move');
	const undone = await applicator.rollback('cs-move');
	assert.equal(undone.success, true);
	assert.equal(files.get('Inbox/Idea.md'), '# Idea\nEdited after move');
	assert.equal(files.has('Projects/Idea.md'), false);
	assert.equal(files.get('Index.md'), 'See [[Inbox/Idea]] for details.');

	// Clean redo moves it forward again and restores rewritten links
	assert.deepEqual(await applicator.inspectRedo('cs-move'), {
		canRollback: true,
		conflicts: [],
	});
	const redone = await applicator.redo('cs-move');
	assert.equal(redone.success, true);
	assert.equal(files.has('Inbox/Idea.md'), false);
	assert.equal(files.get('Projects/Idea.md'), '# Idea\nEdited after move');
	assert.equal(files.get('Index.md'), 'See [[Projects/Idea]] for details.');
});

test('delete_note detects recreated file on undo and modified file on redo', async () => {
	const files = new Map([['Old.md', 'line 1\nline 2']]);
	const applicator = new ChangeSetApplicator(createMoveDeleteMutationService(files));

	await applicator.apply({
		id: 'cs-del',
		createdAt: 1000,
		status: 'staged',
		operations: [{ type: 'delete', path: 'Old.md' }],
	});
	assert.equal(files.has('Old.md'), false);
	assert.deepEqual(applicator.history.get('cs-del').diffSummary, { added: 0, removed: 2 });

	// User recreates Old.md -> inspectRollback flags recreated conflict
	files.set('Old.md', 'brand new content');
	const check = await applicator.inspectRollback('cs-del');
	assert.equal(check.canRollback, false);
	assert.equal(check.conflicts[0].reason, 'recreated');

	const blocked = await applicator.rollback('cs-del');
	assert.equal(blocked.rolledBack, false);
	assert.equal(files.get('Old.md'), 'brand new content');

	// Remove recreated file -> clean undo restores Old.md
	files.delete('Old.md');
	const undone = await applicator.rollback('cs-del');
	assert.equal(undone.success, true);
	assert.equal(files.get('Old.md'), 'line 1\nline 2');

	// Editing the restored file blocks non-forced redo
	files.set('Old.md', 'line 1\nline 2\nkeep this');
	const redoCheck = await applicator.inspectRedo('cs-del');
	assert.equal(redoCheck.canRollback, false);
	assert.equal(redoCheck.conflicts[0].reason, 'modified');

	const blockedRedo = await applicator.redo('cs-del');
	assert.equal(blockedRedo.rolledBack, false);
	assert.equal(files.get('Old.md'), 'line 1\nline 2\nkeep this');

	// Forced redo deletes the file again
	const forcedRedo = await applicator.redo('cs-del', { force: true });
	assert.equal(forcedRedo.success, true);
	assert.equal(files.has('Old.md'), false);
});

test('a snippet diff keeps the whole note for the rendered view', async () => {
	const note = '# T\n\n| Task | Owner |\n| - | - |\n| Draft | Ana |\n';
	const vault = createVault({ 'T.md': note });
	const diff = await new ChangeSetDiffGenerator(vault).generate(
		changeSet({ type: 'replace-block', path: 'T.md', oldText: '| Draft | Ana |', newText: '| Draft | Cy |' }),
	);
	const file = diff.files[0];
	assert.equal(file.oldContent, '| Draft | Ana |');
	assert.equal(file.fullOldContent, note);
	assert.equal(file.fullNewContent, note.replace('Ana', 'Cy'));
	const whole = await new ChangeSetDiffGenerator(createVault({ 'T.md': note })).generate(
		changeSet({ type: 'append', path: 'T.md', content: 'more' }),
	);
	assert.equal(whole.files[0].fullOldContent, undefined);
});
