import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { AntigravityAcpClient, buildPromptBlocks } from '../src/core/models/antigravity-acp.ts';
import { isSteerRefusal } from '../src/core/models/steer.ts';
import { McpToolServer } from '../src/core/models/mcp-tool-server.ts';
import { ToolRegistry } from '../src/core/tools/index.ts';

/**
 * A fake `agy` that steers as the real one does (measured on agy 1.6): a
 * `session/prompt` sent while another runs ends the running one with
 * `end_turn` and gets every later update. While the running prompt waits on
 * the user (an `ask_question`), it refuses the new prompt.
 *
 * Prompt texts drive it: `slow` starts tool call `t1` and waits; `ask` asks a
 * question and waits for the answer; anything else answers at once.
 */
async function withClient(run) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antidian-steer-'));
	const bin = path.join(dir, 'fake-agy.mjs');
	const log = path.join(dir, 'log.jsonl');
	fs.writeFileSync(log, '');
	fs.writeFileSync(
		bin,
		`#!/usr/bin/env node
import * as fs from 'node:fs';
import * as readline from 'node:readline';
const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\\n');
const update = (u) => send({ method: 'session/update', params: { sessionId: 's1', update: u } });
const chunk = (text) => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
let active = null; // { id, waitingOnUser, tool }
const textOf = (params) => (params.prompt ?? []).filter((b) => b.type === 'text').map((b) => b.text).join('');
const finish = (id, stopReason = 'end_turn') => { send({ id, result: { stopReason } }); if (active?.id === id) active = null; };
readline.createInterface({ input: process.stdin }).on('line', (line) => {
	const msg = JSON.parse(line);
	const { id, method, params } = msg;
	if (method === 'session/prompt') fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(params.prompt) + '\\n');
	if (method === 'initialize') return send({ id, result: { agentCapabilities: {} } });
	if (method === 'session/new') return send({ id, result: { sessionId: 's1' } });
	if (method === 'session/cancel') { if (active) finish(active.id, 'cancelled'); return; }
	if (method === 'session/prompt') {
		const text = textOf(params);
		if (active?.waitingOnUser) {
			return send({ id, error: { code: -32603, message: "Can't add this prompt to session s1: the running prompt is waiting for a permission or question answer; answer it or send session/cancel, then send this prompt again" } });
		}
		if (active) {
			// Steer: the running prompt ends, the new one carries the turn on.
			const old = active;
			active = { id };
			send({ id: old.id, result: { stopReason: 'end_turn' } });
			if (old.tool) update({ sessionUpdate: 'tool_call_update', toolCallId: old.tool, name: 'search_web', status: 'completed', rawOutput: { ok: 1 } });
			if (text === 'slow') {
				active.tool = 't2';
				return update({ sessionUpdate: 'tool_call', toolCallId: 't2', name: 'search_web', args: {}, status: 'in_progress' });
			}
			chunk('after:' + text);
			return finish(id);
		}
		active = { id };
		if (text === 'slow') {
			chunk('before ');
			active.tool = 't1';
			return update({ sessionUpdate: 'tool_call', toolCallId: 't1', name: 'search_web', args: {}, status: 'in_progress' });
		}
		if (text === 'wrapped') {
			// agy calls an MCP tool it has no schema for through call_mcp_tool.
			for (const [tid, server] of [['w1', 'antidian-vault'], ['w2', 'excalidraw']]) {
				update({ sessionUpdate: 'tool_call', toolCallId: tid, name: 'call_mcp_tool', rawInput: { ServerName: server, ToolName: 'x', Arguments: {} }, status: 'in_progress' });
				update({ sessionUpdate: 'tool_call_update', toolCallId: tid, status: 'completed', rawOutput: { ok: tid } });
			}
			chunk('done');
			return finish(id);
		}
		if (text === 'ask') {
			active.waitingOnUser = true;
			return send({ id: 'q1', method: 'elicitation/create', params: { sessionId: 's1', toolCallId: 'call_q', mode: 'form', message: 'Q?', requestedSchema: { type: 'object', properties: { q1: { type: 'string', title: 'Color?' } } } } });
		}
		chunk('reply:' + text);
		return finish(id);
	}
	if (id === 'q1' && !method) {
		// Takes the answer in a little late, then stays running a little.
		const ask = active;
		return setTimeout(() => {
			ask.waitingOnUser = false;
			chunk('answered ');
			setTimeout(() => { if (active === ask) finish(ask.id); }, 30);
		}, 30);
	}
	if (id !== undefined && method) send({ id, result: {} });
});
`,
		{ mode: 0o755 },
	);
	const client = new AntigravityAcpClient({ cliPath: bin, cwd: dir, quotaFetcher: async () => null });
	const prompts = () =>
		fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
	try {
		await run(client, prompts);
	} finally {
		await client.destroy();
		fs.rmSync(dir, { recursive: true, force: true });
	}
}

