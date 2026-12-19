import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Agent } from '../src/core/agent/index.ts';
import { McpToolServer } from '../src/core/models/mcp-tool-server.ts';
import { FileToolResult, ToolRegistry } from '../src/core/tools/index.ts';
import {
	base64Bytes,
	builtinResultText,
	describeToolTarget,
	formatSentRecordMarkdown,
	summarizeSent,
	TurnSentRecorder,
} from '../src/core/sessions/sent-to-model.ts';

test('base64Bytes counts decoded bytes without decoding', () => {
	assert.equal(base64Bytes(Buffer.from('hello').toString('base64')), 5);
	assert.equal(base64Bytes(Buffer.from('hell').toString('base64')), 4);
	assert.equal(base64Bytes(Buffer.from('hel').toString('base64')), 3);
	assert.equal(base64Bytes(''), 0);
});

test('TurnSentRecorder keeps the prompt, context, attachments, and tool results', () => {
	const rec = new TurnSentRecorder('Summarize this', [
		{ type: 'image', mimeType: 'image/png', data: Buffer.from('12345678').toString('base64'), uri: '/tmp/x/shot.png' },
	]);
	rec.setContext('   ');
	assert.equal(rec.snapshot().contextText, undefined, 'blank context counts as nothing new');
	rec.setContext('[Current Active Note: [[A]] (path: A.md)]');
	rec.addToolResult({ toolName: 'read_note', source: 'vault', args: { path: 'A.md' }, text: '{"content":"hi"}', files: [] });
	rec.addToolResult({
		toolName: 'read_note',
		source: 'vault',
		args: { path: 'Scan.pdf' },
		text: '{}',
		files: [{ name: 'Scan.pdf', mimeType: 'application/pdf', bytes: 2048 }],
	});

	const record = rec.snapshot();
	assert.deepEqual(record.media, [{ name: 'shot.png', mimeType: 'image/png', bytes: 8 }]);
	assert.deepEqual(summarizeSent(record), {
		messageChars: 14,
		contextChars: record.contextText.length,
		toolChars: 18,
		toolCount: 2,
		fileCount: 2,
		fileBytes: 2056,
	});

	// Snapshots are copies: later results don't change an opened inspector.
	rec.addToolResult({ toolName: 'search_web', source: 'builtin', text: 'x', files: [] });
	assert.equal(record.tools.length, 2);
});

test('formatSentRecordMarkdown fences text that itself has code fences', () => {
	const md = formatSentRecordMarkdown({
		userText: 'Fix:\n```js\nx\n```',
		media: [],
		tools: [{ toolName: 'search_web', source: 'builtin', args: { query: 'obsidian' }, text: 'results', files: [] }],
	});
	assert.match(md, /````\nFix:\n```js\nx\n```\n````/);
	assert.match(md, /Nothing new this turn\./);
	assert.match(md, /### search_web · obsidian \(built-in tool, as agy reported it\)/);
});

test('describeToolTarget and builtinResultText', () => {
	assert.equal(describeToolTarget({ path: ' Notes/A.md ', query: 'x' }), 'Notes/A.md');
	assert.equal(describeToolTarget({ query: 'tasks' }), 'tasks');
	assert.equal(describeToolTarget({ limit: 3 }), undefined);
	assert.equal(builtinResultText('plain'), 'plain');
	assert.equal(builtinResultText({ a: 1 }), '{\n  "a": 1\n}');
	assert.equal(builtinResultText(undefined), '');
});

function callTool(info, name) {
	return new Promise((resolve, reject) => {
		const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { path: 'A.md' } } });
		const req = http.request(
			info.url,
			{ method: 'POST', headers: { Authorization: `Bearer ${info.token}`, 'Content-Type': 'application/json' } },
			(res) => {
				let data = '';
				res.on('data', (chunk) => (data += chunk.toString()));
				res.on('end', () => resolve(JSON.parse(data).result.content));
			},
		);
		req.on('error', reject);
		req.end(body);
	});
}

