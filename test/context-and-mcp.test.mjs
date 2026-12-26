import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import * as http from 'node:http';
import { ContextCompiler, isUsageCommand } from '../src/core/context/compiler.ts';
import { parseAvailableCommands } from '../src/core/models/antigravity-acp.ts';
import { loadedSkillName } from '../src/core/skills/index.ts';
import {
	ToolRegistry,
	createCreateNoteTool,
	createGetVaultOverviewTool,
	createInspectLinksTool,
} from '../src/core/tools/index.ts';
import { ChangeStagingManager } from '../src/core/transactions/index.ts';
import { McpToolServer } from '../src/core/models/mcp-tool-server.ts';
import { Agent } from '../src/core/agent/index.ts';

test('ContextCompiler deduplicates active note across turns', async () => {
	const compiler = new ContextCompiler({
		vaultService: {
			async getNoteOutline(path) {
				return {
					path,
					headings: [{ heading: 'Overview', level: 2, line: 3 }],
					tags: ['#ai'],
					outgoingLinks: [],
					backlinks: ['Index.md'],
					charCount: 120,
				};
			},
		},
	});

	const turn1 = await compiler.compile(
		'Summarize this note',
		{ activeFile: 'Research/LLM.md' },
		'ask',
	);
	assert.match(turn1.context, /Current Active Note: \[\[LLM\]\]/);
	assert.match(turn1.context, /## Overview/);
	assert.equal(turn1.contextRefs.length, 1);

	// Second turn with identical active note should not duplicate active note
	const turn2 = await compiler.compile(
		'Now list action items',
		{ activeFile: 'Research/LLM.md' },
		'ask',
	);
	assert.equal(turn2.context, undefined);

	// Plan mode adds read-only notice
	const turn3 = await compiler.compile(
		'Propose edits',
		{ activeFile: 'Research/LLM.md' },
		'plan',
	);
	assert.match(turn3.context, /Mode: Plan \(read-only\)/);

	// Reset restores first-turn injection
	compiler.reset();
	const turn4 = await compiler.compile(
		'Fresh session',
		{ activeFile: 'Research/LLM.md' },
		'ask',
	);
	assert.match(turn4.context, /Current Active Note/);
});

test('ContextCompiler sends no context with /compact, then re-sends the active note', async () => {
	const compiler = new ContextCompiler();
	await compiler.compile('hi', { activeFile: 'A.md' });
	const compact = await compiler.compile('/compact', { activeFile: 'A.md' }, 'plan');
	assert.deepEqual(compact, { contextRefs: [] });
	const next = await compiler.compile('next', { activeFile: 'A.md' });
	assert.match(next.context, /Current Active Note: \[\[A\]\]/);
});

test('ContextCompiler sends nothing with /usage and keeps the context for the next prompt', async () => {
	const compiler = new ContextCompiler();
	const usage = await compiler.compile('/usage', { activeFile: 'A.md', selection: 'pick' }, 'plan');
	assert.deepEqual(usage, { contextRefs: [] });
	const next = await compiler.compile('next', { activeFile: 'A.md', selection: 'pick' }, 'plan');
	assert.match(next.context, /Current Active Note: \[\[A\]\]/);
	assert.match(next.context, /Selected Text in Editor:\npick/);
	assert.match(next.context, /Mode: Plan/);
});

test('isUsageCommand matches only the bare /usage the CLI answers itself', () => {
	for (const text of ['/usage', ' /usage\n', '/USAGE']) assert.equal(isUsageCommand(text), true, text);
	for (const text of ['/usage now', 'usage', '/usages', 'show /usage']) assert.equal(isUsageCommand(text), false, text);
});

test('parseAvailableCommands validates entries and hides commands Antidian cannot run', () => {
	assert.deepEqual(
		parseAvailableCommands([
			{ name: 'compact', description: 'Compact\n  now' },
			{ name: 'my-skill' },
			{ name: 'swarm', description: 'Run a swarm' },
			{ name: 'bad name' },
			{ name: 42 },
			null,
		]),
		[
			{ name: 'compact', description: 'Compact now' },
			{ name: 'my-skill', description: '' },
		],
	);
	assert.deepEqual(parseAvailableCommands({ nope: true }), []);
});

test('loadedSkillName recognizes native skill reads and older load_skill calls', () => {
	assert.equal(loadedSkillName('read_file', { Path: '/v/.agents/skills/daily/SKILL.md' }), 'daily');
	assert.equal(loadedSkillName('read_file', { Path: 'C:\\v\\.agents\\skills\\daily\\SKILL.md' }), 'daily');
	assert.equal(loadedSkillName('read_file', { Path: '/v/note.md' }), undefined);
	assert.equal(loadedSkillName('load_skill', { name: 'daily' }), 'daily');
	assert.equal(loadedSkillName('read_note', undefined), undefined);
});

test('McpToolServer blocks mutating tools in plan mode and allows read tools', async () => {
	const staging = new ChangeStagingManager();
	staging.startTurn();
	const registry = new ToolRegistry();
	registry.register(createCreateNoteTool(staging));
	registry.register(
		createInspectLinksTool({
			isPathWithinVault: (p) => !p.includes('..') && !p.startsWith('/'),
			async inspectLinks(params) {
				if (params.view === 'orphans') {
					return {
						mode: 'vault',
						view: 'orphans',
						totalOrphans: 1,
						notes: ['Lonely.md'],
					};
				}
				return {
					mode: 'note',
					path: params.path ?? '',
					outgoing: [],
					unresolved: [],
					embeds: [],
					backlinks: [],
					totalBacklinks: 0,
				};
			},
		}),
	);
	registry.register(
		createGetVaultOverviewTool({
			isPathWithinVault: (p) => !p.includes('..') && !p.startsWith('/'),
			async getVaultOverview(params) {
				return {
					...(params?.folder ? { folder: params.folder } : {}),
					totalNotes: 2,
					rootNotes: 1,
					sections: params?.sections ?? ['folders', 'tags', 'properties'],
					folders: {
						depth: params?.depth ?? 2,
						totalFolders: 1,
						items: [
							{
								path: 'Projects',
								depth: 1,
								directNotes: 1,
								recursiveNotes: 1,
								subfolderCount: 0,
							},
						],
					},
				};
			},
		}),
	);
	registry.register({
		name: 'read_stub',
		description: 'Reads',
		schema: { type: 'object', properties: {} },
		execute: async () => ({ ok: true }),
	});

	const server = new McpToolServer(registry);
	const info = await server.start();

	try {
		server.setTurnContext({ permissionMode: 'plan' });

		const callTool = (name, args) =>
			new Promise((resolve, reject) => {
				const body = JSON.stringify({
					jsonrpc: '2.0',
					id: 1,
					method: 'tools/call',
					params: { name, arguments: args },
				});
				const req = http.request(
					info.url,
					{
						method: 'POST',
						headers: {
							Authorization: `Bearer ${info.token}`,
							'Content-Type': 'application/json',
							'Content-Length': Buffer.byteLength(body),
						},
					},
					(res) => {
						let data = '';
						res.on('data', (chunk) => {
							data += chunk.toString();
						});
						res.on('end', () => {
							try {
								const json = JSON.parse(data);
								resolve(JSON.parse(json.result.content[0].text));
							} catch (err) {
								reject(err);
							}
						});
					},
				);
				req.on('error', reject);
				req.write(body);
				req.end();
			});

		const blocked = await callTool('create_note', {
			path: 'Blocked.md',
			content: 'nope',
		});
		assert.equal(blocked.staged, false);
		assert.equal(blocked.blockedByPlanMode, true);
		assert.equal(staging.getActive()?.operations.length, 0);

		assert.deepEqual(await callTool('read_stub', {}), { ok: true });
		assert.deepEqual(await callTool('inspect_links', { view: 'orphans' }), {
			mode: 'vault',
			view: 'orphans',
			totalOrphans: 1,
			notes: ['Lonely.md'],
		});
		const badLinks = await callTool('inspect_links', { path: '../outside.md' });
		assert.match(badLinks.error, /must stay within the vault/);

		const overview = await callTool('get_vault_overview', {
			sections: ['folders'],
		});
		assert.equal(overview.totalNotes, 2);
		assert.equal(overview.folders.items[0].path, 'Projects');
		const badOverview = await callTool('get_vault_overview', {
			folder: '../outside',
		});
		assert.match(badOverview.error, /must stay within the vault/);

		// Aborted turn signal short-circuits tool execution
		const abortController = new AbortController();
		abortController.abort();
		server.setTurnContext({
			permissionMode: 'auto',
			signal: abortController.signal,
		});
		const cancelled = await callTool('create_note', {
			path: 'Cancelled.md',
			content: 'nope',
		});
		assert.equal(cancelled.cancelled, true);
		assert.equal(staging.getActive()?.operations.length, 0);
		// Missing or invalid Bearer token returns 401
		const unauthStatus = await new Promise((resolve, reject) => {
			const req = http.request(
				info.url,
				{
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						Authorization: 'Bearer wrong-token',
					},
				},
				(res) => {
					res.resume();
					res.on('end', () => resolve(res.statusCode));
				},
			);
			req.on('error', reject);
			req.end('{}');
		});
		assert.equal(unauthStatus, 401);
	} finally {
		await server.stop();
	}
});

