import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
	AntigravityAcpClient,
	applyReplayUpdate,
	forkAfterMeta,
} from '../src/core/models/antigravity-acp.ts';
import { rewindConversationIndex } from '../src/core/sessions/conversation-index.ts';
import { historyEntriesForTurns, toolNameOfCall, writePathsOfCall } from '../src/core/transactions/rewind.ts';

/**
 * A fake `agy` that tags answers with step-keyed `messageId`s and forks a
 * session after the turn of `_meta.jetbrains.air.fork.messageId`, as agy does.
 */
async function withClient(run, { systemPrompt } = {}) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antidian-rewind-'));
	const bin = path.join(dir, 'fake-agy.mjs');
	const log = path.join(dir, 'log.jsonl');
	fs.writeFileSync(log, '');
	fs.writeFileSync(
		bin,
		`#!/usr/bin/env node
import * as fs from 'node:fs';
import * as readline from 'node:readline';
const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\\n');
let step = 0;
let forks = 0;
readline.createInterface({ input: process.stdin }).on('line', (line) => {
	const { id, method, params } = JSON.parse(line);
	if (method?.startsWith('session/')) fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ method, params }) + '\\n');
	if (method === 'initialize') return send({ id, result: { agentCapabilities: { sessionCapabilities: { fork: {} } } } });
	if (method === 'session/new') return send({ id, result: { sessionId: 'parent' } });
	if (method === 'session/fork') {
		const at = params?._meta?.jetbrains?.air?.fork?.messageId;
		if (at && !/^step-\\d+$/.test(at)) return send({ id, error: { code: -32602, message: 'unknown messageId' } });
		return send({ id, result: { sessionId: 'child-' + ++forks } });
	}
	if (method === 'session/prompt') {
		step += 2;
		const text = params.prompt.find((b) => b.type === 'text')?.text ?? '';
		if (text !== 'tools only') {
			send({ method: 'session/update', params: { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', messageId: 'step-' + step, content: { type: 'text', text: 'ok' } } } });
		}
		return send({ id, result: { stopReason: 'end_turn' } });
	}
	if (id !== undefined) send({ id, result: {} });
});
`,
		{ mode: 0o755 },
	);
	const client = new AntigravityAcpClient({ cliPath: bin, cwd: dir, quotaFetcher: async () => null, systemPrompt });
	const requests = () =>
		fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
	try {
		await run(client, requests);
	} finally {
		await client.destroy();
		fs.rmSync(dir, { recursive: true, force: true });
	}
}

test('a turn reports the messageId it can be forked after', async () => {
	await withClient(async (client) => {
		assert.equal((await client.prompt('one')).messageId, 'step-2');
		assert.equal((await client.prompt('two')).messageId, 'step-4');
		// A turn that streamed no message has nothing to fork after.
		assert.equal((await client.prompt('tools only')).messageId, undefined);
	});
});

test('forks after a given turn, keeping the system prompt metadata', async () => {
	await withClient(
		async (client, requests) => {
			const first = await client.prompt('one');
			await client.prompt('two');
			assert.equal(await client.forkCurrentSession({ afterMessageId: first.messageId }), true);
			assert.equal(client.getSessionId(), 'child-1');
			const fork = requests().find((r) => r.method === 'session/fork');
			assert.equal(fork.params.sessionId, 'parent');
			assert.deepEqual(fork.params._meta.jetbrains, { air: { fork: { messageId: 'step-2' } } });
			assert.deepEqual(fork.params._meta.antigravity, { systemPrompt: { append: 'Be brief.' } });
		},
		{ systemPrompt: 'Be brief.' },
	);
});

test('a fork the CLI refuses leaves the conversation as it was', async () => {
	await withClient(async (client) => {
		await client.prompt('one');
		assert.equal(await client.forkCurrentSession({ afterMessageId: 'nope' }), false);
		assert.equal(client.getSessionId(), 'parent');
	});
});

