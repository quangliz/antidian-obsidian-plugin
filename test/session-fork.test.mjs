import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { AntigravityAcpClient } from '../src/core/models/antigravity-acp.ts';
import { nativeForkDividerIndex } from '../src/core/sessions/trace.ts';

/** A fake `agy` that advertises `session/fork` unless `noFork` is set, logging session requests. */
async function withClient(run, { noFork = false, failFork = false, guardWorkspace } = {}) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antidian-fork-'));
	const bin = path.join(dir, 'fake-agy.mjs');
	const log = path.join(dir, 'log.jsonl');
	fs.writeFileSync(log, '');
	fs.writeFileSync(
		bin,
		`#!/usr/bin/env node
import * as fs from 'node:fs';
import * as readline from 'node:readline';
const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\\n');
let n = 0;
readline.createInterface({ input: process.stdin }).on('line', (line) => {
	const { id, method, params } = JSON.parse(line);
	if (method?.startsWith('session/')) fs.appendFileSync(${JSON.stringify(log)}, method.slice(8) + ' ' + (params?.sessionId ?? '') + '\\n');
	if (method === 'initialize') {
		return send({ id, result: { agentCapabilities: { sessionCapabilities: ${noFork ? '{}' : '{ fork: {} }'} } } });
	}
	if (method === 'session/new') return send({ id, result: { sessionId: 'parent' } });
	if (method === 'session/fork') {
		if (${failFork}) return send({ id, error: { code: -32603, message: 'fork failed' } });
		return send({ id, result: { sessionId: 'child-' + ++n } });
	}
	if (method === 'session/prompt') return send({ id, result: { stopReason: 'end_turn' } });
	if (id !== undefined) send({ id, result: {} });
});
`,
		{ mode: 0o755 },
	);
	const client = new AntigravityAcpClient({ cliPath: bin, cwd: dir, quotaFetcher: async () => null, guardWorkspace });
	const requests = () => fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean);
	try {
		await run(client, requests);
	} finally {
		await client.destroy();
		fs.rmSync(dir, { recursive: true, force: true });
	}
}

test('forks the open session with session/fork and continues in the fork', async () => {
	await withClient(async (client, requests) => {
		assert.equal(await client.forkCurrentSession(), false, 'nothing to fork before a session exists');
		await client.prompt('hi');
		assert.equal(await client.forkCurrentSession(), true);
		assert.equal(client.getSessionId(), 'child-1');
		await client.prompt('next');
		await new Promise((r) => setTimeout(r, 50));
		assert.deepEqual(requests(), [
			'new ',
			'prompt parent',
			'fork parent',
			'close parent',
			'prompt child-1',
		]);
	});
});

test('falls back when the CLI cannot fork', async () => {
	await withClient(async (client) => {
		await client.prompt('hi');
		assert.equal(await client.forkCurrentSession(), false);
		assert.equal(client.getSessionId(), 'parent');
	}, { noFork: true });
	await withClient(async (client) => {
		await client.prompt('hi');
		assert.equal(await client.forkCurrentSession(), false);
		assert.equal(client.getSessionId(), 'parent');
	}, { failFork: true });
});

test('a refused trust check stops the fork instead of falling back', async () => {
	let allow = true;
	await withClient(async (client, requests) => {
		await client.prompt('hi');
		allow = false;
		await assert.rejects(client.forkCurrentSession(), /not trusted/);
		assert.ok(!requests().some((r) => r.startsWith('fork')));
	}, {
		guardWorkspace: async () => {
			if (!allow) throw new Error('not trusted');
		},
	});
});

test('places the divider of a native fork after the parent turns', () => {
	const msgs = [
		{ role: 'user', text: 'p1' },
		{ role: 'assistant', text: 'a1' },
		{ role: 'user', text: 'p2' },
		{ role: 'assistant', text: 'a2' },
		{ role: 'user', text: 'c1' },
		{ role: 'assistant', text: 'a3' },
	];
	assert.equal(nativeForkDividerIndex(msgs, 2), 4);
	assert.equal(nativeForkDividerIndex(msgs, 3), undefined);
	assert.equal(nativeForkDividerIndex(msgs, 0), undefined);
	assert.equal(nativeForkDividerIndex(msgs, undefined), undefined);
});

test('the workspace guard also runs before each prompt of an existing session', async () => {
	let allow = true;
	let calls = 0;
	await withClient(async (client, requests) => {
		await client.prompt('first');
		const before = calls;
		allow = false;
		await assert.rejects(client.prompt('second'), /not trusted/);
		assert.ok(calls > before);
		assert.equal(requests().filter((r) => r.startsWith('prompt')).length, 1);
		allow = true;
		await client.prompt('third');
		assert.equal(requests().filter((r) => r.startsWith('prompt')).length, 2);
	}, {
		guardWorkspace: async () => {
			calls++;
			if (!allow) throw new Error('not trusted');
		},
	});
});
