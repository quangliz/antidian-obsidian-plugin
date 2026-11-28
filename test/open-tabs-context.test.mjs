import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { ContextCompiler, MAX_OPEN_NOTES } from '../src/core/context/compiler.ts';

const outlines = {
	'Projects/App.md': { tags: ['#project'], headings: [{ heading: 'Goals', level: 2, line: 1 }, { heading: 'Risks', level: 2, line: 5 }] },
	'Inbox.md': { tags: [], headings: [] },
};

function compiler() {
	const asked = [];
	const vaultService = {
		async getNoteOutline(path) {
			asked.push(path);
			if (path === 'Broken.md') throw new Error('boom');
			const o = outlines[path];
			return o ? { path, frontmatter: undefined, outgoingLinks: [], backlinks: [], charCount: 1, ...o } : null;
		},
	};
	return { compiler: new ContextCompiler({ vaultService }), asked };
}

test('open tabs are described as outlines, once, and listed as context', async () => {
	const { compiler: c } = compiler();
	const first = await c.compile('hi', {
		activeFile: 'Daily.md',
		openFiles: ['Projects/App.md', 'Inbox.md', 'Daily.md', 'Inbox.md'],
	});
	assert.match(
		first.context,
		/\[Other Notes Open in Tabs \(outlines only; read one with read_note if it matters\):\n- \[\[App\]\] \(path: Projects\/App\.md\) — tags: #project; headings: Goals \| Risks\n- \[\[Inbox\]\] \(path: Inbox\.md\)\n\]/,
	);
	assert.doesNotMatch(first.context, /\[\[Daily\]\] \(path: Daily\.md\)\n/, 'the active note is not listed again');
	assert.deepEqual(
		first.contextRefs.filter((r) => r.reason === 'Open tab').map((r) => r.path),
		['Projects/App.md', 'Inbox.md'],
	);

	const same = await c.compile('again', { activeFile: 'Daily.md', openFiles: ['Inbox.md', 'Projects/App.md'] });
	assert.equal(same.context, undefined, 'nothing new to send');

	// Switching to a tab that was already open sends the new active note, not the list.
	const switched = await c.compile('switch', { activeFile: 'Inbox.md', openFiles: ['Projects/App.md', 'Daily.md'] });
	assert.match(switched.context, /Current Active Note: \[\[Inbox\]\]/);
	assert.doesNotMatch(switched.context, /Other Notes Open/);

	const closed = await c.compile('closed one', { activeFile: 'Inbox.md', openFiles: ['Daily.md'] });
	assert.match(closed.context, /Other Notes Open in Tabs[\s\S]*\[\[Daily\]\]/);
});

test('without open tabs (setting off) nothing is added', async () => {
	const { compiler: c, asked } = compiler();
	const res = await c.compile('hi', { openFiles: [] });
	assert.equal(res.context, undefined);
	const off = await c.compile('hi', {});
	assert.equal(off.context, undefined);
	assert.deepEqual(asked, []);
});

test('lists at most MAX_OPEN_NOTES tabs and survives a failing outline', async () => {
	const { compiler: c } = compiler();
	const many = ['Broken.md', ...Array.from({ length: 12 }, (_, i) => `N${i}.md`)];
	const res = await c.compile('hi', { openFiles: many });
	const listed = res.context.split('\n').filter((l) => l.startsWith('- [['));
	assert.equal(listed.length, MAX_OPEN_NOTES);
	assert.equal(listed[0], '- [[Broken]] (path: Broken.md)');
});

test('compact and reset make the tabs be described again', async () => {
	const { compiler: c } = compiler();
	const ctx = { openFiles: ['Inbox.md'] };
	assert.ok((await c.compile('hi', ctx)).context);
	assert.equal((await c.compile('/compact', ctx)).context, undefined);
	assert.match((await c.compile('next', ctx)).context, /Other Notes Open/);
	c.reset();
	assert.match((await c.compile('fresh', ctx)).context, /Other Notes Open/);
});
