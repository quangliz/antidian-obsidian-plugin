import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
	buildCanvasSelection, canvasSelectionKey, countSelectionLines, formatSelectionPillLabel,
	resolveNextEditorSelection, resolveVisibleSelections,
} from '../src/core/context/selection.ts';
import { ContextCompiler } from '../src/core/context/compiler.ts';
import { TurnQueueManager } from '../src/core/context/turn-queue.ts';

test('line count handles blank text, trailing newlines, CRLF and blank rows', () => {
	assert.equal(countSelectionLines(''), 0);
	assert.equal(countSelectionLines(' \r\n\t\n'), 0);
	assert.equal(formatSelectionPillLabel('one\r\n'), '1 line selected');
	assert.equal(formatSelectionPillLabel('one\r\n\r\ntwo\n'), '2 lines selected');
});

test('editor selection is retained only through a handoff in the same note', () => {
	const cached = { filePath: 'A.md', text: 'selected text' };
	const common = { cached, liveFilePath: 'A.md', isMarkdownTarget: true, preserveOnBlur: true };
	assert.equal(resolveNextEditorSelection(common), cached);
	assert.equal(resolveNextEditorSelection({ ...common, liveFilePath: 'B.md' }), undefined);
	assert.equal(resolveNextEditorSelection({ ...common, isMarkdownTarget: false }), undefined);
	assert.equal(resolveNextEditorSelection({ ...common, preserveOnBlur: false }), undefined);
	assert.deepEqual(resolveNextEditorSelection({ ...common, liveFilePath: 'B.md', liveSelection: 'New text' }),
		{ filePath: 'B.md', text: 'New text' });
});

test('Canvas summaries use selected local data, cap node count and omit link addresses', () => {
	const nodes = [
		{ id: 'a', text: 'Text\n  selected' },
		{ id: 'b', filePath: 'Notes/a.md' },
		{ id: 'c', label: 'Research' },
		{ id: 'd', isLink: true, url: 'https://example.com/' },
		{ id: 'e', text: 'x'.repeat(200) },
		{ id: 'd', text: 'duplicate' },
		...Array.from({ length: 20 }, (_, n) => ({ id: `n-${n}` })),
	];
	const result = buildCanvasSelection('Board.canvas', nodes);
	assert.equal(result.nodeIds.length, 20);
	assert.deepEqual(result.nodeSummaries.slice(0, 4), [
		'- a: Text selected', '- b: file: [[Notes/a.md]]', '- c: group: Research', '- d: link card',
	]);
	assert.equal(result.nodeSummaries[4], `- e: ${'x'.repeat(180)}…`);
	assert.equal(buildCanvasSelection('Board.canvas', []), undefined);
});

test('only selections displayed and still current can be attached, even without a note', () => {
	const canvas = buildCanvasSelection('Board.canvas', [{ id: 'a', text: 'Shown' }]);
	const visible = { canvasKey: canvasSelectionKey(canvas) };
	assert.deepEqual(resolveVisibleSelections({ canvasSelection: canvas }, visible), { canvasSelection: canvas });
	assert.deepEqual(resolveVisibleSelections({ canvasSelection: canvas }, {}), {});
	const edited = buildCanvasSelection('Board.canvas', [{ id: 'a', text: 'Not yet shown' }]);
	assert.deepEqual(resolveVisibleSelections({ canvasSelection: edited }, visible), {});
	assert.deepEqual(resolveVisibleSelections({ activeFile: 'New.md', selection: 'same text' },
		{ editor: { path: 'Old.md', text: 'same text' } }), {});
	assert.deepEqual(resolveVisibleSelections({ activeFile: 'Old.md', selection: 'same text' },
		{ editor: { path: 'Old.md', text: 'same text' } }), { selection: 'same text' });
});

test('compiler resends edited texts for the same Canvas card, but not an unchanged selection', async () => {
	const compiler = new ContextCompiler();
	const original = buildCanvasSelection('Board.canvas', [{ id: 'a', text: 'Original' }]);
	const edited = buildCanvasSelection('Board.canvas', [{ id: 'a', text: 'Edited text' }]);
	const first = await compiler.compile('First', { canvasSelection: original });
	assert.match(first.context, /Board\.canvas \(1\):\n- a: Original/);
	assert.equal(first.contextRefs[0].reason, 'Canvas selection');
	const repeated = await compiler.compile('Again', { canvasSelection: original });
	assert.equal(repeated.context, undefined);
	const changed = await compiler.compile('After editing', { canvasSelection: edited });
	assert.match(changed.context, /Edited text/);
	assert.doesNotMatch(changed.context, /Original/);
	assert.equal((await compiler.compile('Switched to note', { activeFile: 'New.md' })).contextRefs.length, 1);
	assert.match((await compiler.compile('Back to Canvas', { canvasSelection: edited })).context, /Edited text/);
});

test('compiler can attach text on its own without disclosing the active note path', async () => {
	const compiler = new ContextCompiler();
	const result = await compiler.compile('Help', { selection: 'Local selection' });
	assert.match(result.context, /Selected Text in Editor/);
	assert.doesNotMatch(result.context, /Current Active Note/);
	assert.equal(result.contextRefs[0].path, 'Editor selection');
});

test('queued selection approval follows the most recent queue click, including exclusion', () => {
	const queue = new TurnQueueManager();
	const compose = (text, visibleSelections) => ({ text, rawDraft: text, media: [], chips: [], selections: [], visibleSelections });
	queue.enqueue(compose('First', { editor: { path: 'A.md', text: 'An earlier selection' } }));
	queue.enqueue(compose('Second', {}));
	const result = queue.take();
	assert.equal(result.text, 'First\n\nSecond');
	assert.deepEqual(result.visibleSelections, {});
});
