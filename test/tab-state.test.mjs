import test from 'node:test';
import assert from 'node:assert/strict';
import { columnWidth, describeTab, savedConversation } from '../src/obsidian/views/tab-state.ts';

const tab = (over = {}) => ({ asking: false, pendingEdits: 0, answering: false, unseen: false, ...over });

test('a tab shows the most urgent thing it needs', () => {
	assert.equal(describeTab(tab()), null);
	assert.deepEqual(describeTab(tab({ unseen: true })), { state: 'unseen', label: 'New answer' });
	assert.equal(describeTab(tab({ unseen: true, answering: true })).state, 'answering');
	assert.equal(describeTab(tab({ answering: true, pendingEdits: 1 })).state, 'review');
	// A question comes while the tab still counts as answering.
	assert.equal(describeTab(tab({ answering: true, pendingEdits: 2, asking: true })).state, 'asking');
});

test('edits to review are counted, and say when more may come', () => {
	assert.equal(describeTab(tab({ pendingEdits: 1 })).label, '1 edit to review');
	assert.equal(describeTab(tab({ pendingEdits: 3, answering: true })).label, '3 edits to review, still answering');
});

test('the column needs a wide view and always leaves room for the chat', () => {
	assert.equal(columnWidth(0, null), null);
	assert.equal(columnWidth(599, 200), null);
	assert.equal(columnWidth(600, null), 260);
	assert.equal(columnWidth(1200, null), 260);
	assert.equal(columnWidth(1200, 420.4), 420);
	assert.equal(columnWidth(1200, 50), 200);
	// A width set in a wider view does not squeeze the chat in this one.
	assert.equal(columnWidth(700, 500), 360);
	assert.equal(columnWidth(1200, 5000), 860);
});

test('a saved tab gives its conversation back, unless its ID is not one', () => {
	const sessionId = '77dbe934-f05f-4ed8-ae63-a70692181c55';
	assert.deepEqual(savedConversation({ sessionId, title: 'Notes', other: 1 }), { sessionId, title: 'Notes' });
	assert.deepEqual(savedConversation({ sessionId, title: 3 }), { sessionId });
	for (const state of [undefined, null, {}, 'x', { sessionId: 42 }, { sessionId: '' }, { sessionId: '../../notes' }]) {
		assert.equal(savedConversation(state), null);
	}
});