test('McpToolServer appends review notes to the next tool result', async () => {
	const registry = new ToolRegistry();
	registry.register({
		name: 'read_stub',
		description: 'Reads',
		schema: { type: 'object', properties: {} },
		execute: async () => ({ ok: true }),
	});
	const server = new McpToolServer(registry);
	const info = await server.start();
	const notes = ['Decisions on earlier changes:\n- `edit_note` on `A.md`: approved and applied.'];

	try {
		server.setTurnContext({ permissionMode: 'ask', takeReviewNotes: () => notes.shift() });
		const callStub = () =>
			new Promise((resolve, reject) => {
				const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'read_stub', arguments: {} } });
				const req = http.request(
					info.url,
					{ method: 'POST', headers: { Authorization: `Bearer ${info.token}`, 'Content-Type': 'application/json' } },
					(res) => {
						let data = '';
						res.on('data', (chunk) => {
							data += chunk.toString();
						});
						res.on('end', () => resolve(JSON.parse(data).result.content.map((block) => block.text)));
					},
				);
				req.on('error', reject);
				req.end(body);
			});

		const first = await callStub();
		assert.deepEqual(JSON.parse(first[0]), { ok: true });
		assert.match(first[1], /approved and applied/);
		assert.equal((await callStub()).length, 1, 'no note once reported');
	} finally {
		await server.stop();
	}
});

