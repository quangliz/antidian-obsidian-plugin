import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
	buildConversationNote,
	conversationFileName,
	conversationTitle,
	localDateTime,
	wikilinkFor,
} from '../src/core/sessions/export.ts';

const savedAt = new Date(2026, 10, 28, 9, 5);

test('builds a note with frontmatter, quoted prompts, replies, and the notes used', () => {
	const note = buildConversationNote({
		sessionId: 'sess-1',
		savedAt,
		turns: [
			{
				userText: 'Summarize [[Roadmap]]\n\nand list risks',
				agentText: '## Summary\n\nShip in Q1.',
				notes: ['Projects/Roadmap.md', 'Inbox.md'],
			},
			{ userText: 'Thanks', agentText: '', notes: ['Projects/Roadmap.md', 'Board.canvas'] },
		],
	});
	assert.equal(
		note,
		[
			'---',
			'created: 2026-11-28T09:05',
			'antidian-session: sess-1',
			'---',
			'',
			'> [!question] You',
			'> Summarize [[Roadmap]]',
			'>',
			'> and list risks',
			'',
			'## Summary',
			'',
			'Ship in Q1.',
			'',
			'> [!question] You',
			'> Thanks',
			'',
			'*No reply.*',
			'',
			'## Notes used',
			'',
			'- [[Projects/Roadmap|Roadmap]]',
			'- [[Inbox]]',
			'- [[Board.canvas]]',
			'',
		].join('\n'),
	);
});

test('a turn without a prompt (e.g. only media) still keeps its reply', () => {
	const note = buildConversationNote({ savedAt, turns: [{ userText: ' ', agentText: 'A photo of a cat.' }] });
	assert.doesNotMatch(note, /\[!question\]/);
	assert.doesNotMatch(note, /antidian-session/);
	assert.match(note, /A photo of a cat\.\n$/);
	assert.doesNotMatch(note, /Notes used/);
});

test('helpers format dates, links, titles, and file names', () => {
	assert.equal(localDateTime(savedAt), '2026-11-28T09:05');
	assert.equal(wikilinkFor('Daily/2026-11-28.md'), '[[Daily/2026-11-28|2026-11-28]]');
	assert.equal(wikilinkFor('Scan.pdf'), '[[Scan.pdf]]');

	assert.equal(conversationTitle('  Trip plan ', []), 'Trip plan');
	assert.equal(conversationTitle(undefined, [{ userText: '' }, { userText: 'Plan my trip\nto Hue' }]), 'Plan my trip');
	assert.equal(conversationTitle('', []), 'Conversation');

	assert.equal(conversationFileName('Trip plan', savedAt), 'Trip plan 2026-11-28 0905.md');
	assert.equal(conversationFileName('a/b: c? [x] #tag', savedAt), 'a b c x tag 2026-11-28 0905.md');
	assert.equal(conversationFileName('...hidden', savedAt), 'hidden 2026-11-28 0905.md');
	assert.equal(conversationFileName('???', savedAt), 'Conversation 2026-11-28 0905.md');
	assert.equal(conversationFileName('x'.repeat(200), savedAt).length, 80 + ' 2026-11-28 0905.md'.length);
});