const waitFor = async (cond, ms = 2000) => {
	const end = Date.now() + ms;
	while (!cond()) {
		if (Date.now() > end) throw new Error('timed out');
		await new Promise((r) => setTimeout(r, 5));
	}
};

test('recognizes agy refusing a steer', () => {
	assert.equal(
		isSteerRefusal(new Error("Can't add this prompt to session abc: the running prompt is waiting for a permission or question answer")),
		true,
	);
	assert.equal(isSteerRefusal(new Error('Authentication required')), false);
	assert.equal(isSteerRefusal(undefined), false);
});

test('builds prompt blocks: context, text, then attachments of every kind', () => {
	assert.deepEqual(buildPromptBlocks('hi', [{ type: 'image', data: 'data:image/jpeg;base64,QUJD' }], 'ctx'), [
		{ type: 'resource', resource: { uri: 'file:///antidian/obsidian-context.md', mimeType: 'text/markdown', text: 'ctx' } },
		{ type: 'text', text: 'hi' },
		{ type: 'image', mimeType: 'image/jpeg', data: 'QUJD' },
	]);
	const data = 'data:x/y;base64,QUJD';
	assert.deepEqual(
		buildPromptBlocks('', [
			{ type: 'audio', mimeType: 'audio/wav', data },
			{ type: 'video', mimeType: 'video/mp4', data },
			{ type: 'pdf', mimeType: 'application/pdf', name: 'My paper.pdf', data },
			{ type: 'pdf', mimeType: 'application/pdf', name: 'gone.pdf' },
		]),
		[
			{ type: 'audio', mimeType: 'audio/wav', data: 'QUJD' },
			{ type: 'resource', resource: { uri: 'attachment:///video', mimeType: 'video/mp4', blob: 'QUJD' } },
			{ type: 'resource', resource: { uri: 'attachment:///My%20paper.pdf', mimeType: 'application/pdf', blob: 'QUJD' } },
		],
	);
	assert.deepEqual(buildPromptBlocks('', undefined, undefined), []);
});

test('a prompt sent into a running turn steers it', async () => {
	await withClient(async (client, prompts) => {
		const first = { answer: [], toolStarts: [], toolEnds: [] };
		const firstRun = client.prompt('slow', undefined, {
			onAnswerDelta: (t) => first.answer.push(t),
			onToolStart: (name, _args, callId) => first.toolStarts.push(`${name}:${callId}`),
			onToolEnd: (name, _out, callId) => first.toolEnds.push(`${name}:${callId}`),
		});
		// The tool call comes after the text, and only then belongs to the first prompt.
		await waitFor(() => client.canSteer() && first.toolStarts.length > 0);

		const second = { answer: [], toolEnds: [] };
		const secondRun = client.prompt(
			'change of plan',
			undefined,
			{
				onAnswerDelta: (t) => second.answer.push(t),
				onToolEnd: (name, _out, callId) => second.toolEnds.push(`${name}:${callId}`),
			},
			undefined,
			'Active note: A.md',
		);

		const firstResult = await firstRun;
		assert.equal(firstResult.stopReason, 'steered');
		assert.equal(firstResult.answer, 'before');

		const secondResult = await secondRun;
		assert.equal(secondResult.stopReason, 'end_turn');
		assert.equal(secondResult.answer, 'after:change of plan');
		// The tool call the first prompt started still ends in its turn.
		assert.deepEqual(first.toolEnds, ['search_web:t1']);
		assert.deepEqual(second.toolEnds, []);
		assert.deepEqual(second.answer, ['after:change of plan']);
		// The steer carries its Obsidian context like any prompt.
		assert.equal(prompts()[1][0].type, 'resource');
		assert.equal(client.canSteer(), false, 'nothing runs any more');

		// The session takes ordinary prompts afterwards.
		assert.equal((await client.prompt('hi')).answer, 'reply:hi');
	});
});