test('Agent.cancel aborts active turn, forwards cancel to provider, and preserves partial answer', async () => {
	let providerCancelled = false;
	let signalAborted = false;
	let markTurnStarted;
	const turnStarted = new Promise((resolve) => {
		markTurnStarted = resolve;
	});
	const steps = [];

	const fakeProvider = {
		getMcpToolServer: () => undefined,
		cancel() {
			providerCancelled = true;
		},
		async resetSession() {},
		runTurn(_prompt, _media, callbacks, signal) {
			return new Promise((resolve) => {
				callbacks?.onAnswerDelta?.('Partial answer');
				signal?.addEventListener('abort', () => {
					signalAborted = true;
					resolve({ answer: 'Partial answer', stopReason: 'cancelled' });
				});
				markTurnStarted();
			});
		},
	};

	const agent = new Agent({ provider: fakeProvider });
	const runPromise = agent.run('Write a long essay', undefined, [], (evt) => {
		steps.push(evt);
	});

	await turnStarted;
	agent.cancel();

	const result = await runPromise;
	assert.equal(providerCancelled, true);
	assert.equal(signalAborted, true);
	assert.equal(result.cancelled, true);
	assert.equal(result.answer, 'Partial answer');
	assert.ok(steps.some((s) => s.type === 'cancelled'));
	assert.equal(
		steps.some((s) => s.type === 'error'),
		false,
	);
	assert.equal(result.updatedHistory[result.updatedHistory.length - 1]?.text, 'Partial answer');
});

