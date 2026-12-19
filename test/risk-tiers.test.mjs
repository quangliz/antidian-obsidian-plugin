import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { ChangeStagingManager } from '../src/core/transactions/index.ts';
import { ChangeSetValidator } from '../src/core/transactions/validator.ts';
import { ChangeSetDiffGenerator } from '../src/core/transactions/diff.ts';
import { MutationGate } from '../src/core/transactions/gate.ts';
import { assessChangeRisk, LARGE_REMOVAL_LINES } from '../src/core/transactions/risk.ts';

const diff = (extra = {}) => ({
	path: 'Note.md',
	operationType: 'replace-block',
	oldContent: '',
	newContent: '',
	hunks: [],
	additions: 1,
	deletions: 1,
	...extra,
});

test('assessChangeRisk: ordinary edits are not risky', () => {
	assert.equal(assessChangeRisk({ type: 'replace-block', path: 'A.md', oldText: 'a', newText: 'b' }, diff()), undefined);
	assert.equal(assessChangeRisk({ type: 'append', path: 'A.md', content: 'x' }, diff({ deletions: 0 })), undefined);
	assert.equal(
		assessChangeRisk({ type: 'update-frontmatter', path: 'A.md', set: { tags: ['x'] } }, diff()),
		undefined,
	);
	// A rename nothing links to only changes the one file.
	assert.equal(
		assessChangeRisk({ type: 'move', path: 'A.md', newPath: 'B.md' }, diff({ linkingNotes: 0 })),
		undefined,
	);
	assert.equal(
		assessChangeRisk(
			{ type: 'edit', path: 'A.md', content: 'x' },
			diff({ deletions: LARGE_REMOVAL_LINES - 1 }),
		),
		undefined,
	);
});

test('assessChangeRisk: deletes, linked moves, removed properties, and large removals are risky', () => {
	assert.deepEqual(assessChangeRisk({ type: 'delete', path: 'A.md' }, diff({ deletions: 400 })), {
		reasons: ['delete'],
		summary: 'deletes the note',
	});
	assert.deepEqual(
		assessChangeRisk({ type: 'move', path: 'A.md', newPath: 'B.md' }, diff({ linkingNotes: 3 })).reasons,
		['move-with-links'],
	);
	assert.match(
		assessChangeRisk({ type: 'move', path: 'A.md', newPath: 'B.md' }, diff({ linkingNotes: 1 })).summary,
		/1 note links to/,
	);
	assert.deepEqual(
		assessChangeRisk({ type: 'update-frontmatter', path: 'A.md', remove: ['status', 'due'] }, diff()),
		{ reasons: ['remove-properties'], summary: 'removes properties status, due' },
	);
	const both = assessChangeRisk(
		{ type: 'update-frontmatter', path: 'A.md', remove: ['status'] },
		diff({ deletions: LARGE_REMOVAL_LINES }),
	);
	assert.deepEqual(both.reasons, ['remove-properties', 'large-removal']);
	assert.equal(both.summary, `removes property status; removes or replaces ${LARGE_REMOVAL_LINES} lines`);
});

function setup(files) {
	const contents = new Map(Object.entries(files));
	const normalizePath = (p) => {
		let clean = p.trim().replace(/^\/+/, '');
		if (!(clean.split('/').pop() || '').includes('.')) clean += '.md';
		return clean;
	};
	const vault = {
		normalizePath,
		isPathWithinVault: (p) => !p.includes('..') && !p.startsWith('/'),
		fileExists: async (p) => contents.has(normalizePath(p)),
		getFileMtime: async () => 1000,
		headingExists: async () => true,
		searchNotes: async () => [],
		readNote: async ({ path }) => {
			const norm = normalizePath(path);
			return contents.has(norm) ? { path: norm, content: contents.get(norm), mtime: 1000 } : null;
		},
	};
	const applied = [];
	const applicator = {
		async apply(changeSet) {
			applied.push(changeSet.operations[0].type);
			return { id: changeSet.id, appliedAt: Date.now(), operations: [] };
		},
	};
	const staging = new ChangeStagingManager();
	staging.startTurn();
	const gate = new MutationGate({
		staging,
		validator: new ChangeSetValidator(vault),
		diffGenerator: new ChangeSetDiffGenerator(vault),
		applicator,
		vault,
	});
	const stage = (op) => {
		const changeSet = staging.stage(op);
		return {
			callId: 'mcp-1',
			toolName: op.type,
			toolArgs: {},
			output: {
				staged: true,
				changeSetId: changeSet.id,
				operationId: changeSet.operations[changeSet.operations.length - 1].id,
			},
		};
	};
	return { gate, stage, applied };
}

