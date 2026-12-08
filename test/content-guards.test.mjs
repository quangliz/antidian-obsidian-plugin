import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
	extractBlockIds,
	hasUnclosedCodeFence,
	inspectContentGuardrails,
} from '../src/core/transactions/content-guards.ts';
import { ChangeStagingManager } from '../src/core/transactions/index.ts';
import { ChangeSetValidator } from '../src/core/transactions/validator.ts';
import { ChangeSetDiffGenerator } from '../src/core/transactions/diff.ts';
import { MutationGate } from '../src/core/transactions/gate.ts';
import { applyOperationToContent } from '../src/core/transactions/overlay.ts';

function createVault(initialFiles) {
	const files = new Map(Object.entries(initialFiles));
	const mtimes = new Map(Object.keys(initialFiles).map((k) => [k, 1000]));
	const normalizePath = (p) => {
		let clean = p.trim().replace(/\\/g, '/').replace(/^\/+/, '');
		if (!(clean.split('/').pop() || '').includes('.')) clean += '.md';
		return clean;
	};
	return {
		files,
		mtimes,
		normalizePath,
		isPathWithinVault: (p) => !p.includes('..') && !p.startsWith('/'),
		fileExists: async (p) => files.has(normalizePath(p)),
		getFileMtime: async (p) => mtimes.get(normalizePath(p)) ?? null,
		headingExists: async () => true,
		readNote: async ({ path }) => {
			const norm = normalizePath(path);
			return files.has(norm)
				? { path: norm, content: files.get(norm), mtime: mtimes.get(norm) }
				: null;
		},
	};
}

function createApplicator(vault) {
	return {
		async apply(changeSet) {
			for (const op of changeSet.operations) {
				const norm = vault.normalizePath(op.path);
				const res = applyOperationToContent(vault.files.get(norm) ?? null, op);
				if (!res.ok) throw new Error('apply failed');
				vault.files.set(norm, res.content);
			}
			return { id: changeSet.id, appliedAt: Date.now(), operations: [] };
		},
	};
}

test('inspectContentGuardrails rejects malformed JSON and invalid Obsidian Canvas schemas', () => {
	const brokenJson = inspectContentGuardrails('config.json', null, '{ bad json }');
	assert.equal(brokenJson.errors.length, 1);
	assert.equal(brokenJson.errors[0].code, 'invalid_content');

	const brokenCanvas = inspectContentGuardrails('Board.canvas', null, '{"nodes": "not-an-array"}');
	assert.equal(brokenCanvas.errors.length, 1);
	assert.match(brokenCanvas.errors[0].message, /"nodes" must be an array/);

	const arrayCanvas = inspectContentGuardrails('Board.canvas', null, '[]');
	assert.equal(arrayCanvas.errors.length, 1);
	assert.match(arrayCanvas.errors[0].message, /root value must be a JSON object/);

	const validCanvas = inspectContentGuardrails('Board.canvas', null, '{"nodes":[],"edges":[]}');
	assert.deepEqual(validCanvas.errors, []);
	assert.deepEqual(validCanvas.warnings, []);
});

test('inspectContentGuardrails rejects broken YAML frontmatter introduced by an edit but allows pre-existing quirks on body edits', () => {
	const unclosed = inspectContentGuardrails('Note.md', null, '---\ntitle: Test\n# Heading\n');
	assert.equal(unclosed.errors.length, 1);
	assert.match(unclosed.errors[0].message, /Unclosed YAML frontmatter/);

	const tabIndent = inspectContentGuardrails('Note.md', null, '---\ntags:\n\t- work\n---\nBody\n');
	assert.equal(tabIndent.errors.length, 1);
	assert.match(tabIndent.errors[0].message, /tabs are not allowed/);

	const badTopLevel = inspectContentGuardrails('Note.md', null, '---\nnot a mapping line\n---\nBody\n');
	assert.equal(badTopLevel.errors.length, 1);
	assert.match(badTopLevel.errors[0].message, /expected a "key: value"/);

	// Valid block scalars, multiline quotes, lists, comments pass cleanly.
	const validComplex = inspectContentGuardrails(
		'Note.md',
		null,
		'---\n# comment\ntitle: "Multi\n  line title"\ndescription: |-\n  paragraph 1\n\n  paragraph 2\ntags:\n  - pkm\n---\nBody\n',
	);
	assert.deepEqual(validComplex.errors, []);

	// Pre-existing broken frontmatter is NOT blocked when only the body changes.
	const preExisting = '---\nnot a mapping line\n---\nOld body\n';
	const bodyEdit = inspectContentGuardrails('Note.md', preExisting, '---\nnot a mapping line\n---\nNew body\n');
	assert.deepEqual(bodyEdit.errors, []);
});

