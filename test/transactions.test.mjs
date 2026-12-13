import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
	ChangeSetApplicator,
	ChangeStagingManager,
	MAX_MULTI_BLOCK_EDITS,
	MutationGate,
	hashContent,
} from '../src/core/transactions/index.ts';
import { StagedVaultOverlay } from '../src/core/transactions/overlay.ts';
import { ChangeSetValidator } from '../src/core/transactions/validator.ts';
import { ChangeSetDiffGenerator } from '../src/core/transactions/diff.ts';
import { createReplaceBlockTool } from '../src/core/tools/index.ts';

function createMemoryVault(initialFiles = {}) {
	const files = new Map(Object.entries(initialFiles));
	const mtimes = new Map(
		Object.keys(initialFiles).map((k) => [k, 1000]),
	);

	const normalizePath = (p) => {
		let clean = p.trim().replace(/\\/g, '/').replace(/^\/+/, '');
		const base = clean.split('/').pop() || '';
		if (!base.includes('.')) clean += '.md';
		return clean;
	};

	return {
		files,
		mtimes,
		normalizePath,
		isPathWithinVault(p) {
			const clean = p.trim().replace(/\\/g, '/');
			return !clean.includes('..') && !clean.startsWith('/') && !clean.includes('://');
		},
		async fileExists(p) {
			return files.has(normalizePath(p));
		},
		async getFileMtime(p) {
			return mtimes.get(normalizePath(p)) ?? null;
		},
		async headingExists() {
			return true;
		},
		async searchNotes() {
			return [];
		},
		async readNote({ path }) {
			const norm = normalizePath(path);
			if (!files.has(norm)) return null;
			return {
				path: norm,
				content: files.get(norm),
				mtime: mtimes.get(norm),
			};
		},
		async createNote(path, content) {
			files.set(normalizePath(path), content);
		},
		async patchSection() {},
	};
}

test('StagedVaultOverlay reflects staged create + replace + frontmatter within same turn', async () => {
	const vault = createMemoryVault();
	const staging = new ChangeStagingManager();
	const overlay = new StagedVaultOverlay(vault, staging);

	staging.startTurn();
	staging.stage({
		type: 'create',
		path: 'Projects/Plan.md',
		content: '# Plan\n\n## Goals\n- Draft v1\n',
	});
	staging.stage({
		type: 'replace-block',
		path: 'Projects/Plan.md',
		oldText: '- Draft v1',
		newText: '- Final v2',
	});
	staging.stage({
		type: 'update-frontmatter',
		path: 'Projects/Plan.md',
		set: { status: 'active', tags: ['project'] },
	});

	const note = await overlay.readEffectiveNote({ path: 'Projects/Plan.md' });
	assert.ok(note);
	assert.equal(note.isStaged, true);
	assert.match(note.content, /status: active/);
	assert.match(note.content, /- Final v2/);

	const outline = await overlay.getEffectiveOutline('Projects/Plan.md');
	assert.ok(outline);
	assert.equal(outline.isStaged, true);
	assert.deepEqual(
		outline.headings.map((h) => h.heading),
		['Plan', 'Goals'],
	);
	assert.ok(outline.tags.includes('#project'));
});

test('ChangeSetValidator accepts sequential staged edits and catches errors', async () => {
	const vault = createMemoryVault({
		'Notes/A.md': '# A\n\nParagraph 1\n\nParagraph 2\n',
	});
	const validator = new ChangeSetValidator(vault);

	// Valid sequence: create new file then append to it
	const validRes = await validator.validate({
		id: 'cs_1',
		createdAt: Date.now(),
		status: 'staged',
		operations: [
			{ type: 'create', path: 'Notes/New.md', content: '# New\n\n## Log\nStart\n' },
			{ type: 'append', path: 'Notes/New.md', heading: 'Log', content: 'Entry 2' },
		],
	});
	assert.equal(validRes.valid, true);

	// Invalid: path traversal & missing replace-block target
	const invalidRes = await validator.validate({
		id: 'cs_2',
		createdAt: Date.now(),
		status: 'staged',
		operations: [
			{ type: 'create', path: '../escape.md', content: 'bad' },
			{
				type: 'replace-block',
				path: 'Notes/A.md',
				oldText: 'Missing text',
				newText: 'Replacement',
			},
		],
	});
	assert.equal(invalidRes.valid, false);
	assert.deepEqual(
		invalidRes.errors.map((e) => e.code),
		['path_traversal', 'target_not_found'],
	);
});

