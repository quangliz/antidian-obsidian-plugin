import test from 'node:test';
import assert from 'node:assert/strict';
import {
	compactOutline,
	formatHeading,
	localDate,
	parseHeading,
	toListedNote,
	toSearchHit,
	withoutEmptyLists,
} from '../src/core/tools/results.ts';
import {
	createGetNoteOutlineTool,
	createListNotesTool,
	createReadNoteTool,
	createSearchNotesTool,
} from '../src/core/tools/index.ts';

test('list_notes entries keep the path and a readable date, not basename or epoch times', () => {
	const mtime = new Date(2026, 11, 3, 23, 59).getTime();
	assert.deepEqual(toListedNote({ path: 'A/B.md', basename: 'B', mtime }), { path: 'A/B.md', modified: '2026-12-03' });
	assert.deepEqual(
		toListedNote({ path: 'B.md', basename: 'B', mtime, tags: ['#x'], properties: { status: 'draft' } }),
		{ path: 'B.md', modified: '2026-12-03', tags: ['#x'], properties: { status: 'draft' } },
	);
	assert.deepEqual(toListedNote({ path: 'C.md', basename: 'C', mtime, tags: [], properties: {} }), {
		path: 'C.md',
		modified: '2026-12-03',
	});
	assert.equal(localDate(new Date(2027, 0, 9).getTime()), '2027-01-09');
});

test('outline headings are one line each and read back the same', () => {
	const h = { heading: 'Risks', level: 2, line: 18 };
	assert.equal(formatHeading(h), '## Risks (line 18)');
	assert.deepEqual(parseHeading('## Risks (line 18)'), { heading: 'Risks', level: 2 });
	assert.deepEqual(parseHeading('# A (line 2) (line 9)'), { heading: 'A (line 2)', level: 1 });
	assert.deepEqual(parseHeading({ heading: 'Old form', level: 3, line: 1 }), { heading: 'Old form', level: 3 });
	assert.equal(parseHeading('no heading'), null);
});

test('compactOutline drops the read time and empty fields', () => {
	const outline = compactOutline({
		path: 'N.md',
		headings: [{ heading: 'N', level: 1, line: 1 }],
		frontmatter: {},
		tags: [],
		outgoingLinks: ['M'],
		backlinks: [],
		mtime: 1797704052401,
		charCount: 40,
	});
	assert.deepEqual(outline, { path: 'N.md', outgoingLinks: ['M'], charCount: 40, headings: ['# N (line 1)'] });
});

test('search hits leave out the score; other empty lists go too', () => {
	assert.deepEqual(toSearchHit({ path: 'a.md', snippet: 's', score: 9, matchType: 'text' }), {
		path: 'a.md',
		snippet: 's',
		matchType: 'text',
	});
	assert.deepEqual(withoutEmptyLists({ a: [], b: [1], c: 0, d: '' }), { b: [1], c: 0, d: '' });
});

test('read tools send the compact shapes but still record read times', async () => {
	const mtimes = new Map();
	const ctx = { recordReadMtime: (p, t) => mtimes.set(p, t) };
	const vault = {
		readNote: async ({ path }) => ({ path, content: 'Body', mtime: 7 }),
		getNoteOutline: async (path) => ({ path, headings: [], tags: [], outgoingLinks: [], backlinks: [], mtime: 8, charCount: 4 }),
		listNotes: async () => [{ path: 'a.md', basename: 'a', mtime: new Date(2026, 0, 2).getTime() }],
		searchNotes: async () => [{ path: 'a.md', snippet: 'x', score: 3, matchType: 'title' }],
	};
	assert.deepEqual(await createReadNoteTool(vault).execute({ path: 'n.md' }, ctx), { path: 'n.md', content: 'Body' });
	assert.equal(mtimes.get('n.md'), 7);
	assert.deepEqual(await createGetNoteOutlineTool(vault).execute({ path: 'o.md' }, ctx), {
		path: 'o.md',
		charCount: 4,
		headings: [],
	});
	assert.equal(mtimes.get('o.md'), 8);
	assert.deepEqual(await createListNotesTool(vault).execute({}), [{ path: 'a.md', modified: '2026-01-02' }]);
	assert.deepEqual(await createSearchNotesTool(vault).execute({ query: 'x' }), [{ path: 'a.md', snippet: 'x', matchType: 'title' }]);
});
