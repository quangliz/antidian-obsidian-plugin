import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { ChangeStagingManager } from '../src/core/transactions/index.ts';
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
