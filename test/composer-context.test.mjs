import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { ContextCompiler } from '../src/core/context/compiler.ts';
import { PromptHistoryNavigator } from '../src/core/context/prompt-history.ts';
import {
	countSelectionLines,
	formatSelectionPillLabel,
	resolveNextEditorSelection,
} from '../src/core/context/selection.ts';
import { TurnQueueManager, mergeQueuedTurns } from '../src/core/context/turn-queue.ts';

test('ContextCompiler includes and deduplicates canvasSelection and browserSelection', async () => {
	const compiler = new ContextCompiler();

	const first = await compiler.compile('explain these', {
		canvasSelection: {
			canvasPath: 'Maps/Architecture.canvas',
			nodeIds: ['n1', 'n2'],
			nodeSummaries: ['- n1: Core Engine', '- n2: file: [[Notes/Spec.md]]'],
		},
		browserSelection: {
			title: 'ACP Spec',
			url: 'https://example.com/acp',
			text: 'session/prompt supports steering',
		},
	});

	assert.ok(first.context?.includes('Maps/Architecture.canvas'));
	assert.ok(first.context?.includes('Core Engine'));
	assert.ok(first.context?.includes('ACP Spec'));
	assert.ok(first.context?.includes('session/prompt supports steering'));
	assert.equal(first.contextRefs.length, 2);

	// Same selections on next turn are deduplicated
	const second = await compiler.compile('continue', {
		canvasSelection: {
			canvasPath: 'Maps/Architecture.canvas',
			nodeIds: ['n1', 'n2'],
		},
		browserSelection: {
			title: 'ACP Spec',
			url: 'https://example.com/acp',
			text: 'session/prompt supports steering',
		},
	});
	assert.equal(second.context, undefined);
	assert.equal(second.contextRefs.length, 0);

	// Changed canvas selection triggers re-inclusion
	const third = await compiler.compile('now check n3', {
		canvasSelection: {
			canvasPath: 'Maps/Architecture.canvas',
			nodeIds: ['n3'],
		},
	});
	assert.ok(third.context?.includes('n3'));
	assert.equal(third.contextRefs.length, 1);
});

test('PromptHistoryNavigator recalls previous prompts on ArrowUp/ArrowDown/Escape', () => {
	const prompts = ['first question', 'second\nmultiline', 'third question'];
	const nav = new PromptHistoryNavigator(() => prompts);

	// Only triggers when empty
	assert.deepEqual(
		nav.handleKey('ArrowUp', { value: 'draft', selectionStart: 5, selectionEnd: 5 }),
		{ handled: false },
	);

	// Recalls newest first
	const r1 = nav.handleKey('ArrowUp', { value: '', selectionStart: 0, selectionEnd: 0 });
	assert.deepEqual(r1, { handled: true, nextValue: 'third question' });
	assert.equal(nav.isRecalling('third question'), true);

	// Moves up to second
	const r2 = nav.handleKey('ArrowUp', { value: 'third question', selectionStart: 0, selectionEnd: 0 });
	assert.deepEqual(r2, { handled: true, nextValue: 'second\nmultiline' });

	// Inside multiline text (not on first line): does not intercept ArrowUp
	const mid = nav.handleKey('ArrowUp', {
		value: 'second\nmultiline',
		selectionStart: 'second\nmulti'.length,
		selectionEnd: 'second\nmulti'.length,
	});
	assert.deepEqual(mid, { handled: false });

	// On last line of multiline: ArrowDown goes forward
	const r3 = nav.handleKey('ArrowDown', {
		value: 'second\nmultiline',
		selectionStart: 'second\nmultiline'.length,
		selectionEnd: 'second\nmultiline'.length,
	});
	assert.deepEqual(r3, { handled: true, nextValue: 'third question' });

	// ArrowDown at newest clears back to empty
	const r4 = nav.handleKey('ArrowDown', {
		value: 'third question',
		selectionStart: 'third question'.length,
		selectionEnd: 'third question'.length,
	});
	assert.deepEqual(r4, { handled: true, nextValue: '' });
	assert.equal(nav.isRecalling(''), false);

	// Escape clears recall
	nav.handleKey('ArrowUp', { value: '', selectionStart: 0, selectionEnd: 0 });
	const esc = nav.handleKey('Escape', { value: 'third question', selectionStart: 0, selectionEnd: 0 });
	assert.deepEqual(esc, { handled: true, nextValue: '' });
});