test('Agent keeps read times across turns of a session, so a later edit is still checked for changes', async () => {
	let turnContext;
	const turns = [];
	const fakeProvider = {
		getMcpToolServer: () => ({
			setTurnContext(ctx) {
				turnContext = ctx;
			},
			clearTurnContext() {},
		}),
		cancel() {},
		async resetSession() {},
		async runTurn() {
			turns.push(turnContext);
			return { answer: 'ok', stopReason: 'end_turn' };
		},
	};
	const agent = new Agent({ provider: fakeProvider });

	await agent.run('read it');
	turns[0].recordReadMtime('Note.md', 1000);
	await agent.run('now rewrite it');
	assert.equal(turns[1].getReadMtime('Note.md'), 1000);

	await agent.resetSession();
	await agent.run('new conversation');
	assert.equal(turns[2].getReadMtime('Note.md'), undefined);
});

test('Agent forgets review decisions at once on reset, and a run sent meanwhile waits for the new session', async () => {
	let finishReset;
	const order = [];
	const fakeProvider = {
		getMcpToolServer: () => ({ setTurnContext() {}, clearTurnContext() {} }),
		cancel() {},
		resetSession() {
			order.push('reset started');
			return new Promise((resolve) => {
				finishReset = () => {
					order.push('reset done');
					resolve();
				};
			});
		},
		async runTurn() {
			order.push('turn');
			return { answer: 'ok', stopReason: 'end_turn' };
		},
	};
	let forgotten = 0;
	const gate = { forgetDecisions: () => forgotten++, takeReviewNotes: () => '' };
	const agent = new Agent({ provider: fakeProvider, mutationGate: gate });

	// Fire and forget, as the view's "new conversation" does.
	void agent.resetSession();
	assert.equal(forgotten, 1, 'decisions are dropped before the CLI session resets');
	const run = agent.run('first prompt of the new conversation');
	await new Promise((r) => setTimeout(r, 10));
	assert.deepEqual(order, ['reset started'], 'the turn waits for the reset');
	finishReset();
	await run;
	assert.deepEqual(order, ['reset started', 'reset done', 'turn']);
});

test('McpToolServer keeps letters whose bytes arrive in two chunks', async () => {
	const registry = new ToolRegistry();
	let received;
	registry.register({
		name: 'echo',
		description: '',
		schema: {},
		execute: async (input) => {
			received = input.content;
			return 'ok';
		},
	});
	const server = new McpToolServer(registry);
	const { url, token } = await server.start();
	try {
		const content = 'Ngày tạo: đã xong 今天 🎉';
		const body = Buffer.from(
			JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'echo', arguments: { content } } }),
		);
		await new Promise((resolve, reject) => {
			const req = http.request(
				url,
				{ method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' } },
				(res) => res.resume().on('end', resolve),
			);
			req.on('error', reject);
			req.setNoDelay(true);
			// One byte at a time around the text, so every letter is split somewhere.
			let i = 0;
			const send = () => {
				if (i >= body.length) return req.end();
				const size = i < body.length - 80 ? body.length - 80 - i : 1;
				req.write(body.subarray(i, i + size), () => setTimeout(send, 1));
				i += size;
			};
			send();
		});
		assert.equal(received, content);
	} finally {
		await server.stop();
	}
});

test('Agent: switching the permission mode during a turn counts for its next tool call', async () => {
	let turnContext;
	let mode = 'auto';
	const reviews = [];
	const agent = new Agent({
		mutationGate: {
			takeReviewNotes: () => undefined,
			forgetDecisions() {},
			review: async (_call, opts) => reviews.push([opts.mode, opts.confirmRisky]),
		},
		provider: {
			getMcpToolServer: () => ({
				setTurnContext(ctx) {
					turnContext = ctx;
				},
				clearTurnContext() {},
			}),
			cancel() {},
			async runTurn() {
				await turnContext.reviewMutation({});
				mode = 'ask';
				assert.equal(turnContext.permissionMode, 'ask');
				await turnContext.reviewMutation({});
				mode = 'plan';
				assert.equal(turnContext.permissionMode, 'plan');
				mode = 'auto';
				await turnContext.reviewMutation({});
				return { answer: 'ok', stopReason: 'end_turn' };
			},
		},
	});
	await agent.run('go', undefined, [], undefined, undefined, undefined, 'auto', undefined, undefined, undefined, undefined, {
		getPermissionMode: () => mode,
		confirmRiskyInAuto: true,
	});
	assert.deepEqual(reviews, [['auto', true], ['ask', true], ['auto', true]]);
});