test('cannot steer while the turn waits on the user; the message is sent after it', async () => {
	await withClient(async (client, prompts) => {
		let answer;
		const asked = new Promise((resolve) => {
			answer = resolve;
		});
		let questionShown = false;
		const firstRun = client.prompt('ask', undefined, {
			onElicitation: async () => {
				questionShown = true;
				await asked;
				return { action: 'accept', content: { q1: 'red' } };
			},
		});
		await waitFor(() => questionShown);
		assert.equal(client.canSteer(), false);

		// Sent anyway (a race with the question): it waits for the turn, it does not fail.
		const secondRun = client.prompt('later');
		await new Promise((r) => setTimeout(r, 30));
		assert.equal(prompts().length, 1, 'held back while the question is open');
		answer();

		const firstResult = await firstRun;
		assert.equal(firstResult.stopReason, 'end_turn');
		assert.equal(firstResult.answer, 'answered');
		assert.equal((await secondRun).answer, 'reply:later');
	});
});

test('a steer agy refuses is sent once the running turn ends', async () => {
	await withClient(async (client, prompts) => {
		let answer;
		const asked = new Promise((resolve) => {
			answer = resolve;
		});
		let questionShown = false;
		const firstRun = client.prompt('ask', undefined, {
			onElicitation: async () => {
				questionShown = true;
				await asked;
				return { action: 'accept', content: {} };
			},
		});
		await waitFor(() => questionShown);
		// Answered, but agy has not taken the answer in yet: it refuses the steer.
		answer();
		await waitFor(() => client.canSteer());
		const secondRun = client.prompt('later');
		const [firstResult, secondResult] = await Promise.all([firstRun, secondRun]);
		assert.equal(firstResult.stopReason, 'end_turn');
		assert.equal(firstResult.answer, 'answered');
		assert.equal(secondResult.answer, 'reply:later');
		const texts = prompts().map((blocks) => blocks.find((b) => b.type === 'text')?.text);
		assert.deepEqual(texts, ['ask', 'later', 'later'], 'refused once, then sent after the turn');
	});
});

test('Stop after a steer stops the turn the steer carries on', async () => {
	await withClient(async (client) => {
		const firstRun = client.prompt('slow');
		await waitFor(() => client.canSteer());
		// This fake keeps a steered `slow` running: steer with another `slow`.
		const secondRun = client.prompt('slow');
		assert.equal((await firstRun).stopReason, 'steered');
		await new Promise((r) => setTimeout(r, 20));
		client.cancel();
		const secondResult = await secondRun;
		assert.equal(secondResult.stopReason, 'cancelled');
		assert.equal(client.canSteer(), false);
	});
});

test('a vault tool call ends in the turn it started in', async () => {
	const server = new McpToolServer(new ToolRegistry());
	const ctxA = { permissionMode: 'ask' };
	const ctxB = { permissionMode: 'ask' };
	server.setTurnContext(ctxA, {});
	server.setTurnContext(ctxB, {});
	// The steered turn ends after the steer set its own context: it must not clear it.
	server.clearTurnContext(ctxA);
	assert.equal(server.isPlanMode(), false);
	assert.equal(server['activeTurnContext'], ctxB);
	server.clearTurnContext(ctxB);
	assert.equal(server['activeTurnContext'], undefined);
});

test("agy's call_mcp_tool wrapper around a vault tool is not shown twice", async () => {
	await withClient(async (client) => {
		const seen = [];
		await client.prompt('wrapped', undefined, {
			onToolStart: (name, _args, callId) => seen.push(`start:${name}:${callId}`),
			onToolEnd: (name, _out, callId) => seen.push(`end:${name}:${callId}`),
		});
		// The vault server reports its own call; another server's call is shown here.
		assert.deepEqual(seen, ['start:call_mcp_tool:w2', 'end:call_mcp_tool:w2']);
	});
});