test('McpToolServer reports the exact text it sent, with review notes and file sizes', async () => {
	const registry = new ToolRegistry();
	registry.register({
		name: 'read_stub',
		description: 'Reads',
		schema: { type: 'object', properties: {} },
		execute: async () => ({ content: 'hello', _diff: 'ui only' }),
	});
	registry.register({
		name: 'read_file_stub',
		description: 'Reads a file',
		schema: { type: 'object', properties: {} },
		execute: async () =>
			new FileToolResult({ path: 'Scan.pdf' }, { path: 'Scan.pdf', mimeType: 'application/pdf', data: Buffer.from('pdfdata').toString('base64') }),
	});
	const server = new McpToolServer(registry);
	const info = await server.start();
	const ends = [];
	const notes = ['Decisions on earlier changes:\n- applied.'];
	try {
		server.setTurnContext(
			{ permissionMode: 'ask', takeReviewNotes: () => notes.shift() },
			{ onToolEnd: (event) => ends.push(event) },
		);
		const blocks = await callTool(info, 'read_stub');
		assert.equal(ends[0].sentText, `${blocks[0].text}\n\n${blocks[1].text}`);
		assert.doesNotMatch(ends[0].sentText, /ui only/, 'UI-only fields never reach the model');
		assert.deepEqual(ends[0].sentFiles, []);

		await callTool(info, 'read_file_stub');
		assert.equal(ends[1].sentText, '{"path":"Scan.pdf"}');
		assert.deepEqual(ends[1].sentFiles, [{ name: 'Scan.pdf', mimeType: 'application/pdf', bytes: 7 }]);
	} finally {
		await server.stop();
	}
});

test('Agent.run reports the attached context and every tool result the model got', async () => {
	let serverCallbacks;
	const fakeProvider = {
		getMcpToolServer: () => ({
			setTurnContext(_ctx, callbacks) {
				serverCallbacks = callbacks;
			},
			clearTurnContext() {},
		}),
		cancel() {},
		async resetSession() {},
		async runTurn(_text, _media, callbacks) {
			serverCallbacks.onToolStart({ callId: 'mcp-1', toolName: 'read_note', toolArgs: { path: 'A.md' } });
			serverCallbacks.onToolEnd({
				callId: 'mcp-1',
				toolName: 'read_note',
				toolArgs: { path: 'A.md' },
				toolOutput: { content: 'hi' },
				sentText: '{"content":"hi"}',
				sentFiles: [],
			});
			callbacks.onToolStart('search_web', { query: 'q' }, '7');
			callbacks.onToolEnd('search_web', { results: ['r'] }, '7');
			return { answer: 'ok', stopReason: 'end_turn' };
		},
	};
	const agent = new Agent({ provider: fakeProvider });
	const steps = [];
	await agent.run('hello', { activeFile: 'A.md' }, [], (s) => steps.push(s));

	const context = steps.find((s) => s.type === 'context_sent');
	assert.match(context.text, /Current Active Note: \[\[A\]\]/);

	const sent = steps.filter((s) => s.type === 'tool_result_sent').map((s) => s.result);
	assert.deepEqual(sent[0], {
		callId: 'mcp-1',
		toolName: 'read_note',
		source: 'vault',
		args: { path: 'A.md' },
		text: '{"content":"hi"}',
		files: [],
	});
	assert.equal(sent[1].source, 'builtin');
	assert.equal(sent[1].callId, 'acp-7');
	assert.match(sent[1].text, /"results"/);
});

test("agy's call_mcp_tool to the vault server is not listed twice; to another server it is", async () => {
	let serverCallbacks;
	const fakeProvider = {
		getMcpToolServer: () => ({
			setTurnContext(_ctx, callbacks) {
				serverCallbacks = callbacks;
			},
			clearTurnContext() {},
		}),
		cancel() {},
		async resetSession() {},
		async runTurn(_text, _media, callbacks) {
			// agy wraps the vault call in its built-in call_mcp_tool…
			callbacks.onToolStart('call_mcp_tool', { ServerName: 'antidian-vault', ToolName: 'read_note' }, '1');
			serverCallbacks.onToolStart({ callId: 'mcp-1', toolName: 'read_note', toolArgs: { path: 'A.md' } });
			serverCallbacks.onToolEnd({ callId: 'mcp-1', toolName: 'read_note', toolArgs: { path: 'A.md' }, toolOutput: {}, sentText: '{}', sentFiles: [] });
			callbacks.onToolEnd('call_mcp_tool', { same: 'result' }, '1');
			// …and the same wrapper for another server's tool.
			callbacks.onToolStart('call_mcp_tool', { ServerName: 'excalidraw', ToolName: 'get_scene' }, '2');
			callbacks.onToolEnd('call_mcp_tool', { scene: 1 }, '2');
			return { answer: 'ok', stopReason: 'end_turn' };
		},
	};
	const agent = new Agent({ provider: fakeProvider });
	const steps = [];
	await agent.run('hi', undefined, [], (s) => steps.push(s));
	const sent = steps.filter((s) => s.type === 'tool_result_sent').map((s) => s.result);
	assert.deepEqual(
		sent.map((r) => [r.source, r.toolName, describeToolTarget(r.args)]),
		[
			['vault', 'read_note', 'A.md'],
			['builtin', 'call_mcp_tool', 'excalidraw/get_scene'],
		],
	);
});