const deleteOp = { type: 'delete', path: 'Old.md', baseMtime: 1000 };

test('auto mode asks before a risky change and applies it once approved', async () => {
	const { gate, stage, applied } = setup({ 'Old.md': '# Old\n' });
	const requests = [];
	let settle;
	const decided = new Promise((resolve) => (settle = resolve));

	const pending = await gate.review(stage(deleteOp), {
		mode: 'auto',
		requestApproval: async (req) => {
			requests.push(req);
			return 'approve';
		},
		onDecided: (_id, output) => settle(output),
	});

	assert.equal(pending.pendingApproval, true);
	assert.equal(pending.needsConfirmation, 'deletes the note');
	assert.match(pending.message, /Auto mode asks the user before this kind of change/);
	assert.equal(requests[0].risk.summary, 'deletes the note');

	const final = await decided;
	assert.equal(final.applied, true);
	assert.equal(final.autoApproved, false);
	assert.deepEqual(applied, ['delete']);
});

test('auto mode: a rejected risky change is not applied', async () => {
	const { gate, stage, applied } = setup({ 'Old.md': '# Old\n' });
	let settle;
	const decided = new Promise((resolve) => (settle = resolve));
	await gate.review(stage(deleteOp), {
		mode: 'auto',
		requestApproval: async () => 'reject',
		onDecided: (_id, output) => settle(output),
	});
	assert.equal((await decided).rejectedByUser, true);
	assert.deepEqual(applied, []);
});

test('auto mode applies risky changes at once when confirmation is turned off', async () => {
	const { gate, stage, applied } = setup({ 'Old.md': '# Old\n' });
	let asked = false;
	const result = await gate.review(stage(deleteOp), {
		mode: 'auto',
		confirmRisky: false,
		requestApproval: async () => {
			asked = true;
			return 'reject';
		},
	});
	assert.equal(asked, false);
	assert.equal(result.applied, true);
	assert.equal(result.autoApproved, true);
	assert.deepEqual(applied, ['delete']);
});

test('auto mode removing a property asks; setting one does not', async () => {
	const { gate, stage, applied } = setup({ 'Task.md': '---\nstatus: open\ndue: 2026-12-01\n---\n# Task\n' });
	const asked = [];
	const opts = {
		mode: 'auto',
		requestApproval: async (req) => {
			asked.push(req.risk?.reasons);
			return 'approve';
		},
	};
	const set = await gate.review(
		stage({ type: 'update-frontmatter', path: 'Task.md', set: { status: 'done' }, baseMtime: 1000 }),
		opts,
	);
	assert.equal(set.applied, true);
	assert.equal(asked.length, 0);

	const removed = await gate.review(
		stage({ type: 'update-frontmatter', path: 'Task.md', remove: ['due'], baseMtime: 1000 }),
		opts,
	);
	assert.equal(removed.pendingApproval, true);
	assert.match(removed.needsConfirmation, /removes property due/);
	await new Promise((resolve) => setTimeout(resolve, 0));
	assert.deepEqual(asked, [['remove-properties']]);
	assert.equal(applied.length, 2);
});

test('ask mode is unchanged: requests carry no risk tag', async () => {
	const { gate, stage } = setup({ 'Old.md': '# Old\n' });
	let request;
	await gate.review(stage(deleteOp), {
		mode: 'ask',
		requestApproval: async (req) => {
			request = req;
			return 'reject';
		},
	});
	await new Promise((resolve) => setTimeout(resolve, 0));
	assert.equal(request.risk, undefined);
});