test('fork metadata keeps other keys', () => {
	assert.deepEqual(forkAfterMeta(undefined, 'step-3'), { jetbrains: { air: { fork: { messageId: 'step-3' } } } });
	assert.deepEqual(forkAfterMeta({ antigravity: { x: 1 } }, 'step-3'), {
		antigravity: { x: 1 },
		jetbrains: { air: { fork: { messageId: 'step-3' } } },
	});
});

test('a replayed answer keeps the id of its last message', () => {
	const buffer = [];
	applyReplayUpdate(buffer, { sessionUpdate: 'user_message_chunk', content: { text: 'hi' } });
	applyReplayUpdate(buffer, { sessionUpdate: 'agent_thought_chunk', messageId: 'step-1', content: { text: 'hm' } });
	applyReplayUpdate(buffer, { sessionUpdate: 'agent_message_chunk', messageId: 'step-3', content: { text: 'hello' } });
	applyReplayUpdate(buffer, { sessionUpdate: 'user_message_chunk', content: { text: 'next' } });
	assert.equal(buffer[1].messageId, 'step-3');
	assert.equal(buffer[1].text, 'hello');
	assert.equal(buffer[2].messageId, undefined);
});

test('a rewound conversation takes the place of the original', () => {
	const { index, keepOldData } = rewindConversationIndex(
		{
			sessionTitles: { old: 'Custom', other: 'Other' },
			pinnedSessions: ['a', 'old', 'b'],
			sessionForks: { old: { parentId: 'root', native: true, parentTurnCount: 1 } },
			sideThreads: { old: [{ id: 'side', title: 'Q', updatedAt: '2026-01-01T00:00:00.000Z' }] },
			deletedSessions: ['gone'],
		},
		'old',
		'new',
		'Custom',
	);
	assert.deepEqual(index.sessionTitles, { other: 'Other', new: 'Custom' });
	assert.deepEqual(index.pinnedSessions, ['a', 'new', 'b']);
	assert.deepEqual(index.sessionForks, { new: { parentId: 'root', native: true, parentTurnCount: 1 } });
	assert.deepEqual(Object.keys(index.sideThreads), ['new']);
	assert.deepEqual(index.deletedSessions, ['gone', 'old']);
	assert.equal(keepOldData, false);
});

test('the original keeps its data while a seeded fork reads its turns', () => {
	const seeded = rewindConversationIndex(
		{ sessionForks: { kid: { parentId: 'old', parentTurnCount: 3 } } },
		'old',
		'new',
	);
	assert.equal(seeded.keepOldData, true);
	assert.deepEqual(seeded.index.sessionForks, { kid: { parentId: 'old', parentTurnCount: 3 } });
	assert.equal(seeded.index.sessionTitles, undefined);

	const native = rewindConversationIndex(
		{ sessionForks: { kid: { parentId: 'old', native: true } } },
		'old',
		'new',
	);
	assert.equal(native.keepOldData, false);
});

test('describes each change the rewind dialog lists', async () => {
	const { describeAppliedChange } = await import('../src/obsidian/views/rewind-format.ts');
	assert.equal(describeAppliedChange({ action: 'Edit', target: 'Notes/A.md', add: 3, del: 1 }), 'Edit Notes/A.md (+3 −1)');
	assert.equal(describeAppliedChange({ action: 'Create', target: 'B.md' }), 'Create B.md');
});

test('summarizes history entries for the rewind dialog', async () => {
	const { summarizeHistoryEntry, describeAppliedChange } = await import('../src/obsidian/views/rewind-format.ts');
	const entry = (type, extra = {}) => ({
		changeSetId: 'c',
		appliedAt: 0,
		status: 'applied',
		operations: [{ type, path: 'A.md', ...extra }],
	});
	assert.equal(describeAppliedChange(summarizeHistoryEntry({ ...entry('append'), diffSummary: { added: 2, removed: 0 } })), 'Append to A.md (+2)');
	assert.equal(describeAppliedChange(summarizeHistoryEntry(entry('move', { newPath: 'B/A.md' }))), 'Move A.md → B/A.md');
	assert.equal(describeAppliedChange(summarizeHistoryEntry(entry('update-frontmatter'))), 'Update properties of A.md');
});