test('ChangeSetDiffGenerator computes diffs sequentially across operations', async () => {
	const vault = createMemoryVault({
		'Notes/A.md': '# A\n\nHello world\n',
	});
	const generator = new ChangeSetDiffGenerator(vault);

	const diff = await generator.generate({
		id: 'cs_diff',
		createdAt: Date.now(),
		status: 'staged',
		operations: [
			{
				type: 'replace-block',
				path: 'Notes/A.md',
				oldText: 'Hello world',
				newText: 'Hello Obsidian',
			},
			{
				type: 'update-frontmatter',
				path: 'Notes/A.md',
				set: { reviewed: true },
			},
		],
	});

	assert.equal(diff.files.length, 2);
	assert.equal(diff.files[0]?.operationType, 'replace-block');
	assert.equal(diff.files[1]?.operationType, 'update-frontmatter');
	assert.ok(diff.totalAdditions > 0);
});

test('ChangeSetDiffGenerator trims unchanged lines to unified context hunks', async () => {
	const bodyLines = Array.from({ length: 40 }, (_, i) => `Line ${i + 1}`);
	const vault = createMemoryVault({
		'Notes/Long.md': `${bodyLines.join('\n')}\n`,
	});
	const generator = new ChangeSetDiffGenerator(vault);

	const diff = await generator.generate({
		id: 'cs_long',
		createdAt: Date.now(),
		status: 'staged',
		operations: [
			{
				type: 'update-frontmatter',
				path: 'Notes/Long.md',
				set: { title: 'Long Note', tags: ['test'] },
			},
		],
	});

	const file = diff.files[0];
	assert.ok(file);
	assert.equal(file.hunks.length, 1);
	const hunk = file.hunks[0];
	assert.ok(hunk);
	assert.match(hunk.header ?? '', /^Frontmatter\s+@@ -1,3 \+1,\d+ @@$/);

	const contextLines = hunk.lines.filter((l) => l.type === 'context');
	assert.equal(contextLines.length, 3);
	assert.deepEqual(
		contextLines.map((l) => l.content),
		['Line 1', 'Line 2', 'Line 3'],
	);
});

test('ChangeSetDiffGenerator splits distant edits into separate hunks', async () => {
	const lines = Array.from({ length: 30 }, (_, i) => `Line ${i + 1}`);
	const original = `${lines.join('\n')}\n`;
	const editedLines = [...lines];
	editedLines[2] = 'Line 3 (edited)';
	editedLines[25] = 'Line 26 (edited)';
	const edited = `${editedLines.join('\n')}\n`;

	const vault = createMemoryVault({ 'Notes/Multi.md': original });
	const generator = new ChangeSetDiffGenerator(vault);

	const diff = await generator.generate({
		id: 'cs_multi',
		createdAt: Date.now(),
		status: 'staged',
		operations: [
			{
				type: 'edit',
				path: 'Notes/Multi.md',
				content: edited,
			},
		],
	});

	const file = diff.files[0];
	assert.ok(file);
	assert.equal(file.hunks.length, 2);
	assert.equal(file.hunks[0]?.lines.length, 7); // 2 before + 1 removed + 1 added + 3 after
	assert.equal(file.hunks[1]?.lines.length, 8); // 3 before + 1 removed + 1 added + 3 after
	assert.match(file.hunks[0]?.header ?? '', /^@@ -1,6 \+1,6 @@$/);
	assert.match(file.hunks[1]?.header ?? '', /^@@ -23,7 \+23,7 @@$/);
});

test('multi-hunk replace-block works across overlay, validator, and diff generator', async () => {
	const lines = Array.from({ length: 30 }, (_, i) => `Line ${String(i + 1).padStart(2, '0')}`);
	const vault = createMemoryVault({ 'Notes/Doc.md': `${lines.join('\n')}\n` });
	const staging = new ChangeStagingManager();
	const overlay = new StagedVaultOverlay(vault, staging);
	const validator = new ChangeSetValidator(vault);
	const generator = new ChangeSetDiffGenerator(vault);

	staging.startTurn();
	const cs = staging.stage({
		type: 'replace-block',
		path: 'Notes/Doc.md',
		edits: [
			{ oldText: 'Line 26', newText: 'Line 26 (updated)' },
			{ oldText: 'Line 03', newText: 'Line 03 (updated)' },
		],
	});

	const val = await validator.validate(cs);
	assert.equal(val.valid, true);

	const effective = await overlay.readEffectiveNote({ path: 'Notes/Doc.md' });
	assert.ok(effective);
	assert.match(effective.content, /Line 03 \(updated\)/);
	assert.match(effective.content, /Line 26 \(updated\)/);

	const diff = await generator.generate(cs);
	const file = diff.files[0];
	assert.ok(file);
	assert.equal(file.operationType, 'replace-block');
	assert.equal(file.oldStartLine, undefined);
	assert.equal(file.additions, 2);
	assert.equal(file.deletions, 2);
	assert.equal(file.hunks.length, 2);
	assert.match(file.hunks[0]?.header ?? '', /^Replace 2 blocks\s+@@ -1,6 \+1,6 @@$/);
	assert.match(file.hunks[1]?.header ?? '', /^@@ -23,7 \+23,7 @@$/);
});

