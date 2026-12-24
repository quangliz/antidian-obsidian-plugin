import './ts-resolve.mjs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import assert from 'node:assert/strict';
import { FileView, MarkdownView, WorkspaceWindow } from './workspace-obsidian-stub.mjs';

// The adapter's runtime dependencies are Obsidian only; stub the small public
// Workspace/View surface so these integration tests run outside the desktop app.
const obsidianStub = new URL('./workspace-obsidian-stub.mjs', import.meta.url).href;
const hook = registerHooks({
	resolve(specifier, context, nextResolve) {
		if (specifier === 'obsidian' && context.parentURL?.endsWith('/obsidian/adapters/workspace.ts')) {
			return { url: obsidianStub, shortCircuit: true };
		}
		return nextResolve(specifier, context);
	},
});
const { ObsidianWorkspaceAdapter } = await import('../src/obsidian/adapters/workspace.ts');
hook.deregister();

function eventTarget() {
	const callbacks = new Map();
	return {
		on(name, cb) {
			const group = callbacks.get(name) ?? new Set();
			group.add(cb);
			callbacks.set(name, group);
			return [name, cb];
		},
		off(name, cb) { callbacks.get(name)?.delete(cb); },
		emit(name, ...args) { for (const cb of callbacks.get(name) ?? []) cb(...args); },
		count() { return [...callbacks.values()].reduce((sum, group) => sum + group.size, 0); },
	};
}

function makeDocument() {
	const d = eventTarget();
	const w = eventTarget();
	const frames = new Map();
	const timers = new Map();
	let seq = 0;
	const doc = { addEventListener: d.on, removeEventListener: d.off, count: d.count, getSelection: () => null };
	const win = {
		document: doc, setInterval(cb) { timers.set(++seq, cb); return seq; },
		clearInterval(id) { timers.delete(id); },
		requestAnimationFrame(cb) { frames.set(++seq, cb); return seq; },
		cancelAnimationFrame(id) { frames.delete(id); },
		addEventListener: w.on, removeEventListener: w.off,
		timers, frames,
	};
	doc.defaultView = win;
	return { doc, win };
}

test('workspace switches Canvas to Markdown without carrying old cards and cleans up popouts', () => {
	const main = makeDocument();
	const popout = makeDocument();
	const events = eventTarget();
	const root = {};
	const popRoot = new WorkspaceWindow();
	let cardText = 'Old card';
	let textSelection = 'note text';
	const canvasLeaf = {
		getRoot: () => popRoot,
		view: Object.assign(new FileView(), {
			getViewType: () => 'canvas',
			containerEl: { ownerDocument: popout.doc, isConnected: true },
			file: { path: 'Board.canvas' },
			canvas: { selection: new Set([{ getData: () => ({ id: 'a', text: cardText }) }]) },
		}),
	};
	const markdown = new MarkdownView();
	Object.assign(markdown, {
		getMode: () => 'source',
		getViewType: () => 'markdown',
		containerEl: { ownerDocument: main.doc, isConnected: true },
		file: { path: 'Note.md' },
		editor: { getSelection: () => textSelection, getCursor: () => ({ line: 0, ch: 0 }) },
	});
	const noteLeaf = { getRoot: () => root, view: markdown };
	const sidebar = {
		getRoot: () => root,
		view: { getViewType: () => 'antidian-sidebar' },
	};
	let current = canvasLeaf;
	const workspace = {
		containerEl: { ownerDocument: main.doc }, rootSplit: root,
		on: events.on, offref: (ref) => events.off(...ref),
		getMostRecentLeaf: () => current,
		iterateAllLeaves: (cb) => [canvasLeaf, noteLeaf].forEach(cb),
	};
	const adapter = new ObsidianWorkspaceAdapter({ workspace });
	const observed = [];
	const unsubscribe = adapter.onContextChange((context) => observed.push(context));
	try {
		assert.ok(popout.doc.count() > 0);
		assert.match(observed.at(-1).canvasSelection.nodeSummaries[0], /Old card/);
		// An open canvas is the active file, as any open file is; only its cards are a selection.
		assert.equal(observed.at(-1).activeFile, 'Board.canvas');
		assert.equal(observed.at(-1).selection, undefined);
		assert.equal(main.win.timers.size, 1);
		cardText = 'Fresh card';
		for (const tick of main.win.timers.values()) tick();
		assert.match(observed.at(-1).canvasSelection.nodeSummaries[0], /Fresh card/);
		events.emit('active-leaf-change', sidebar);
		assert.equal(observed.at(-1).canvasSelection.canvasPath, 'Board.canvas');
		current = noteLeaf;
		events.emit('active-leaf-change', current);
		assert.equal(observed.at(-1).canvasSelection, undefined);
		assert.equal(observed.at(-1).selection, 'note text');
		assert.equal(main.win.timers.size, 0);
		const seen = observed.length;
		events.emit('file-open');
		assert.equal(observed.length, seen, 'an unchanged context is not sent again');
		textSelection = '';
		events.emit('editor-change', markdown.editor);
		events.emit('editor-change', markdown.editor);
		assert.equal(observed.length, seen, 'typing waits for the next frame');
		assert.equal(main.win.frames.size, 1, 'one frame for any number of keystrokes');
		for (const [id, frame] of main.win.frames) {
			main.win.frames.delete(id);
			frame();
		}
		assert.equal(observed.at(-1).selection, undefined);
		events.emit('window-close', popRoot, popout.win);
		assert.equal(popout.doc.count(), 0);
	} finally {
		unsubscribe();
		adapter.destroy();
	}
	assert.equal(main.doc.count(), 0);
	assert.equal(main.win.frames.size, 0);
	assert.equal(events.count(), 0);
	assert.deepEqual(adapter.getActiveContext(), {});
});

