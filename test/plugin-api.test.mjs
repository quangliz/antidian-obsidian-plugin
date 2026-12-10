import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAntidianApi } from '../src/obsidian/api.ts';

function fakePlugin({ running = false } = {}) {
	const sent = [];
	let stopped = 0;
	const view = {
		isAnswering: () => running,
		stopAnswer: () => stopped++,
		sendExternalPrompt: async (text, options) => {
			sent.push({ text, options });
			return { answer: `re: ${text}` };
		},
	};
	return {
		sent,
		stopped: () => stopped,
		plugin: {
			activateView: async () => view,
			findView: () => view,
			antigravityProvider: {
				getAvailableCommands: () => [{ name: 'weekly-review', description: 'Review', extra: 1 }],
			},
		},
	};
}

test('prompt and runCommand send through the sidebar view', async () => {
	const f = fakePlugin();
	const api = createAntidianApi(f.plugin);
	assert.equal(api.version, 1);
	assert.deepEqual(await api.prompt('Hi', { newConversation: true }), { answer: 're: Hi' });
	await api.runCommand('/weekly-review', '  last week ');
	await api.runCommand('summarize');
	assert.deepEqual(
		f.sent.map((s) => s.text),
		['Hi', '/weekly-review last week', '/summarize'],
	);
	assert.deepEqual(f.sent[0].options, { newConversation: true });
	assert.deepEqual(api.listCommands(), [{ name: 'weekly-review', description: 'Review' }]);
	api.stop();
	assert.equal(f.stopped(), 1);
	assert.ok(Object.isFrozen(api));
});

test('rejects empty prompts and names that are not one command', async () => {
	const api = createAntidianApi(fakePlugin().plugin);
	await assert.rejects(api.prompt('  '), /empty/);
	await assert.rejects(api.runCommand('two words'), /Not a command name/);
	await assert.rejects(api.runCommand(''), /Not a command name/);
	assert.equal(createAntidianApi(fakePlugin({ running: true }).plugin).isRunning(), true);
});
