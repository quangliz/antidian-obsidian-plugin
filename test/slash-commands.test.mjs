import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
	planSlashCommandSync,
	slashCommandId,
} from '../src/obsidian/commands/slash-command-sync.ts';
import {
	formatSelectionBlock,
	parseUserMessage,
	slashCommandPrompt,
} from '../src/obsidian/views/user-message-format.ts';
import { AntigravityAcpClient } from '../src/core/models/antigravity-acp.ts';

test('slashCommandId makes a valid Obsidian command id', () => {
	assert.equal(slashCommandId('summarize'), 'run-summarize');
	assert.equal(slashCommandId('team:review'), 'run-team-review');
	assert.equal(slashCommandId('weekly_review-v2'), 'run-weekly_review-v2');
});

test('planSlashCommandSync adds new commands, removes gone ones, and keeps the rest', () => {
	const registered = new Map([
		['run-summarize', 'summarize'],
		['run-old', 'old'],
	]);
	const plan = planSlashCommandSync(registered, ['summarize', 'journal', 'team:review', 'team-review']);
	assert.deepEqual(plan.remove, ['run-old']);
	assert.deepEqual(plan.add, [
		{ id: 'run-journal', name: 'journal' },
		// Two names with the same id: the first one wins.
		{ id: 'run-team-review', name: 'team:review' },
	]);

	assert.deepEqual(planSlashCommandSync(new Map(), []), { remove: [], add: [] });
	// A different name now owns the id: replace it.
	assert.deepEqual(planSlashCommandSync(new Map([['run-a-b', 'a:b']]), ['a-b']), {
		remove: ['run-a-b'],
		add: [{ id: 'run-a-b', name: 'a-b' }],
	});
});

test('slashCommandPrompt starts with the command and puts a selection after it', () => {
	assert.deepEqual(slashCommandPrompt('summarize'), {
		text: '/summarize',
		chips: [{ start: 0, end: 10, kind: 'command' }],
	});
	assert.equal(slashCommandPrompt('summarize', { text: '   ' }).text, '/summarize');

	const { text, chips } = slashCommandPrompt('rewrite', {
		text: ' first\nsecond ',
		filePath: 'Notes/Draft.md',
		startLine: 3,
		endLine: 4,
	});
	assert.equal(text, '/rewrite\n\nFrom [[Draft]] (L3-4):\n> first\n> second');
	assert.deepEqual(chips, [{ start: 0, end: 8, kind: 'command' }]);
});

test('formatSelectionBlock is read back by parseUserMessage', () => {
	const block = formatSelectionBlock({ text: 'a line', filePath: 'Inbox.md', startLine: 7 });
	assert.equal(block, 'From [[Inbox]] (L7):\n> a line');
	assert.deepEqual(parseUserMessage(`${block}\n\nWhat does this mean?`), {
		selections: [{ note: 'Inbox', startLine: 7, text: 'a line' }],
		body: 'What does this mean?',
	});
	assert.equal(formatSelectionBlock({ text: 'x' }), 'Selected text:\n> x');
});

test('advertised commands are cached, announced, and known before the next session', () => {
	const caches = [];
	const client = new AntigravityAcpClient({ onCacheUpdate: (cache) => caches.push(cache) });
	const announced = [];
	const stop = client.onCommandsChange((commands) => announced.push(commands.map((c) => c.name)));

	client.handleSessionUpdate({
		update: {
			sessionUpdate: 'available_commands_update',
			availableCommands: [
				{ name: 'summarize', description: 'Summarize  a note' },
				{ name: 'swarm', description: 'hidden built-in' },
				{ name: 'bad name', description: 'invalid' },
			],
		},
	});
	assert.deepEqual(announced, [['summarize']]);
	assert.deepEqual(caches.at(-1).commands, [{ name: 'summarize', description: 'Summarize a note' }]);

	stop();
	client.handleSessionUpdate({ update: { sessionUpdate: 'available_commands_update', availableCommands: [] } });
	assert.equal(announced.length, 1, 'no calls after unsubscribing');

	const restarted = new AntigravityAcpClient({ initialCache: caches[0] });
	assert.deepEqual(restarted.getAvailableCommands().map((c) => c.name), ['summarize']);
	const tampered = new AntigravityAcpClient({ initialCache: { commands: [{ name: '../x' }, { name: 'ok' }] } });
	assert.deepEqual(tampered.getAvailableCommands().map((c) => c.name), ['ok']);
});