test('workspace tracks Excalidraw element selections, enriches bound labels, and clears on switch', () => {
	const main = makeDocument();
	const events = eventTarget();
	const root = {};
	let selectedElementIds = { 'rect-1': true, 'frame-1': true };
	let labelText = 'API Gateway';
	const excalidrawLeaf = {
		getRoot: () => root,
		view: Object.assign(new FileView(), {
			getViewType: () => 'excalidraw',
			containerEl: { ownerDocument: main.doc, isConnected: true },
			file: { path: 'Drawings/arch.excalidraw.md' },
			excalidrawAPI: {
				getAppState: () => ({ selectedElementIds }),
				getSceneElements: () => [
					{ id: 'rect-1', type: 'rectangle', isDeleted: false },
					{ id: 'text-1', type: 'text', containerId: 'rect-1', text: labelText, isDeleted: false },
					{ id: 'frame-1', type: 'frame', name: 'Backend', isDeleted: false },
					{ id: 'deleted-1', type: 'ellipse', isDeleted: true },
				],
			},
		}),
	};
	const markdown = new MarkdownView();
	Object.assign(markdown, {
		getMode: () => 'source',
		getViewType: () => 'markdown',
		containerEl: { ownerDocument: main.doc, isConnected: true },
		file: { path: 'Notes/spec.md' },
		editor: { getSelection: () => '', getCursor: () => ({ line: 0, ch: 0 }) },
	});
	const noteLeaf = { getRoot: () => root, view: markdown };
	const sidebar = {
		getRoot: () => root,
		view: { getViewType: () => 'antidian-sidebar' },
	};
	let current = excalidrawLeaf;
	const workspace = {
		containerEl: { ownerDocument: main.doc },
		rootSplit: root,
		on: events.on,
		offref: (ref) => events.off(...ref),
		getMostRecentLeaf: () => current,
		iterateAllLeaves: (cb) => [excalidrawLeaf, noteLeaf].forEach(cb),
	};
	const adapter = new ObsidianWorkspaceAdapter({ workspace });
	const observed = [];
	const unsubscribe = adapter.onContextChange((context) => observed.push(context));
	try {
		assert.equal(observed.at(-1).activeFile, 'Drawings/arch.excalidraw.md');
		assert.deepEqual(observed.at(-1).excalidrawSelection, {
			filePath: 'Drawings/arch.excalidraw.md',
			elementIds: ['rect-1', 'frame-1'],
			elementSummaries: [
				'- rect-1 (rectangle): API Gateway',
				'- frame-1 (frame): Backend',
			],
			totalCount: 2,
		});
		assert.equal(main.win.timers.size, 1);

		// Polling detects updated bound label text
		labelText = 'Edge Proxy';
		for (const tick of main.win.timers.values()) tick();
		assert.match(observed.at(-1).excalidrawSelection.elementSummaries[0], /Edge Proxy/);

		// Focusing sidebar keeps the Excalidraw selection
		events.emit('active-leaf-change', sidebar);
		assert.equal(observed.at(-1).excalidrawSelection.filePath, 'Drawings/arch.excalidraw.md');

		// Clearing selection on the board removes the selection pill
		selectedElementIds = {};
		for (const tick of main.win.timers.values()) tick();
		assert.equal(observed.at(-1).excalidrawSelection, undefined);

		// Switching to Markdown stops the selection polling timer
		current = noteLeaf;
		events.emit('active-leaf-change', current);
		assert.equal(observed.at(-1).excalidrawSelection, undefined);
		assert.equal(main.win.timers.size, 0);
	} finally {
		unsubscribe();
		adapter.destroy();
	}
	assert.equal(main.doc.count(), 0);
	assert.equal(events.count(), 0);
});

