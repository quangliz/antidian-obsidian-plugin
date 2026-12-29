import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
	ContextCompiler,
	formatMentionedConversations,
	parseMentionedConversations,
	stripCompiledContext,
} from '../src/core/context/compiler.ts';
import { formatConversationPage } from '../src/core/sessions/conversation-read.ts';
import { createReadConversationTool } from '../src/core/tools/conversations.ts';
import { detectSentChips } from '../src/obsidian/views/user-message-format.ts';

const turns = (n, size = 10) =>
	Array.from({ length: n }, (_, i) => ({ userText: `Q${i + 1}`, agentText: `A${i + 1} ${'x'.repeat(size)}` }));

test('a mentioned conversation goes to the model as a reference, not its content', async () => {
	const compiler = new ContextCompiler();
	const { context } = await compiler.compile('compare with @Trip plan', {
		mentionedConversations: [
			{ id: 'abc-1', title: 'Trip  plan' },
			{ id: 'abc-1', title: 'Trip plan' },
			{ id: ' ', title: 'empty' },
		],
	});
	assert.match(context, /\[Conversations the user mentioned/);
	assert.match(context, /read_conversation/);
	assert.equal(context.match(/conversation ID: abc-1/g).length, 1);
	assert.match(context, /- @Trip plan \(conversation ID: abc-1\)/);

	// Only when this message mentions one.
	const next = await compiler.compile('thanks', {});
	assert.equal(next.context, undefined);
});

test('a mentioned note goes to the model with its path', async () => {
	const compiler = new ContextCompiler();
	const { context, contextRefs } = await compiler.compile('merge @Foo into @Foo', {
		mentionedNotes: [
			{ name: 'Foo', path: 'Work/Foo.md' },
			{ name: 'Foo', path: 'Home/Foo.md' },
		],
	});
	assert.match(context, /\[Notes the user mentioned/);
	assert.match(context, /- @Foo \(path: Work\/Foo\.md\)\n- @Foo \(path: Home\/Foo\.md\)/);
	assert.deepEqual(contextRefs.map((ref) => ref.path), ['Work/Foo.md', 'Home/Foo.md']);
	assert.equal((await compiler.compile('thanks', {})).context, undefined);
});

test('a reopened conversation finds what it mentioned in its context', () => {
	const block = formatMentionedConversations([
		{ id: 'id-1', title: 'Notes (draft) v2' },
		{ id: 'id_2', title: 'Ideas' },
	]);
	assert.deepEqual(parseMentionedConversations(`[Current Active Note: [[X]]]\n\n${block}`), [
		{ title: 'Notes (draft) v2', id: 'id-1' },
		{ title: 'Ideas', id: 'id_2' },
	]);
	assert.deepEqual(parseMentionedConversations('- @Fake (conversation ID: x)'), []);
	assert.deepEqual(parseMentionedConversations(undefined), []);
	// Old sessions sent context inline; that text is not a known block, so it stays.
	assert.equal(stripCompiledContext('hello'), 'hello');
});

test('reads the latest turns that fit, and pages further back', () => {
	const transcript = { id: 'c1', title: 'Research', turns: turns(30, 3_000) };
	const page = formatConversationPage(transcript, { maxChars: 10_000 });
	assert.equal(page.totalTurns, 30);
	assert.equal(page.toTurn, 30);
	assert.ok(page.fromTurn > 25 && page.fromTurn < 30);
	assert.match(page.content, /^# Research\n/);
	assert.match(page.content, new RegExp(`beforeTurn ${page.fromTurn}`));
	assert.ok(page.content.indexOf('## Turn 30') > page.content.indexOf(`## Turn ${page.fromTurn}`));

	const back = formatConversationPage(transcript, { maxChars: 10_000, beforeTurn: page.fromTurn });
	assert.equal(back.toTurn, page.fromTurn - 1);

	const first = formatConversationPage(transcript, { beforeTurn: 2 });
	assert.deepEqual([first.fromTurn, first.toTurn], [1, 1]);
	assert.doesNotMatch(first.content, /beforeTurn/);
});

test('one turn longer than a read is cut, never dropped or split mid-character', () => {
	const long = { userText: 'Q', agentText: `${'a'.repeat(1_998)}😀😀😀` };
	const page = formatConversationPage({ id: 'c', title: 'T', turns: [long] }, { maxChars: 1_000 + 30 });
	assert.deepEqual([page.fromTurn, page.toTurn], [1, 1]);
	assert.match(page.content, /…cut/);
	assert.doesNotMatch(page.content, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
});

test('marks the turns a fork took from its parent, and empty conversations', () => {
	const page = formatConversationPage({ id: 'c', title: 'T', turns: turns(3), forkedTurnCount: 2 });
	assert.match(page.content, /## Turn 2 \(from the conversation it was forked from\)/);
	assert.doesNotMatch(page.content, /## Turn 3 \(from/);
	const empty = formatConversationPage({ id: 'c', title: 'T', turns: [] });
	assert.deepEqual([empty.fromTurn, empty.toTurn, empty.totalTurns], [0, 0, 0]);
	assert.match(empty.content, /no turns yet/);
});

test('read_conversation reads only conversations the user mentioned', async () => {
	const reads = [];
	const tool = createReadConversationTool({
		read: async (id) => {
			reads.push(id);
			return id === 'gone' ? null : { id, ...(id === 'ok' ? {} : { title: 'Plan' }), turns: turns(2) };
		},
	});
	const ctx = { canReadConversation: (id) => (id === 'ok' || id === 'gone' ? 'Mentioned title' : undefined) };

	const denied = await tool.execute({ conversationId: 'other' }, ctx);
	assert.match(denied.error, /not mentioned/);
	assert.match((await tool.execute({ conversationId: 'ok' })).error, /not mentioned/);
	assert.deepEqual(reads, []);

	const ok = await tool.execute({ conversationId: 'ok', beforeTurn: 2 }, ctx);
	assert.equal(ok.title, 'Mentioned title');
	assert.match(ok.content, /^# Mentioned title/);
	assert.deepEqual([ok.fromTurn, ok.toTurn, ok.totalTurns], [1, 1, 2]);
	assert.match((await tool.execute({ conversationId: 'gone' }, ctx)).error, /no longer exists/);
	assert.match((await tool.execute({ conversationId: '  ' }, ctx)).error, /required/);
});

test('the reader skips deleted conversations and folds a seeded fork\'s parent turns in', async () => {
	const { AgyConversationReader } = await import('../src/core/sessions/conversation-reader.ts');
	const id = 'session-1';
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antidian-reader-'));
	const transcript = path.join(dir, 'transcript_full.jsonl');
	fs.writeFileSync(transcript, '');
	const { getAgyTranscriptPaths } = await import('../src/core/sessions/transcript.ts');
	// Real path rules (IDs are checked), files in the temporary folder.
	const transcriptPaths = (sid) => (getAgyTranscriptPaths(sid).length > 0 && sid === id ? [transcript] : []);
	try {
		const stored = [
			{ userText: 'child q', agentText: 'child a', forkedContext: [{ userText: 'parent q', agentText: 'parent a' }], events: [], savedAt: '' },
		];
		const index = { deletedSessions: [], sessionTitles: { [id]: 'My title' } };
		const reader = new AgyConversationReader(() => index, { loadTurns: async () => stored, transcriptPaths });
		const read = await reader.read(id);
		assert.equal(read.title, 'My title');
		assert.equal(read.forkedTurnCount, 1);
		assert.deepEqual(read.turns.map((t) => t.userText), ['parent q', 'child q']);
		assert.ok(read.updatedAt);

		index.deletedSessions.push(id);
		assert.equal(await reader.read(id), null);
		assert.equal(await reader.read('../escape'), null);
		assert.equal(await reader.read('no-such-session-id'), null);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test('a reopened message shows its conversation mentions as chips', () => {
	const chips = detectSentChips('see @Trip plan v2 and @Trip plan', {
		sources: [],
		commands: [],
		isNote: () => false,
		conversations: [
			{ title: 'Trip plan', id: 'a' },
			{ title: 'Trip plan v2', id: 'b' },
		],
	});
	assert.deepEqual(chips, [
		{ start: 4, end: 17, kind: 'conversation', ref: 'b' },
		{ start: 22, end: 32, kind: 'conversation', ref: 'a' },
	]);
});
