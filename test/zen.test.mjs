import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
	dockOutlinePath,
	formatZenActivityPreview,
	getTextEditingShortcut,
	isolateZenEditingEvent,
	resolveZenPanelPreview,
	shouldRefreshZenComposer,
	shouldStackZenComposer,
} from '../src/core/zen/activity.ts';

test('formatZenActivityPreview prioritizes interaction, approvals, working focus, and replies', () => {
	assert.deepEqual(
		formatZenActivityPreview({
			isRunning: true,
			requiresAction: true,
			pendingApprovalCount: 2,
			focusText: 'Reading notes',
		}),
		{ text: 'Action required — answer prompt in composer', tone: 'action-required' },
	);

	assert.deepEqual(
		formatZenActivityPreview({
			isRunning: false,
			requiresAction: false,
			pendingApprovalCount: 2,
		}),
		{ text: '2 pending changes awaiting review', tone: 'action-required' },
	);

	assert.deepEqual(
		formatZenActivityPreview({
			isRunning: true,
			requiresAction: false,
			pendingApprovalCount: 0,
			focusText: 'Inspecting vault links',
		}),
		{ text: 'Inspecting vault links', tone: 'working' },
	);

	assert.deepEqual(
		formatZenActivityPreview({
			isRunning: false,
			requiresAction: false,
			pendingApprovalCount: 0,
			lastAgentText: '# Summary\n\nAll tasks done.',
		}),
		{ text: 'Summary', tone: 'idle' },
	);

	assert.deepEqual(
		formatZenActivityPreview({
			isRunning: false,
			requiresAction: false,
			pendingApprovalCount: 0,
			lastAgentText: '**Great White Shark** and `code` with [[Note|Alias]]',
		}),
		{ text: 'Great White Shark and code with Alias', tone: 'idle' },
	);

	assert.deepEqual(
		formatZenActivityPreview({
			isRunning: true,
			requiresAction: false,
			pendingApprovalCount: 0,
			phase: { kind: 'thinking' },
		}),
		{ text: 'Thinking…', tone: 'working', icon: 'sparkles' },
	);

	assert.deepEqual(
		formatZenActivityPreview({
			isRunning: true,
			requiresAction: false,
			pendingApprovalCount: 0,
			phase: { kind: 'tool', toolName: 'search_notes', label: 'Searching notes' },
		}),
		{ text: 'Searching notes', tone: 'working', icon: 'search' },
	);

	assert.deepEqual(
		formatZenActivityPreview({
			isRunning: true,
			requiresAction: false,
			pendingApprovalCount: 1,
		}),
		{ text: '1 pending change awaiting review', tone: 'action-required' },
	);

	assert.deepEqual(
		formatZenActivityPreview({
			isRunning: false,
			requiresAction: false,
			pendingApprovalCount: 0,
			lastAgentText: 'All set.',
			durationMs: 4200,
			justCompleted: true,
		}),
		{ text: 'Worked for 4s · All set.', tone: 'done', icon: 'check-circle-2' },
	);
});

test('dockOutlinePath generates closed SVG path with and without drawer', () => {
	const composer = { left: 0, top: 60, right: 400, bottom: 140, radius: 14 };
	const withoutDrawer = dockOutlinePath(composer, null);
	assert.ok(withoutDrawer.startsWith('M '));
	assert.ok(withoutDrawer.endsWith(' Z'));

	const withDrawer = dockOutlinePath(composer, {
		left: 20,
		top: 20,
		right: 380,
		bottom: 60,
		radius: 10,
	});
	assert.ok(withDrawer.includes('L 20 60'));
	assert.ok(withDrawer.endsWith(' Z'));
});

test('shouldStackZenComposer keeps short single-line drafts inline and stacks on overflow, newlines, or attachments', () => {
	assert.equal(
		shouldStackZenComposer({
			text: '',
			hasMediaOrQueue: false,
			cardInnerWidth: 680,
			controlsWidth: 190,
			textWidth: 0,
			inputHorizontalInset: 10,
		}),
		false,
	);

	assert.equal(
		shouldStackZenComposer({
			text: 'hello',
			hasMediaOrQueue: false,
			cardInnerWidth: 680,
			controlsWidth: 190,
			textWidth: 42,
			inputHorizontalInset: 10,
		}),
		false,
	);

	assert.equal(
		shouldStackZenComposer({
			text: 'long single line reaching controls',
			hasMediaOrQueue: false,
			cardInnerWidth: 400,
			controlsWidth: 190,
			textWidth: 210,
			inputHorizontalInset: 10,
		}),
		true,
	);

	assert.equal(
		shouldStackZenComposer({
			text: 'line1\nline2',
			hasMediaOrQueue: false,
			cardInnerWidth: 680,
			controlsWidth: 190,
			textWidth: 40,
			inputHorizontalInset: 10,
		}),
		true,
	);

	assert.equal(
		shouldStackZenComposer({
			text: '',
			hasMediaOrQueue: true,
			cardInnerWidth: 680,
			controlsWidth: 190,
			textWidth: 0,
			inputHorizontalInset: 10,
		}),
		true,
	);

	assert.equal(
		shouldStackZenComposer({
			text: 'waiting for layout',
			hasMediaOrQueue: false,
			cardInnerWidth: 0,
			controlsWidth: 0,
			textWidth: 100,
			inputHorizontalInset: 0,
		}),
		null,
	);
});

