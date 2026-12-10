import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSideQuestionPrompt, parseSideQuestion } from '../src/core/side-chat/prompt.ts';
import { SideChatService } from '../src/core/side-chat/service.ts';

test('recognizes /btw messages only', () => {
	assert.equal(parseSideQuestion('/btw what is ACP?'), 'what is ACP?');
	assert.equal(parseSideQuestion('  /BTW\nmulti\nline '), 'multi\nline');
	assert.equal(parseSideQuestion('/btw'), '');
	assert.equal(parseSideQuestion('/btwx hi'), null);
	assert.equal(parseSideQuestion('hi /btw'), null);
});

test('seeds the first question with the conversation', () => {
	const prompt = buildSideQuestionPrompt([{ userText: 'Plan my week', agentText: 'Here is a plan' }], 'Why Monday?');
	assert.match(prompt, /<main_conversation>\nUser: Plan my week\nAssistant: Here is a plan\n<\/main_conversation>/);
	assert.match(prompt, /Side question: Why Monday\?$/);
	assert.match(buildSideQuestionPrompt([], 'Hi'), /no messages yet/);
});

function fakeClient(log) {
	return (options) => {
		log.push({ created: options.systemPrompt.slice(0, 20), appDataDir: options.appDataDir });
		return {
			async prompt(text, _media, callbacks) {
				log.push({ prompt: text });
				callbacks.onAnswerDelta?.('ok');
				return { answer: `answer to ${text.split('\n').pop()}`, stopReason: 'end_turn' };
			},
			async resetSession() { log.push('reset'); },
			async destroy() { log.push('destroy'); },
		};
	};
}

test('first question carries context, follow-ups continue, close starts over', async () => {
	const log = [];
	const svc = new SideChatService({ cwd: '/vault' }, fakeClient(log));
	const turns = [{ userText: 'Main question', agentText: 'Main answer' }];
	const first = await svc.ask('Q1', turns);
	assert.equal(first.answer, 'answer to Side question: Q1');
	await svc.ask('Q2', turns);
	await svc.close();
	await svc.ask('Q3', turns);
	const prompts = log.filter((e) => e.prompt).map((e) => e.prompt.split('\n').pop());
	assert.deepEqual(prompts, ['Side question: Q1', 'Follow-up side question: Q2', 'Side question: Q3']);
	assert.ok(log.filter((e) => e.prompt)[0].prompt.includes('Main question'));
	assert.equal(log.filter((e) => e.created).length, 1, 'one client reused');
	assert.match(log[0].appDataDir, /-aux$/);
	await svc.destroy();
	assert.match((await svc.ask('late', turns)).error, /closed/);
});