test('extractBlockIds and inspectContentGuardrails warn on dropped block IDs and unclosed code fences', () => {
	const before = '---\ntitle: Test\n---\nImportant point ^key-point\n\n```md\nignored ^in-code\n```\nSecond ^keep-me\n';
	assert.deepEqual(extractBlockIds(before), ['key-point', 'keep-me']);

	const after = '---\ntitle: Test\n---\nImportant point rewritten\n\n```md\nignored\n```\nSecond ^keep-me\n';
	const res = inspectContentGuardrails('Note.md', before, after);
	assert.deepEqual(res.errors, []);
	assert.equal(res.warnings.length, 1);
	assert.equal(res.warnings[0].code, 'dropped_block_ids');
	assert.match(res.warnings[0].message, /\^key-point/);
	assert.doesNotMatch(res.warnings[0].message, /\^keep-me/);

	assert.equal(hasUnclosedCodeFence('```ts\nconst x = 1;\n'), true);
	assert.equal(hasUnclosedCodeFence('```ts\nconst x = 1;\n```\n'), false);
	const fenceWarn = inspectContentGuardrails('Note.md', '# Clean\n', '# Clean\n```ts\nconst x = 1;\n');
	assert.equal(fenceWarn.warnings.length, 1);
	assert.equal(fenceWarn.warnings[0].code, 'unclosed_code_fence');
});

test('MutationGate blocks invalid canvas edits and forwards non-blocking guardrail warnings to tool output', async () => {
	const vault = createVault({
		'Board.canvas': '{"nodes":[],"edges":[]}',
		'Note.md': '# Note\n\nAnchored line ^anchor-1\n',
	});
	const staging = new ChangeStagingManager();
	const validator = new ChangeSetValidator(vault);
	const gate = new MutationGate({
		staging,
		validator,
		diffGenerator: new ChangeSetDiffGenerator(vault),
		applicator: createApplicator(vault),
		vault,
	});

	// 1. Corrupt canvas edit is rejected before staging/applying.
	staging.startTurn();
	const cs1 = staging.stage({ type: 'edit', path: 'Board.canvas', content: '{"nodes": [' });
	const op1Id = cs1.operations[cs1.operations.length - 1]?.id;
	const badOut = await gate.review(
		{
			callId: 'c1',
			toolName: 'edit_note',
			output: { staged: true, changeSetId: cs1.id, operationId: op1Id },
		},
		{ mode: 'auto' },
	);
	assert.equal(badOut.applied, false);
	assert.match(badOut.error, /invalid_content/);
	assert.equal(vault.files.get('Board.canvas'), '{"nodes":[],"edges":[]}');

	// 2. Dropping a ^block-id surfaces warnings in Ask mode tool output without blocking.
	staging.startTurn();
	const cs2 = staging.stage({
		type: 'replace-block',
		path: 'Note.md',
		oldText: 'Anchored line ^anchor-1',
		newText: 'Rewritten line',
	});
	const op2Id = cs2.operations[cs2.operations.length - 1]?.id;
	const askOut = await gate.review(
		{
			callId: 'c2',
			toolName: 'replace_block',
			output: { staged: true, changeSetId: cs2.id, operationId: op2Id },
		},
		{ mode: 'ask', requestApproval: async () => 'approve' },
	);
	assert.equal(askOut.pendingApproval, true);
	assert.equal(Array.isArray(askOut.warnings), true);
	assert.match(askOut.warnings[0], /\^anchor-1/);
});
