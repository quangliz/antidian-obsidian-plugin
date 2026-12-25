import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { ChangeStagingManager } from '../src/core/transactions/index.ts';
import { ChangeSetValidator } from '../src/core/transactions/validator.ts';
import { ChangeSetDiffGenerator, computeLineDiff } from '../src/core/transactions/diff.ts';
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

test('assessChangeRisk weighs how much of the note is gone, not only its lines', () => {
	const words = (n, from = 0) => Array.from({ length: n }, (_, i) => `word${from + i}`).join(' ');
	const edit = (before, after) => {
		const deletions = computeLineDiff(before, after).filter((line) => line.type === 'removed').length;
		return assessChangeRisk(
			{ type: 'edit', path: 'Note.md', content: after },
			diff({ oldContent: before, newContent: after, deletions }),
		);
	};
	// Ten paragraphs, however long, are 19 lines: one below the line limit.
	const note = Array.from({ length: 10 }, (_, i) => words(12, i * 12)).join('\n\n');
	assert.equal(note.split('\n').length, LARGE_REMOVAL_LINES - 1);
	assert.deepEqual(edit(note, 'Empty now'), {
		reasons: ['large-removal'],
		summary: 'removes or replaces all of the text',
	});
	assert.match(edit(note, note.slice(0, note.length / 3)).summary, /^removes or replaces 6\d% of the text$/);
	assert.equal(edit('một hai ba bốn năm sáu bảy tám chín mười '.repeat(3), 'x').reasons[0], 'large-removal');
	assert.equal(edit('今天我们讨论了项目的进度和下一步的计划安排以及预算', '无').reasons[0], 'large-removal');
	// Two long paragraphs out of a long note: a small share, but much text.
	const long = Array.from({ length: 12 }, (_, i) => words(110, i * 110));
	assert.match(edit(long.join('\n\n'), long.slice(2).join('\n\n')).summary, /^removes or replaces 220 words$/);

	// Fixing a word in a long paragraph, moving paragraphs, and small notes are ordinary edits.
	assert.equal(edit(words(150), words(150).replace('word7 ', 'word seven ')), undefined);
	assert.equal(edit(note, note.split('\n\n').reverse().join('\n\n')), undefined);
	assert.equal(edit('Buy milk', 'Buy bread'), undefined);
	// A snippet diff is weighed against the whole note.
	const [first, ...rest] = note.split('\n\n');
	assert.equal(
		assessChangeRisk(
			{ type: 'replace-block', path: 'Note.md', oldText: first, newText: '' },
			diff({ oldContent: first, newContent: '', fullOldContent: note, fullNewContent: rest.join('\n\n') }),
		),
		undefined,
	);
});

test('assessChangeRisk: any write to the instructions the agent follows is risky', () => {
	const append = (path) => assessChangeRisk({ type: 'append', path, content: 'x' }, diff({ deletions: 0 }));
	for (const path of ['AGENTS.md', 'agents.md', 'GEMINI.md', 'Projects/AGENTS.md', '.agents/skills/x/SKILL.md', '.Agents/rules/a.md', '_agent/rules/a.md']) {
		assert.deepEqual(append(path)?.reasons, ['instructions'], path);
	}
	for (const path of ['Agents.md.md', 'Notes/Gemini.md', 'My AGENTS.md', 'agents/plan.md']) {
		assert.equal(append(path), undefined, path);
	}
	assert.deepEqual(
		assessChangeRisk({ type: 'move', path: 'A.md', newPath: 'AGENTS' }, diff({ deletions: 0, newPath: 'AGENTS.md' })).reasons,
		['instructions'],
	);
	assert.deepEqual(
		assessChangeRisk({ type: 'create', path: 'AGENTS.md', content: 'x' }, diff({ deletions: 0 })),
		{ reasons: ['instructions'], summary: 'changes instructions the agent follows' },
	);
	// The file a loosely spelled path stands for is what counts.
	assert.deepEqual(
		assessChangeRisk({ type: 'append', path: 'AGENTS', content: 'x' }, diff({ deletions: 0 }), 'AGENTS.md').reasons,
		['instructions'],
	);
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
