import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
	filteredProperties,
	isEmptyNoteFilter,
	matchesNoteFilter,
	parseDateBound,
	parseNoteFilter,
} from '../src/core/note-filter.ts';
import { createListNotesTool } from '../src/core/tools/index.ts';

const note = (frontmatter, mtime = new Date(2026, 10, 20, 12).getTime()) => ({ frontmatter, mtime });

test('parseDateBound reads days as local midnight and ISO date-times', () => {
	assert.equal(parseDateBound('2026-11-28', 'x'), new Date(2026, 10, 28).getTime());
	assert.equal(parseDateBound('2026-11-28T10:00:00Z', 'x'), Date.parse('2026-11-28T10:00:00Z'));
	assert.equal(parseDateBound(undefined, 'x'), undefined);
	assert.equal(parseDateBound('', 'x'), undefined);
	assert.throws(() => parseDateBound('last week', 'modifiedAfter'), /modifiedAfter "last week" is not a date/);
	assert.throws(() => parseDateBound(20261128, 'modifiedBefore'), /must be a date string/);
});

test('parseNoteFilter keeps only well-formed parts', () => {
	const filter = parseNoteFilter({
		where: { status: 'draft', priority: 2, done: false, nested: { a: 1 }, '': 'x' },
		hasProperties: ['due', 3, ''],
		modifiedAfter: '2026-11-01',
	});
	assert.deepEqual(filter.where, { status: 'draft', priority: 2, done: false });
	assert.deepEqual(filter.hasProperties, ['due']);
	assert.equal(filter.modifiedAfter, new Date(2026, 10, 1).getTime());
	assert.equal(filter.modifiedBefore, undefined);

	assert.equal(isEmptyNoteFilter(parseNoteFilter({ where: 'status=draft', hasProperties: [] })), true);
	assert.equal(isEmptyNoteFilter(filter), false);
});

test('where compares as text ignoring case, list items, and links', () => {
	const fm = {
		Status: 'Draft',
		priority: 2,
		done: false,
		aliases: ['Weekly', 'Review'],
		project: '[[Apps/Antidian|Antidian]]',
	};
	const ok = (where) => matchesNoteFilter(note(fm), { where });
	assert.equal(ok({ status: 'draft' }), true);
	assert.equal(ok({ priority: '2' }), true);
	assert.equal(ok({ priority: 2 }), true);
	assert.equal(ok({ done: false }), true);
	assert.equal(ok({ done: 'false' }), true);
	assert.equal(ok({ aliases: 'review' }), true);
	assert.equal(ok({ project: 'Apps/Antidian' }), true);
	assert.equal(ok({ project: '[[Apps/Antidian]]' }), true);
	assert.equal(ok({ status: 'done' }), false);
	assert.equal(ok({ missing: 'x' }), false);
	assert.equal(ok({ status: 'draft', priority: 3 }), false);
	assert.equal(matchesNoteFilter(note(undefined), { where: { status: 'draft' } }), false);
});

test('hasProperties needs a non-empty value', () => {
	const fm = { due: '2026-12-01', empty: '', none: null, list: [] };
	assert.equal(matchesNoteFilter(note(fm), { hasProperties: ['due'] }), true);
	assert.equal(matchesNoteFilter(note(fm), { hasProperties: ['DUE'] }), true);
	for (const key of ['empty', 'none', 'list', 'missing']) {
		assert.equal(matchesNoteFilter(note(fm), { hasProperties: [key] }), false, key);
	}
});

test('modified range is inclusive at the start and exclusive at the end', () => {
	const at = new Date(2026, 10, 20).getTime();
	const filter = { modifiedAfter: at, modifiedBefore: at + 1000 };
	assert.equal(matchesNoteFilter(note({}, at), filter), true);
	assert.equal(matchesNoteFilter(note({}, at - 1), filter), false);
	assert.equal(matchesNoteFilter(note({}, at + 1000), filter), false);
});

test('filteredProperties returns the filtered keys present on the note', () => {
	const fm = { Status: 'draft', due: '2026-12-01', other: 1 };
	assert.deepEqual(
		filteredProperties(fm, { where: { status: 'draft' }, hasProperties: ['due', 'owner'] }),
		{ status: 'draft', due: '2026-12-01' },
	);
	assert.equal(filteredProperties(fm, {}), undefined);
});

test('list_notes passes parsed filters to the vault and reports bad dates', async () => {
	let received;
	const tool = createListNotesTool({
		listNotes: async (params) => {
			received = params;
			return [];
		},
	});
	await tool.execute({
		folder: 'Projects',
		where: { status: 'active', bad: [1] },
		hasProperties: ['due'],
		modifiedBefore: '2026-11-28',
	});
	assert.equal(received.folder, 'Projects');
	assert.deepEqual(received.where, { status: 'active' });
	assert.deepEqual(received.hasProperties, ['due']);
	assert.equal(received.modifiedBefore, new Date(2026, 10, 28).getTime());
	assert.equal(received.sortBy, 'mtime');

	await assert.rejects(() => tool.execute({ modifiedAfter: 'yesterday' }), /not a date/);
});