test('workspace does no work on editor events while no conversation tab listens', () => {
	const main = makeDocument();
	const events = eventTarget();
	const root = {};
	let reads = 0;
	const markdown = new MarkdownView();
	Object.assign(markdown, {
		getMode: () => 'source',
		getViewType: () => 'markdown',
		containerEl: { ownerDocument: main.doc, isConnected: true },
		file: { path: 'Note.md' },
		editor: { getSelection: () => { reads++; return ''; }, getCursor: () => ({ line: 0, ch: 0 }) },
	});
	const leaf = { getRoot: () => root, view: markdown };
	const workspace = {
		containerEl: { ownerDocument: main.doc }, rootSplit: root,
		on: events.on, offref: (ref) => events.off(...ref),
		getMostRecentLeaf: () => leaf,
		iterateAllLeaves: (cb) => [leaf].forEach(cb),
	};
	const adapter = new ObsidianWorkspaceAdapter({ workspace });
	try {
		events.emit('active-leaf-change', leaf);
		events.emit('editor-change', markdown.editor);
		for (const frame of main.win.frames.values()) frame();
		assert.equal(reads, 0);
		assert.equal(adapter.getActiveContext().activeFile, 'Note.md', 'still read on demand');
	} finally {
		adapter.destroy();
	}
});

test('an ignored note gives no context, and a rule change is told to listeners', () => {
	const main = makeDocument();
	const events = eventTarget();
	const root = {};
	const markdown = new MarkdownView();
	Object.assign(markdown, {
		getMode: () => 'source',
		getViewType: () => 'markdown',
		containerEl: { ownerDocument: main.doc, isConnected: true },
		file: { path: 'Private/Diary.md' },
		editor: { getSelection: () => 'a secret', getCursor: () => ({ line: 0, ch: 0 }) },
	});
	const leaf = { getRoot: () => root, view: markdown };
	const tabs = ['Private/Diary.md', 'Private/Other.md', 'Home.md'];
	const workspace = {
		containerEl: { ownerDocument: main.doc }, rootSplit: root,
		on: events.on, offref: (ref) => events.off(...ref),
		getMostRecentLeaf: () => leaf,
		iterateAllLeaves: (cb) => [leaf].forEach(cb),
		iterateRootLeaves: (cb) =>
			tabs.forEach((file) => cb({ getViewState: () => ({ type: 'markdown', state: { file } }) })),
	};
	let hidden = false;
	const adapter = new ObsidianWorkspaceAdapter({ workspace }, {
		includeOpenTabs: () => true,
		ignored: { ignores: (path) => hidden && path.startsWith('Private/') },
	});
	const observed = [];
	const unsubscribe = adapter.onContextChange((context) => observed.push(context));
	try {
		assert.equal(observed.at(-1).selection, 'a secret');
		hidden = true;
		adapter.refresh();
		assert.equal(observed.at(-1).activeFile, undefined);
		assert.equal(observed.at(-1).selection, undefined);
		assert.equal(observed.at(-1).ignoredFile, 'Private/Diary.md');
		assert.deepEqual(adapter.getActiveContext().openFiles, ['Home.md']);
	} finally {
		unsubscribe();
		adapter.destroy();
	}
});
