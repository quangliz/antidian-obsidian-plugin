import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePromptButton } from '../src/core/prompt-button.ts';

test('a bare block is the prompt, labeled by its first line', () => {
	assert.deepEqual(parsePromptButton('\nSummarize this note\nin three bullets\n'), {
		label: 'Summarize this note',
		prompt: 'Summarize this note\nin three bullets',
		newConversation: false,
	});
});

test('reads label, new, and a multi-line prompt', () => {
	assert.deepEqual(parsePromptButton('label: Weekly review\nNEW: yes\nprompt: /weekly-review\nfocus on work'), {
		label: 'Weekly review',
		prompt: '/weekly-review\nfocus on work',
		newConversation: true,
	});
});

test('header lines then the prompt without a prompt key', () => {
	assert.deepEqual(parsePromptButton('label: Tidy\nFix typos: keep my wording'), {
		label: 'Tidy',
		prompt: 'Fix typos: keep my wording',
		newConversation: false,
	});
});

test('shortens a long default label and rejects an empty prompt', () => {
	const long = 'x'.repeat(60);
	assert.equal(parsePromptButton(long).label.length, 40);
	assert.match(parsePromptButton('label: Only a label').error, /Add the prompt/);
	assert.match(parsePromptButton('   ').error, /Add the prompt/);
});