test('ChangeSetValidator rejects overlapping, missing, and malformed multi-hunk replace-block ops', async () => {
	const vault = createMemoryVault({
		'Notes/A.md': 'Alpha Beta Gamma\nShared\nShared\n',
	});
	const validator = new ChangeSetValidator(vault);

	const overlapRes = await validator.validate({
		id: 'cs_overlap',
		createdAt: Date.now(),
		status: 'staged',
		operations: [
			{
				type: 'replace-block',
				path: 'Notes/A.md',
				edits: [
					{ oldText: 'Alpha Beta', newText: 'X' },
					{ oldText: 'Beta Gamma', newText: 'Y' },
				],
			},
		],
	});
	assert.equal(overlapRes.valid, false);
	assert.equal(overlapRes.errors[0]?.code, 'operation_conflict');
	assert.match(overlapRes.errors[0]?.message ?? '', /Edit #2 overlaps with Edit #1/);

	const mixedRes = await validator.validate({
		id: 'cs_mixed',
		createdAt: Date.now(),
		status: 'staged',
		operations: [
			{
				type: 'replace-block',
				path: 'Notes/A.md',
				oldText: 'Alpha',
				newText: 'A',
				edits: [{ oldText: 'Gamma', newText: 'G' }],
			},
		],
	});
	assert.equal(mixedRes.valid, false);
	assert.equal(mixedRes.errors[0]?.code, 'invalid_content');

	const ambRes = await validator.validate({
		id: 'cs_amb',
		createdAt: Date.now(),
		status: 'staged',
		operations: [
			{
				type: 'replace-block',
				path: 'Notes/A.md',
				edits: [
					{ oldText: 'Alpha', newText: 'A' },
					{ oldText: 'Shared', newText: 'S' },
				],
			},
		],
	});
	assert.equal(ambRes.valid, false);
	assert.equal(ambRes.errors[0]?.code, 'ambiguous_match');
	assert.match(ambRes.errors[0]?.message ?? '', /Edit #2:/);
});

test('createReplaceBlockTool supports single and multi edits and rejects ambiguous/invalid args', async () => {
	const staging = new ChangeStagingManager();
	const tool = createReplaceBlockTool(staging);
	staging.startTurn();

	// Single edit (backwards-compatible)
	const single = await tool.execute({
		path: 'Note.md',
		oldText: 'old',
		newText: 'new',
	});
	assert.equal(single.staged, true);

	// Multi edit
	const multi = await tool.execute({
		path: 'Note.md',
		edits: [
			{ oldText: 'a', newText: 'A' },
			{ oldText: 'b', newText: 'B' },
		],
	});
	assert.equal(multi.staged, true);
	assert.equal(multi.operation.editCount, 2);

	const countBeforeInvalid = staging.getActive().operations.length;

	// Mixing top-level oldText/newText with edits
	const mixed = await tool.execute({
		path: 'Note.md',
		oldText: 'a',
		newText: 'A',
		edits: [{ oldText: 'b', newText: 'B' }],
	});
	assert.equal(mixed.staged, false);
	assert.match(String(mixed.error), /cannot specify both/);

	// Empty edits
	const empty = await tool.execute({ path: 'Note.md', edits: [] });
	assert.equal(empty.staged, false);
	assert.match(String(empty.error), /non-empty/);

	// Missing strings in an edit
	const missingStr = await tool.execute({
		path: 'Note.md',
		edits: [{ oldText: 'a' }],
	});
	assert.equal(missingStr.staged, false);
	assert.match(String(missingStr.error), /Edit #1:/);

	// Neither single nor edits
	const neither = await tool.execute({ path: 'Note.md' });
	assert.equal(neither.staged, false);

	// Too many edits (>25)
	const tooMany = await tool.execute({
		path: 'Note.md',
		edits: Array.from({ length: MAX_MULTI_BLOCK_EDITS + 1 }, (_, i) => ({
			oldText: `k${i}`,
			newText: `v${i}`,
		})),
	});
	assert.equal(tooMany.staged, false);
	assert.match(String(tooMany.error), /at most 25/);

	assert.equal(
		staging.getActive().operations.length,
		countBeforeInvalid,
		'invalid calls must not stage operations',
	);
});

test('MutationGate + ChangeSetApplicator records diffSummary, detects conflicts, and supports undo/redo', async () => {
	const vault = createMemoryVault({
		'Notes/Plan.md': '# Plan\n\nAlpha\nBeta\n',
	});
	const staging = new ChangeStagingManager();
	const validator = new ChangeSetValidator(vault);
	const diffGenerator = new ChangeSetDiffGenerator(vault);
	const mutationService = {
		async readCurrentFile(path) {
			const norm = vault.normalizePath(path);
			return vault.files.has(norm)
				? { exists: true, content: vault.files.get(norm) }
				: { exists: false };
		},
		async captureSnapshot(cs) {
			return {
				changeSetId: cs.id,
				createdAt: Date.now(),
				files: cs.operations.map((op) => {
					const norm = vault.normalizePath(op.path);
					return {
						path: norm,
						existed: vault.files.has(norm),
						content: vault.files.get(norm),
					};
				}),
			};
		},
		async apply(cs) {
			for (const op of cs.operations) {
				const norm = vault.normalizePath(op.path);
				const prev = vault.files.get(norm) ?? '';
				if (op.type === 'replace-block' && op.oldText && op.newText !== undefined) {
					vault.files.set(norm, prev.replace(op.oldText, op.newText));
				}
			}
			return { id: cs.id, appliedAt: 1000, operations: [] };
		},
		async rollback(snap) {
			for (const f of snap.files) {
				if (f.existed && f.content !== undefined) vault.files.set(f.path, f.content);
				else vault.files.delete(f.path);
			}
			return { success: true, rolledBack: true, restoredCount: snap.files.length, errors: [] };
		},
	};
	const applicator = new ChangeSetApplicator(mutationService, validator);
	const gate = new MutationGate({ staging, validator, diffGenerator, applicator, vault });

	staging.startTurn();
	const tool = createReplaceBlockTool(staging);
	const staged = await tool.execute({
		path: 'Notes/Plan.md',
		oldText: 'Alpha',
		newText: 'Alpha Updated\nExtra Line',
	});
	const reviewed = await gate.review(
		{ callId: 'c1', toolName: 'replace_block', toolArgs: {}, output: staged },
		{ mode: 'auto' },
	);
	assert.equal(reviewed.applied, true);

	const id = reviewed.appliedChangeSetId;
	const entry = applicator.history.get(id);
	assert.deepEqual(entry.diffSummary, { added: 2, removed: 1 });
	assert.equal(
		entry.snapshot.files[0].afterHash,
		hashContent('# Plan\n\nAlpha Updated\nExtra Line\nBeta\n'),
	);

	// Manual drift blocks non-forced rollback
	vault.files.set('Notes/Plan.md', '# Plan\n\nManual Edit\n');
	const refused = await applicator.rollback(id);
	assert.equal(refused.rolledBack, false);
	assert.equal(refused.conflicts[0].reason, 'modified');

	// Forced rollback + redo round-trip
	const forced = await applicator.rollback(id, { force: true });
	assert.equal(forced.success, true);
	assert.equal(vault.files.get('Notes/Plan.md'), '# Plan\n\nAlpha\nBeta\n');

	const redone = await applicator.redo(id);
	assert.equal(redone.success, true);
	assert.equal(vault.files.get('Notes/Plan.md'), '# Plan\n\nManual Edit\n');
});

test('StagedVaultOverlay flags a heading the staged note lacks instead of labelling the whole note with it', async () => {
	const vault = createMemoryVault();
	const staging = new ChangeStagingManager();
	const overlay = new StagedVaultOverlay(vault, staging);
	staging.startTurn();
	staging.stage({ type: 'create', path: 'Plan.md', content: '# Plan\n\n## Goals\n- v1\n' });

	const missing = await overlay.readEffectiveNote({ path: 'Plan.md', heading: 'Risks' });
	assert.equal(missing.headingNotFound, true);
	assert.equal(missing.heading, undefined);
	assert.equal(missing.content, '# Plan\n\n## Goals\n- v1\n');

	const found = await overlay.readEffectiveNote({ path: 'Plan.md', heading: 'Goals' });
	assert.equal(found.heading, 'Goals');
	assert.equal(found.headingNotFound, undefined);
});
