import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { EditorState } from '@codemirror/state';
import {
	getSelectionHighlightExtension,
	hideDomSelectionHighlight, hideEditorSelectionHighlight,
	showDomSelectionHighlight, showEditorSelectionHighlight,
} from '../src/obsidian/editor/selection-highlight.ts';

function simulatedWindow() {
	const frames = new Map();
	let next = 0;
	return {
		frames,
		requestAnimationFrame(fn) { frames.set(++next, fn); return next; },
		cancelAnimationFrame(id) { frames.delete(id); },
		flush() { for (const [id, fn] of [...frames]) { if (frames.delete(id)) fn(); } },
	};
}

test('editor highlighting never installs an extension outside its registration', () => {
	const win = simulatedWindow();
	let dispatches = 0;
	const view = {
		state: EditorState.create({ doc: 'example' }),
		dom: { isConnected: true, ownerDocument: { defaultView: win } },
		dispatch() { dispatches++; },
	};
	showEditorSelectionHighlight(view, 0, 3);
	assert.equal(win.frames.size, 0);
	assert.equal(dispatches, 0);
});

test('hide and unload cancel a pending editor highlight retry', () => {
	const win = simulatedWindow();
	const field = getSelectionHighlightExtension();
	let locked = true;
	const view = {
		state: EditorState.create({ doc: 'example', extensions: [field] }),
		dom: { isConnected: true, ownerDocument: { defaultView: win } },
		dispatch(spec) {
			if (locked) throw new Error('editor is updating');
			this.state = this.state.update(spec).state;
		},
	};
	showEditorSelectionHighlight(view, 0, 3);
	assert.equal(win.frames.size, 1);
	hideEditorSelectionHighlight(view);
	assert.equal(win.frames.size, 0);
	locked = false;
	win.flush();
	assert.equal(view.state.field(field).size, 0);
	showEditorSelectionHighlight(view, 1, 4);
	assert.equal(view.state.field(field).size, 1);
	locked = true;
	hideEditorSelectionHighlight(view, false);
	assert.equal(win.frames.size, 0);
});

test('switching a Reading View highlight clears the old window registry', () => {
	const windows = [new Map(), new Map()];
	const ranges = windows.map((highlights) => {
		const doc = { defaultView: { CSS: { highlights }, Highlight: class {
			constructor(...ranges) { this.ranges = ranges; }
		} } };
		const node = { isConnected: true, ownerDocument: doc };
		return { startContainer: node, endContainer: node };
	});
	try {
		showDomSelectionHighlight([ranges[0]]);
		assert.equal(windows[0].size, 1);
		showDomSelectionHighlight([ranges[1]]);
		assert.equal(windows[0].size, 0);
		assert.equal(windows[1].size, 1);
	} finally {
		hideDomSelectionHighlight();
	}
	assert.equal(windows[1].size, 0);
});
