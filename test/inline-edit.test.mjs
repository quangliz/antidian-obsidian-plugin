import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
	buildCursorContext,
	buildInlineEditPrompt,
	normalizeInsertionText,
	parseInlineEditResponse,
} from '../src/core/inline-edit/prompt.ts';
import {
	buildInlineDiffPairs,
	computeInlineDiffOps,
	computeWordDiffTokens,
} from '../src/core/inline-edit/diff.ts';

test('parseInlineEditResponse extracts replacement, insertion, and clarification', () => {
	assert.deepEqual(
		parseInlineEditResponse('<replacement>Hello world</replacement>'),
		{ success: true, editedText: 'Hello world' },
	);
	assert.deepEqual(
		parseInlineEditResponse('Sure:\n<insertion>New paragraph</insertion>'),
		{ success: true, insertedText: 'New paragraph' },
	);
	assert.deepEqual(
		parseInlineEditResponse('Did you want formal or casual tone?'),
		{ success: true, clarification: 'Did you want formal or casual tone?' },
	);
	assert.equal(parseInlineEditResponse('   ').success, false);
});

test('buildCursorContext captures surrounding lines and blank-line gap', () => {
	const lines = ['# Title', 'First paragraph.', '', 'Second paragraph.'];
	const ctx = buildCursorContext((i) => lines[i] ?? '', lines.length, 2, 0);
	assert.equal(ctx.isInbetweenLines, true);
	assert.equal(ctx.lineNumber, 3);
	assert.ok(ctx.beforeCursor.includes('First paragraph.'));
	assert.ok(ctx.afterCursor.includes('Second paragraph.'));

	assert.equal(normalizeInsertionText('\n\nInserted\n', true), 'Inserted');
});

test('buildInlineEditPrompt includes instruction, target, and referenced notes', () => {
	const prompt = buildInlineEditPrompt({
		mode: 'selection',
		instruction: 'Make concise',
		notePath: 'Notes/Draft.md',
		selectedText: 'Very long verbose sentence.',
		startLine: 10,
		lineCount: 1,
		contextFiles: [{ path: 'Notes/Style.md', content: 'Keep sentences short.' }],
	});
	assert.ok(prompt.includes('Notes/Draft.md (lines 10–10)'));
	assert.ok(prompt.includes('<selected_text>\nVery long verbose sentence.\n</selected_text>'));
	assert.ok(prompt.includes('<referenced_note path="Notes/Style.md">'));
});

test('computeWordDiffTokens and buildInlineDiffPairs highlight intra-line changes', () => {
	const { oldTokens, newTokens } = computeWordDiffTokens(
		'The quick brown fox',
		'The fast red fox',
	);
	assert.ok(oldTokens.some((t) => t.type === 'delete' && t.text.includes('quick')));
	assert.ok(newTokens.some((t) => t.type === 'insert' && t.text.includes('fast')));

	const ops = computeInlineDiffOps('line A\nline B', 'line A\nline C');
	const pairs = buildInlineDiffPairs(ops);
	assert.equal(pairs.length, 2);
	assert.equal(pairs[0]?.kind, 'equal');
	assert.equal(pairs[1]?.kind, 'replace');
});