const change = (id, appliedAt, path, extra = {}) => ({
	changeSetId: id,
	appliedAt,
	status: 'applied',
	operations: [{ type: 'append', path }],
	snapshot: { changeSetId: id, createdAt: appliedAt, files: [] },
	...extra,
});
const idsOf = (entries, turns) => historyEntriesForTurns(entries, turns).map((entry) => entry.changeSetId);

test('a reopened turn gets back exactly the changes it made', () => {
	const turn = { sentAt: 10_000, loggedAt: 12_000, endedAt: 20_000, paths: ['A.md'] };
	const entries = [
		change('mine', 15_000, 'A.md', { turnStartedAt: 10_000 }),
		// Approved after the answer ended, and under its full path.
		change('mine-later', 900_000, 'Projects/B.md', { turnStartedAt: 10_000 }),
		// Another conversation changed the same note, during the turn and later on.
		change('parallel', 15_500, 'A.md', { turnStartedAt: 10_400 }),
		change('later', 500_000, 'A.md', { turnStartedAt: 499_000 }),
		change('undone', 15_000, 'A.md', { turnStartedAt: 10_000, status: 'undone' }),
		change('no-snapshot', 15_000, 'A.md', { turnStartedAt: 10_000, snapshot: undefined }),
	];
	assert.deepEqual(idsOf(entries, [turn]), ['mine', 'mine-later']);
});

test('a reopened turn Antidian did not save is matched by its start and its notes', () => {
	// The turn failed, so only agy knows it. The model wrote "Foo" for Projects/Foo.md.
	const turn = { loggedAt: 12_000, paths: ['Foo'] };
	const entries = [
		change('mine', 800_000, 'Projects/Foo.md', { turnStartedAt: 10_400 }),
		change('other-note', 13_000, 'Projects/MyFoo.md', { turnStartedAt: 10_400 }),
		change('other-turn', 800_000, 'Projects/Foo.md', { turnStartedAt: 700_000 }),
		change('older-version', 800_000, 'Projects/Foo.md'),
	];
	assert.deepEqual(idsOf(entries, [turn]), ['mine']);
});

test('a change recorded by an older version counts only while the turn ran', () => {
	const entries = [
		change('before', 8_900, 'A.md'),
		change('same-second', 9_500, 'A.md'),
		change('in-turn', 12_000, 'A.md'),
		change('other-note', 12_500, 'Z.md'),
		// The last turn of a conversation has no turn after it to end its time.
		change('days-later', 500_000_000, 'A.md'),
	];
	assert.deepEqual(idsOf(entries, [{ sentAt: 9_900, loggedAt: 10_000, endedAt: 20_000, paths: ['A.md'] }]), [
		'same-second',
		'in-turn',
	]);
	assert.deepEqual(idsOf(entries, [{ loggedAt: 10_000, paths: ['A.md'] }]), []);
	assert.deepEqual(idsOf(entries, [{ loggedAt: 10_000, endedAt: 20_000, paths: [] }]), []);
});

test('the notes a write call names are read from its arguments', () => {
	const call = { ServerName: 'antidian-vault', ToolName: 'move_note', Arguments: { path: 'A.md', newPath: 'B.md' } };
	assert.equal(toolNameOfCall('call_mcp_tool', call), 'move_note');
	assert.deepEqual(writePathsOfCall(call), ['A.md', 'B.md']);
	assert.deepEqual(writePathsOfCall({ path: 'C.md' }), ['C.md']);
	assert.equal(toolNameOfCall('append_note', {}), 'append_note');
});
