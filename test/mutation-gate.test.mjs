import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { ChangeStagingManager } from '../src/core/transactions/index.ts';
import { ChangeSetValidator } from '../src/core/transactions/validator.ts';
import { ChangeSetDiffGenerator } from '../src/core/transactions/diff.ts';
import { ChangeSetApplicator } from '../src/core/transactions/applicator.ts';
import { MutationGate } from '../src/core/transactions/gate.ts';
import { applyOperationToContent } from '../src/core/transactions/overlay.ts';
import { createReplaceBlockTool } from '../src/core/tools/index.ts';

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
		searchNotes: async () => [],
		readNote: async ({ path }) => {
			const norm = normalizePath(path);
			return files.has(norm)
				? { path: norm, content: files.get(norm), mtime: mtimes.get(norm) }
				: null;
		},
	};
}

/** Applies ops to the in-memory vault, like ChangeSetApplicator would. */
function createApplicator(vault) {
	const applied = [];
	return {
		applied,
		async apply(changeSet) {
			for (const op of changeSet.operations) {
				const norm = vault.normalizePath(op.path);
				const result = applyOperationToContent(vault.files.get(norm) ?? null, op);
				if (!result.ok) throw new Error('apply failed');
				vault.files.set(norm, result.content);
				vault.mtimes.set(norm, (vault.mtimes.get(norm) ?? 0) + 1000);
			}
			applied.push(changeSet);
			return { id: changeSet.id, appliedAt: Date.now(), operations: [] };
		},
	};
}

function setup() {
	const vault = createVault({ 'Note.md': '# Note\n\nVersion 1 — 10/11/2026\n' });
	const staging = new ChangeStagingManager();
	const applicator = createApplicator(vault);
	const gate = new MutationGate({
		staging,
		validator: new ChangeSetValidator(vault),
		diffGenerator: new ChangeSetDiffGenerator(vault),
		applicator,
		vault,
	});
	const turn = staging.startTurn();
	return { vault, staging, applicator, gate, turn };
}

/** Stage a replace like the replace_block tool does and return its tool output. */
function stageReplace(staging, baseMtime = 1000) {
	const changeSet = staging.stage({
		type: 'replace-block',
		path: 'Note.md',
		oldText: '10/11/2026',
		newText: '24/11/2026',
		baseMtime,
	});
	return {
		staged: true,
		changeSetId: changeSet.id,
		operationId: changeSet.operations[changeSet.operations.length - 1]?.id,
	};
}

const call = (output) => ({ callId: 'mcp-1', toolName: 'replace_block', toolArgs: {}, output });

/** Ask-mode options whose decision is resolved by the test; `decided` gets the final output. */
function askOptions(extra = {}) {
	let decide;
	const requests = [];
	let settle;
	const decided = new Promise((resolve) => {
		settle = resolve;
	});
	const options = {
		mode: 'ask',
		requestApproval: (req) => {
			requests.push(req);
			return new Promise((resolve) => {
				decide = resolve;
			});
		},
		onDecided: (callId, output) => settle({ callId, output }),
		...extra,
	};
	return { options, requests, decided, decide: (d) => decide(d) };
}

test('ask mode: the tool returns pending at once, then the approved write is applied', async () => {
	const { vault, staging, applicator, gate, turn } = setup();
	const mtimes = new Map();
	const ask = askOptions({ recordReadMtime: (path, mtime) => mtimes.set(path, mtime) });

	const pending = await gate.review(call(stageReplace(staging)), ask.options);

	assert.equal(pending.pendingApproval, true);
	assert.equal(pending.applied, undefined, 'pendingApproval alone tells the model it is not applied');
	assert.match(pending.message, /not in the vault yet/);
	assert.ok(pending._diff, 'diff is attached for the UI');
	assert.equal(ask.requests.length, 1, 'the user was asked before the tool returned');
	assert.equal(ask.requests[0].callId, 'mcp-1');
	assert.equal(ask.requests[0].diff.deletions, 1);
	assert.equal(applicator.applied.length, 0, 'nothing applied before the decision');
	assert.equal(turn.operations.length, 0, 'op no longer pending in the turn');

	ask.decide('approve');
	const { callId, output } = await ask.decided;

	assert.equal(callId, 'mcp-1');
	assert.equal(output.applied, true);
	assert.equal(applicator.applied.length, 1);
	assert.match(vault.files.get('Note.md'), /24\/11\/2026/);
	assert.equal(mtimes.get('Note.md'), 2000, 'read mtime refreshed after apply');
	assert.match(gate.takeReviewNotes(), /`replace_block` on `Note.md`: approved and applied/);
	assert.equal(gate.takeReviewNotes(), undefined, 'each decision is reported once');
});

