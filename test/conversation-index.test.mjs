import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
	CONVERSATION_INDEX_KEYS,
	mergeConversationIndex,
	parseConversationIndex,
	pruneDeletedSessions,
	readLegacyConversationIndex,
} from '../src/core/sessions/conversation-index.ts';

const thread = (id) => ({ id, title: `Q ${id}`, updatedAt: '2026-12-20T00:00:00Z' });

test('parseConversationIndex keeps valid entries and drops the rest', () => {
	assert.deepEqual(
		parseConversationIndex({
			version: 1,
			sessionForks: { a: { parentId: 'p', title: 'T', parentTurnCount: 2, native: true }, b: { title: 'no parent' }, c: 'x' },
			sessionTitles: { a: 'Mine', b: '  ', c: 3 },
			sideThreads: { a: [thread('s1'), { id: 1 }] },
			pinnedSessions: ['a', 'a', 4, 'b'],
			deletedSessions: [],
		}),
		{
			sessionForks: { a: { parentId: 'p', title: 'T', parentTurnCount: 2, native: true } },
			sessionTitles: { a: 'Mine' },
			sideThreads: { a: [thread('s1')] },
			pinnedSessions: ['a', 'b'],
		},
	);
	assert.deepEqual(parseConversationIndex(null), {});
	assert.deepEqual(parseConversationIndex([1, 2]), {});
});

test('the old settings fields are read only when one is present', () => {
	assert.equal(readLegacyConversationIndex({ model: 'x', permissionMode: 'ask' }), undefined);
	assert.deepEqual(readLegacyConversationIndex({ model: 'x', sessionTitles: { a: 'A' } }), { sessionTitles: { a: 'A' } });
	assert.deepEqual([...CONVERSATION_INDEX_KEYS].sort(), [
		'deletedSessions',
		'pinnedSessions',
		'sessionForks',
		'sessionTitles',
		'sideThreads',
	]);
});

test('merging: the saved index wins, deleted IDs from both are kept', () => {
	const merged = mergeConversationIndex(
		{ sessionTitles: { a: 'New' }, pinnedSessions: ['b'], deletedSessions: ['x'] },
		{
			sessionTitles: { a: 'Old', c: 'C' },
			sessionForks: { c: { parentId: 'a' } },
			sideThreads: { a: [thread('s')] },
			pinnedSessions: ['c'],
			deletedSessions: ['x', 'y'],
		},
	);
	assert.deepEqual(merged, {
		sessionForks: { c: { parentId: 'a' } },
		sessionTitles: { a: 'New', c: 'C' },
		sideThreads: { a: [thread('s')] },
		pinnedSessions: ['b'],
		deletedSessions: ['x', 'y'],
	});
	assert.deepEqual(mergeConversationIndex({}, { pinnedSessions: ['c'] }), { pinnedSessions: ['c'] });
});

test('pruneDeletedSessions forgets IDs whose agy data is gone', () => {
	const stored = new Set(['kept']);
	assert.deepEqual(pruneDeletedSessions(['gone', 'kept'], (id) => stored.has(id)), ['kept']);
	assert.equal(pruneDeletedSessions(['gone'], () => false), undefined);
	assert.equal(pruneDeletedSessions(undefined, () => true), undefined);
});