test('TurnQueueManager enqueues, merges consecutive prompts, and takes once', () => {
	const q = new TurnQueueManager();
	assert.equal(q.hasPending(), false);

	q.enqueue({
		text: 'First follow-up',
		rawDraft: 'First follow-up',
		media: [],
		chips: [{ start: 0, end: 5, kind: 'file' }],
		selections: [],
	});
	const merged = q.enqueue({
		text: 'Second follow-up',
		rawDraft: 'Second follow-up',
		media: [],
		chips: [{ start: 0, end: 6, kind: 'command' }],
		selections: [],
	});

	assert.equal(merged.text, 'First follow-up\n\nSecond follow-up');
	assert.equal(merged.chips.length, 2);
	assert.equal(merged.chips[1]?.start, 'First follow-up\n\n'.length);

	const taken = q.take();
	assert.equal(taken?.text, 'First follow-up\n\nSecond follow-up');
	assert.equal(q.hasPending(), false);

	const single = mergeQueuedTurns(null, {
		text: 'Only one',
		rawDraft: 'Only one',
		media: [],
		chips: [],
		selections: [],
	});
	assert.equal(single.text, 'Only one');
});

test('selection helpers count lines, format labels, and retain cache across focus handoff', () => {
	assert.equal(countSelectionLines('single line'), 1);
	assert.equal(countSelectionLines('line 1\r\nline 2\nline 3'), 3);
	assert.equal(formatSelectionPillLabel('hello'), '1 line selected');
	assert.equal(formatSelectionPillLabel('a\nb'), '2 lines selected');

	const cached = resolveNextEditorSelection({
		liveSelection: '核心资产: 25 款模板',
		liveFilePath: 'Notes/Spec.md',
		isMarkdownTarget: true,
		preserveOnBlur: false,
	});
	assert.deepEqual(cached, { filePath: 'Notes/Spec.md', text: '核心资产: 25 款模板' });

	// Clicking into chat composer collapses reading-mode DOM selection: keep cache on handoff
	const retained = resolveNextEditorSelection({
		cached,
		liveSelection: undefined,
		liveFilePath: 'Notes/Spec.md',
		isMarkdownTarget: true,
		preserveOnBlur: true,
	});
	assert.deepEqual(retained, cached);

	// Returning to the note without selection clears cached selection
	const clearedOnEditorClick = resolveNextEditorSelection({
		cached,
		liveSelection: undefined,
		liveFilePath: 'Notes/Spec.md',
		isMarkdownTarget: true,
		preserveOnBlur: false,
	});
	assert.equal(clearedOnEditorClick, undefined);

	// Switching to another note without selection drops stale cache even if focused in chat
	const clearedOnNoteSwitch = resolveNextEditorSelection({
		cached,
		liveSelection: undefined,
		liveFilePath: 'Notes/Other.md',
		isMarkdownTarget: true,
		preserveOnBlur: true,
	});
	assert.equal(clearedOnNoteSwitch, undefined);
});

test('ContextCompiler includes editor selection with or without activeFile and deduplicates cleanly', async () => {
	const compiler = new ContextCompiler();

	const withNote = await compiler.compile('explain this', {
		activeFile: 'Notes/Spec.md',
		selection: 'selected snippet',
	});
	assert.ok(withNote.context?.includes('[Current Active Note: [[Spec]]'));
	assert.ok(withNote.context?.includes('[Selected Text in Editor:\nselected snippet\n]'));
	assert.equal(withNote.contextRefs.length, 2);

	// Deselecting in the same note should not re-emit the unchanged note block
	const deselected = await compiler.compile('next question', {
		activeFile: 'Notes/Spec.md',
	});
	assert.equal(deselected.context, undefined);

	// Re-selecting text while activeFile is excluded still attaches selection context
	const selectionOnly = await compiler.compile('summarize snippet', {
		selection: 'standalone selection',
	});
	assert.ok(selectionOnly.context?.includes('[Selected Text in Editor:\nstandalone selection\n]'));
	assert.equal(selectionOnly.contextRefs[0]?.reason, 'Selection');
});