test('ask mode: rejected write is discarded and reported to the model', async () => {
	const { vault, staging, applicator, gate } = setup();
	const ask = askOptions();

	await gate.review(call(stageReplace(staging)), ask.options);
	ask.decide('reject');
	const { output } = await ask.decided;

	assert.equal(output.rejectedByUser, true);
	assert.equal(output.applied, false);
	assert.equal(applicator.applied.length, 0);
	assert.match(vault.files.get('Note.md'), /10\/11\/2026/);
	assert.match(gate.takeReviewNotes(), /rejected by the user/);
});

test('ask mode: a file with a change awaiting approval refuses further edits until decided', async () => {
	const { staging, gate } = setup();
	const ask = askOptions();

	await gate.review(call(stageReplace(staging)), ask.options);
	assert.match(gate.takeReviewNotes({ includeAwaiting: true }), /Still waiting for the user's decision: `Note.md`/);

	const second = await gate.review(call(stageReplace(staging)), askOptions().options);
	assert.equal(second.applied, false);
	assert.match(second.error, /waiting for the user's decision/);

	ask.decide('reject');
	await ask.decided;
	const third = await gate.review(call(stageReplace(staging)), askOptions().options);
	assert.equal(third.pendingApproval, true, 'the file is editable again once decided');
});

test('ask mode: a write approved after its note changed is not applied', async () => {
	const { vault, staging, applicator, gate } = setup();
	const ask = askOptions();

	await gate.review(call(stageReplace(staging)), ask.options);
	vault.mtimes.set('Note.md', 5000); // the user edited the note meanwhile
	ask.decide('approve');
	const { output } = await ask.decided;

	assert.equal(output.applied, false);
	assert.match(output.error, /changed before it was approved/);
	assert.equal(applicator.applied.length, 0);
	assert.match(gate.takeReviewNotes(), /approved but not applied/);
});

test('forgetDecisions drops decisions from an ended session', async () => {
	const { staging, gate } = setup();
	const ask = askOptions();

	await gate.review(call(stageReplace(staging)), ask.options);
	ask.decide('reject');
	await ask.decided;
	gate.forgetDecisions();

	assert.equal(gate.takeReviewNotes({ includeAwaiting: true }), undefined);
});

test('auto mode applies valid writes without asking', async () => {
	const { staging, applicator, gate } = setup();
	let asked = false;

	const result = await gate.review(call(stageReplace(staging)), {
		mode: 'auto',
		requestApproval: async () => {
			asked = true;
			return 'reject';
		},
	});

	assert.equal(asked, false);
	assert.equal(result.applied, true);
	assert.equal(result.autoApproved, true);
	assert.equal(applicator.applied.length, 1);
});

test('invalid writes are discarded before asking the user', async () => {
	const { staging, applicator, gate } = setup();
	let asked = false;

	// Read at mtime 500, but the file is at 1000: stale base.
	const result = await gate.review(call(stageReplace(staging, 500)), {
		mode: 'ask',
		requestApproval: async () => {
			asked = true;
			return 'approve';
		},
	});

	assert.equal(asked, false);
	assert.equal(result.applied, false);
	assert.match(result.error, /stale_base/);
	assert.equal(applicator.applied.length, 0);
});

test('a failing approval handler counts as a rejection', async () => {
	const { staging, applicator, gate } = setup();
	let settle;
	const decided = new Promise((resolve) => {
		settle = resolve;
	});

	await gate.review(call(stageReplace(staging)), {
		mode: 'ask',
		requestApproval: async () => {
			throw new Error('view closed');
		},
		onDecided: (_callId, output) => settle(output),
	});

	assert.equal((await decided).rejectedByUser, true);
	assert.equal(applicator.applied.length, 0);
});

test('without a reviewer in ask mode the write stays staged', async () => {
	const { staging, gate, turn } = setup();
	const output = stageReplace(staging);

	const result = await gate.review(call(output), { mode: 'ask' });

	assert.deepEqual(result, output);
	assert.equal(turn.operations.length, 1);
});

test('ask mode: approving several waiting changes at once applies each of them', async () => {
	const vault = createVault({
		'A.md': '# A\n\nold a\n',
		'B.md': '# B\n\nold b\n',
		'C.md': '# C\n\nold c\n',
	});
	const staging = new ChangeStagingManager();
	const applicator = createApplicator(vault);
	const gate = new MutationGate({
		staging,
		validator: new ChangeSetValidator(vault),
		diffGenerator: new ChangeSetDiffGenerator(vault),
		applicator,
		vault,
	});
	staging.startTurn();

	// Like the "Approve all" bar: every request waits, then all are decided together.
	const waiting = [];
	const finals = [];
	const options = {
		mode: 'ask',
		requestApproval: () => new Promise((resolve) => waiting.push(resolve)),
		onDecided: (callId, output) => finals.push({ callId, output }),
	};
	for (const [i, name] of ['A', 'B', 'C'].entries()) {
		const cs = staging.stage({
			type: 'replace-block',
			path: `${name}.md`,
			oldText: `old ${name.toLowerCase()}`,
			newText: `new ${name.toLowerCase()}`,
			baseMtime: 1000,
		});
		const pending = await gate.review(
			{
				callId: `c${i}`,
				toolName: 'replace_block',
				toolArgs: {},
				output: { staged: true, changeSetId: cs.id, operationId: cs.operations.at(-1).id },
			},
			options,
		);
		assert.equal(pending.pendingApproval, true);
	}
	assert.equal(waiting.length, 3);

	waiting.forEach((resolve, i) => resolve(i === 1 ? 'reject' : 'approve'));
	// The gate decides on promises only: let them settle.
	for (let i = 0; i < 1000 && finals.length < 3; i++) await Promise.resolve();

	assert.deepEqual(
		finals.map((f) => [f.callId, f.output.applied === true]).sort(),
		[['c0', true], ['c1', false], ['c2', true]],
	);
	assert.match(vault.files.get('A.md'), /new a/);
	assert.match(vault.files.get('B.md'), /old b/);
	assert.match(vault.files.get('C.md'), /new c/);
	const notes = gate.takeReviewNotes({ includeAwaiting: true });
	assert.match(notes, /`A.md`: approved and applied/);
	assert.match(notes, /`B.md`: rejected by the user/);
	assert.doesNotMatch(notes, /Still waiting/);
});

test('ask mode: multi-hunk replace_block approves atomically and rolls back in a single undo snapshot', async () => {
	const initial = [
		'# Checklist',
		'- [ ] Alpha',
		'Spacer 1',
		'Spacer 2',
		'Spacer 3',
		'Spacer 4',
		'Spacer 5',
		'Spacer 6',
		'Spacer 7',
		'- [ ] Beta',
		'',
	].join('\n');
	const vault = createVault({ 'Checklist.md': initial });
	const staging = new ChangeStagingManager();
	const validator = new ChangeSetValidator(vault);
	const mutationService = {
		async captureSnapshot(changeSet) {
			const files = changeSet.operations.map((op) => {
				const norm = vault.normalizePath(op.path);
				return {
					path: norm,
					existed: vault.files.has(norm),
					content: vault.files.get(norm),
				};
			});
			return { changeSetId: changeSet.id, createdAt: Date.now(), files };
		},
		async apply(changeSet) {
			for (const op of changeSet.operations) {
				const norm = vault.normalizePath(op.path);
				const res = applyOperationToContent(vault.files.get(norm) ?? null, op);
				if (!res.ok) throw new Error(res.message);
				vault.files.set(norm, res.content);
				vault.mtimes.set(norm, (vault.mtimes.get(norm) ?? 0) + 1000);
			}
			return { id: changeSet.id, appliedAt: Date.now(), operations: [] };
		},
		async rollback(snapshot) {
			for (const f of snapshot.files) {
				if (f.existed && f.content !== undefined) {
					vault.files.set(f.path, f.content);
				}
			}
			return { success: true, restoredCount: snapshot.files.length, errors: [] };
		},
	};
	const applicator = new ChangeSetApplicator(mutationService, validator);
	const gate = new MutationGate({
		staging,
		validator,
		diffGenerator: new ChangeSetDiffGenerator(vault),
		applicator,
		vault,
	});
	const tool = createReplaceBlockTool(staging);
	staging.startTurn();

	const stagedOut = await tool.execute(
		{
			path: 'Checklist.md',
			edits: [
				{ oldText: '- [ ] Alpha', newText: '- [x] Alpha' },
				{ oldText: '- [ ] Beta', newText: '- [x] Beta' },
			],
		},
		{ getReadMtime: () => 1000 },
	);
	assert.equal(stagedOut.staged, true);

	const ask = askOptions();
	const pending = await gate.review(
		{ callId: 'mcp-multi', toolName: 'replace_block', toolArgs: {}, output: stagedOut },
		ask.options,
	);
	assert.equal(pending.pendingApproval, true);
	assert.equal(ask.requests.length, 1);
	assert.equal(ask.requests[0].diff.hunks.length, 2);
	assert.equal(ask.requests[0].diff.additions, 2);
	assert.equal(ask.requests[0].diff.deletions, 2);

	ask.decide('approve');
	const { output } = await ask.decided;
	assert.equal(output.applied, true);
	assert.match(vault.files.get('Checklist.md'), /- \[x\] Alpha/);
	assert.match(vault.files.get('Checklist.md'), /- \[x\] Beta/);

	// Single atomic undo snapshot reverts both hunks together
	const undo = await applicator.rollbackLast();
	assert.ok(undo?.result.success);
	assert.equal(vault.files.get('Checklist.md'), initial);
});

test('ask mode: overlapping multi-hunk replace_block is rejected before asking user', async () => {
	const { staging, applicator, gate } = setup();
	const tool = createReplaceBlockTool(staging);
	let asked = false;

	const stagedOut = await tool.execute(
		{
			path: 'Note.md',
			edits: [
				{ oldText: 'Version 1', newText: 'Version 2' },
				{ oldText: '1 — 10/11/2026', newText: '2 — 24/11/2026' },
			],
		},
		{ getReadMtime: () => 1000 },
	);
	assert.equal(stagedOut.staged, true);

	const result = await gate.review(
		{ callId: 'mcp-ov', toolName: 'replace_block', toolArgs: {}, output: stagedOut },
		{
			mode: 'ask',
			requestApproval: async () => {
				asked = true;
				return 'approve';
			},
		},
	);
	assert.equal(asked, false);
	assert.equal(result.applied, false);
	assert.match(result.error, /operation_conflict/);
	assert.equal(applicator.applied.length, 0);
});

test('ask-reject leaves note untouched and auto mode applies multi-hunk replace_block atomically', async () => {
	const initial = 'Header\nFirst item\nMiddle\nSecond item\n';
	const vault = createVault({ 'List.md': initial });
	const staging = new ChangeStagingManager();
	const applicator = createApplicator(vault);
	const gate = new MutationGate({
		staging,
		validator: new ChangeSetValidator(vault),
		diffGenerator: new ChangeSetDiffGenerator(vault),
		applicator,
		vault,
	});
	const tool = createReplaceBlockTool(staging);
	staging.startTurn();

	const edits = [
		{ oldText: 'First item', newText: 'First updated' },
		{ oldText: 'Second item', newText: 'Second updated' },
	];

	// Ask mode reject: no partial writes
	const stagedReject = await tool.execute({ path: 'List.md', edits }, { getReadMtime: () => 1000 });
	const ask = askOptions();
	await gate.review(
		{ callId: 'mcp-rej', toolName: 'replace_block', toolArgs: {}, output: stagedReject },
		ask.options,
	);
	ask.decide('reject');
	const { output: rejOut } = await ask.decided;
	assert.equal(rejOut.rejectedByUser, true);
	assert.equal(vault.files.get('List.md'), initial);
	assert.equal(applicator.applied.length, 0);

	// Auto mode: applies all hunks without asking
	const stagedAuto = await tool.execute({ path: 'List.md', edits }, { getReadMtime: () => 1000 });
	const autoOut = await gate.review(
		{ callId: 'mcp-auto', toolName: 'replace_block', toolArgs: {}, output: stagedAuto },
		{ mode: 'auto' },
	);
	assert.equal(autoOut.applied, true);
	assert.equal(autoOut.autoApproved, true);
	assert.equal(vault.files.get('List.md'), 'Header\nFirst updated\nMiddle\nSecond updated\n');
	assert.equal(applicator.applied.length, 1);
});