test('getTextEditingShortcut identifies clipboard and selection shortcuts while ignoring plain keys', () => {
	assert.equal(
		getTextEditingShortcut({
			key: 'c',
			ctrlKey: true,
			metaKey: false,
			altKey: false,
			shiftKey: false,
		}),
		'c',
	);
	assert.equal(
		getTextEditingShortcut({
			key: 'V',
			ctrlKey: false,
			metaKey: true,
			altKey: false,
			shiftKey: true,
		}),
		'v',
	);
	assert.equal(
		getTextEditingShortcut({
			key: 'a',
			ctrlKey: true,
			metaKey: false,
			altKey: false,
			shiftKey: false,
		}),
		'a',
	);
	assert.equal(
		getTextEditingShortcut({
			key: 'c',
			ctrlKey: true,
			metaKey: false,
			altKey: true,
			shiftKey: false,
		}),
		null,
	);
	assert.equal(
		getTextEditingShortcut({
			key: 'v',
			ctrlKey: true,
			metaKey: false,
			altKey: false,
			shiftKey: false,
			isComposing: true,
		}),
		null,
	);
	assert.equal(
		getTextEditingShortcut({
			key: 'Enter',
			ctrlKey: true,
			metaKey: false,
			altKey: false,
			shiftKey: false,
		}),
		null,
	);
});

test('Zen input forwards native undo, redo and paste without permitting workspace hotkeys', () => {
	const keys = [
		{key: 'z', ctrlKey: true, metaKey: false, shiftKey: false},
		{key: 'y', ctrlKey: true, metaKey: false, shiftKey: false},
		{key: 'Z', ctrlKey: false, metaKey: true, shiftKey: true},
		{key: 'v', ctrlKey: true, metaKey: false, shiftKey: false},
	];
	for (const key of keys) {
		const shortcut = getTextEditingShortcut({ ...key, altKey: false }, key.metaKey);
		assert.ok(shortcut);
		const calls = [];
		const event = {
			preventDefault: () => calls.push('cancel native'),
			stopImmediatePropagation: () => calls.push('isolate'),
		};
		assert.equal(isolateZenEditingEvent(event, shortcut), true);
		assert.deepEqual(calls, ['isolate']);
	}
	assert.equal(getTextEditingShortcut({ key: 'a', ctrlKey: true, metaKey: false, shiftKey: false, altKey: false }, true), null);
	assert.equal(getTextEditingShortcut({ key: 'a', ctrlKey: false, metaKey: true, shiftKey: false, altKey: false }, true), 'a');
});

test('Zen layout ignores its own measurements but reacts to real control changes', () => {
	const slot = { name: 'slot' };
	const measure = { name: 'measure' };
	const measureChild = { name: 'measure child' };
	const controls = { name: 'controls' };
	const inMeasure = (node) => node === measure || node === measureChild;
	assert.equal(shouldRefreshZenComposer([{ target: slot }, { target: measure }, { target: measureChild }], slot, inMeasure), false);
	assert.equal(shouldRefreshZenComposer([{ target: measure }, { target: controls }], slot, inMeasure), true);
});

test('Zen bar shows connection info on an empty chat and state during the first response', () => {
	const ready = { isRunning: false, requiresAction: false, pendingApprovalCount: 0 };
	const hint = { text: 'Sign in required', tone: 'action-required' };
	assert.deepEqual(resolveZenPanelPreview(ready, false, 'New chat', hint), hint);
	assert.equal(resolveZenPanelPreview({ ...ready, isRunning: true, phase: { kind: 'thinking' } }, false, 'New chat').text, 'Thinking…');
	assert.equal(resolveZenPanelPreview({ ...ready, isRunning: true, requiresAction: true }, true, 'New chat').tone, 'action-required');
	assert.equal(resolveZenPanelPreview({ ...ready, hasError: true }, true, 'New chat').tone, 'error');
	assert.equal(resolveZenPanelPreview({ ...ready, lastAgentText: '![Preview](pic.png)' }, true, 'New chat').text, 'Preview');
});
