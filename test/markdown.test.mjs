import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { parse } from 'yaml';
import {
	extractMarkdownHeadings,
	extractSection,
	applySectionPatch,
	applyBlockReplace,
	applyMultiBlockReplace,
	MAX_MULTI_BLOCK_EDITS,
	applyAppend,
	applyFrontmatterUpdate,
	parseSimpleFrontmatter,
} from '../src/core/transactions/markdown.ts';
import { applyOperationToContent } from '../src/core/transactions/overlay.ts';

test('extractMarkdownHeadings ignores frontmatter and fenced code blocks', () => {
	const md = [
		'---',
		'title: Test',
		'# not a heading',
		'---',
		'',
		'# Title',
		'Intro text',
		'```markdown',
		'## Fake Heading Inside Fence',
		'```',
		'## Real Section',
		'Body',
		'### Sub Section',
		'Sub body',
	].join('\n');

	const headings = extractMarkdownHeadings(md);
	assert.equal(headings.length, 3);
	assert.deepEqual(
		headings.map((h) => [h.level, h.heading]),
		[
			[1, 'Title'],
			[2, 'Real Section'],
			[3, 'Sub Section'],
		],
	);
});

test('extractSection and applySectionPatch preserve surrounding sections', () => {
	const md = '# Note\n\n## Alpha\nOld alpha\n\n## Beta\nKeep beta\n';
	assert.equal(extractSection(md, 'Alpha'), '## Alpha\nOld alpha');

	const patched = applySectionPatch(md, 'Alpha', 'New alpha content');
	assert.match(patched, /## Alpha\n\nNew alpha content/);
	assert.match(patched, /## Beta\nKeep beta/);
});

test('applyBlockReplace handles exact, missing, and ambiguous matches', () => {
	const md = 'Line A\nTarget block\nLine C\n';
	const ok = applyBlockReplace(md, 'Target block', 'Updated block');
	assert.equal(ok.ok, true);
	if (ok.ok) {
		assert.equal(ok.content, 'Line A\nUpdated block\nLine C\n');
	}

	const missing = applyBlockReplace(md, 'Does not exist', 'X');
	assert.equal(missing.ok, false);
	if (!missing.ok) assert.equal(missing.reason, 'not_found');

	const dup = applyBlockReplace('foo\nbar\nfoo\n', 'foo', 'baz');
	assert.equal(dup.ok, false);
	if (!dup.ok) assert.equal(dup.reason, 'ambiguous');
});

test('applyMultiBlockReplace matches all edits against original content and splices end-to-start', () => {
	const md = [
		'# Spec',
		'Alpha target',
		'Middle unchanged',
		'Beta target',
		'Gamma target',
		'',
	].join('\n');

	// Out-of-order edits, deletion, and edit #1 inserting text that matches edit #2's oldText
	const res = applyMultiBlockReplace(md, [
		{ oldText: 'Gamma target', newText: 'Beta target (inserted)' },
		{ oldText: 'Beta target', newText: 'Beta updated' },
		{ oldText: 'Alpha target\n', newText: '' },
	]);
	assert.equal(res.ok, true);
	if (res.ok) {
		assert.equal(
			res.content,
			['# Spec', 'Middle unchanged', 'Beta updated', 'Beta target (inserted)', ''].join('\n'),
		);
	}

	// Adjacent non-overlapping spans are allowed
	const adj = applyMultiBlockReplace('foobar', [
		{ oldText: 'foo', newText: 'FOO' },
		{ oldText: 'bar', newText: 'BAR' },
	]);
	assert.equal(adj.ok, true);
	if (adj.ok) assert.equal(adj.content, 'FOOBAR');
});

test('applyMultiBlockReplace reports indexed errors for missing, ambiguous, empty, and overlapping edits', () => {
	const md = 'Line 1\nShared\nUnique A\nShared\nUnique B\n';

	const missing = applyMultiBlockReplace(md, [
		{ oldText: 'Unique A', newText: 'A2' },
		{ oldText: 'Missing text', newText: 'X' },
	]);
	assert.equal(missing.ok, false);
	if (!missing.ok) {
		assert.equal(missing.reason, 'not_found');
		assert.equal(missing.editIndex, 2);
		assert.match(missing.message, /Edit #2:/);
	}

	const ambiguous = applyMultiBlockReplace(md, [
		{ oldText: 'Unique A', newText: 'A2' },
		{ oldText: 'Shared', newText: 'S2' },
	]);
	assert.equal(ambiguous.ok, false);
	if (!ambiguous.ok) {
		assert.equal(ambiguous.reason, 'ambiguous');
		assert.equal(ambiguous.editIndex, 2);
		assert.match(ambiguous.message, /Edit #2:/);
	}

	// Overlapping self-match ("aa" in "aaa") is ambiguous
	const selfOverlap = applyMultiBlockReplace('aaa', [{ oldText: 'aa', newText: 'bb' }]);
	assert.equal(selfOverlap.ok, false);
	if (!selfOverlap.ok) assert.equal(selfOverlap.reason, 'ambiguous');

	const emptyTarget = applyMultiBlockReplace(md, [
		{ oldText: 'Unique A', newText: 'A2' },
		{ oldText: '', newText: 'X' },
	]);
	assert.equal(emptyTarget.ok, false);
	if (!emptyTarget.ok) {
		assert.equal(emptyTarget.reason, 'empty_target');
		assert.equal(emptyTarget.editIndex, 2);
	}

	// Partial overlap between edit #1 and edit #2
	const overlap = applyMultiBlockReplace('abcdef', [
		{ oldText: 'abcd', newText: '1' },
		{ oldText: 'cdef', newText: '2' },
	]);
	assert.equal(overlap.ok, false);
	if (!overlap.ok) {
		assert.equal(overlap.reason, 'overlap');
		assert.equal(overlap.editIndex, 2);
		assert.equal(overlap.conflictEditIndex, 1);
		assert.match(overlap.message, /Edit #2 overlaps with Edit #1/);
	}

	// Duplicate identical oldText is also an overlap
	const identical = applyMultiBlockReplace(md, [
		{ oldText: 'Unique A', newText: 'X' },
		{ oldText: 'Unique A', newText: 'Y' },
	]);
	assert.equal(identical.ok, false);
	if (!identical.ok) assert.equal(identical.reason, 'overlap');
});

test('applyMultiBlockReplace enforces empty and max edit count limits', () => {
	const empty = applyMultiBlockReplace('hello', []);
	assert.equal(empty.ok, false);
	if (!empty.ok) assert.equal(empty.reason, 'empty_edits');

	const lines = Array.from(
		{ length: MAX_MULTI_BLOCK_EDITS + 1 },
		(_, i) => `item-${String(i).padStart(2, '0')}`,
	).join('\n');
	const atLimit = applyMultiBlockReplace(
		lines,
		Array.from({ length: MAX_MULTI_BLOCK_EDITS }, (_, i) => ({
			oldText: `item-${String(i).padStart(2, '0')}`,
			newText: `done-${String(i).padStart(2, '0')}`,
		})),
	);
	assert.equal(atLimit.ok, true);

	const overLimit = applyMultiBlockReplace(
		lines,
		Array.from({ length: MAX_MULTI_BLOCK_EDITS + 1 }, (_, i) => ({
			oldText: `item-${String(i).padStart(2, '0')}`,
			newText: `done-${String(i).padStart(2, '0')}`,
		})),
	);
	assert.equal(overLimit.ok, false);
	if (!overLimit.ok) assert.equal(overLimit.reason, 'too_many_edits');
});

test('applyAppend appends at EOF and under a heading', () => {
	const md = '# Note\n\n## Tasks\n- Task 1\n\n## Notes\nHello\n';

	const underHeading = applyAppend(md, '- Task 2', 'Tasks');
	assert.equal(underHeading.ok, true);
	if (underHeading.ok) {
		assert.match(
			underHeading.content,
			/## Tasks\n- Task 1\n\n- Task 2\n\n## Notes/,
		);
	}

	const eof = applyAppend(md, 'Footer line');
	assert.equal(eof.ok, true);
	if (eof.ok) {
		assert.ok(eof.content.endsWith('Footer line\n'));
	}

	const badHeading = applyAppend(md, 'X', 'Nonexistent');
	assert.equal(badHeading.ok, false);
});

test('applyFrontmatterUpdate creates, updates, and removes YAML keys cleanly', () => {
	const plain = '# Title\n\nBody text\n';
	const added = applyFrontmatterUpdate(plain, {
		status: 'draft',
		tags: ['research', 'ai'],
	});
	assert.ok(
		added.startsWith(
			'---\nstatus: draft\ntags:\n  - research\n  - ai\n---\n\n# Title',
		),
	);

	const updated = applyFrontmatterUpdate(
		added,
		{ status: 'published', rating: 5 },
		['tags'],
	);
	const parsed = parseSimpleFrontmatter(updated);
	assert.equal(parsed?.status, 'published');
	assert.equal(parsed?.rating, 5);
	assert.equal(parsed?.tags, undefined);
	assert.match(updated, /Body text/);
});

test('applyFrontmatterUpdate keeps the body of a note that has frontmatter unchanged', () => {
	const tight = '---\nstatus: paused\ndue: 2026-01-01\n---\n# Vega\nBody\n';
	assert.equal(
		applyFrontmatterUpdate(tight, { status: 'active' }),
		'---\nstatus: active\ndue: 2026-01-01\n---\n# Vega\nBody\n',
	);
	const spaced = '---\nstatus: paused\n---\n\n# Vega\n';
	assert.equal(applyFrontmatterUpdate(spaced, { status: 'active' }), '---\nstatus: active\n---\n\n# Vega\n');
});

test('applyFrontmatterUpdate keeps properties whose names have spaces, accents, or quotes', () => {
	const note = [
		'---',
		'status: draft',
		'due date: 2026-01-05',
		'Ngày tạo: 2026-01-01',
		'"đã xong": false',
		"'a: b': 1",
		'people:',
		'  - "[[An]]"',
		'  - "[[Bình]]"',
		'# reviewed by hand',
		'note: |',
		'  # not a comment',
		'  two lines',
		'',
		'tags: [a, b]',
		'empty:',
		'---',
		'# Body',
		'',
	];
	const edited = (changes) => note.flatMap((line, i) => changes[i] ?? [line]).join('\n');
	const md = note.join('\n');

	// Only the lines of the property that is set or removed change.
	assert.equal(applyFrontmatterUpdate(md, { status: 'done' }), edited({ 1: ['status: done'] }));
	assert.equal(applyFrontmatterUpdate(md, { 'due date': '2026-02-01' }), edited({ 2: ['due date: 2026-02-01'] }));
	assert.equal(applyFrontmatterUpdate(md, undefined, ['status']), edited({ 1: [] }));
	assert.equal(applyFrontmatterUpdate(md, undefined, ['Ngày tạo']), edited({ 3: [] }));
	assert.equal(applyFrontmatterUpdate(md, undefined, ['đã xong', 'a: b']), edited({ 4: [], 5: [] }));
	assert.equal(applyFrontmatterUpdate(md, { people: ['[[An]]'] }), edited({ 6: ['people:', '  - "[[An]]"'], 7: [], 8: [] }));
	assert.equal(applyFrontmatterUpdate(md, undefined, ['people']), edited({ 6: [], 7: [], 8: [] }));
	assert.equal(applyFrontmatterUpdate(md, { tags: [] }), edited({ 14: ['tags: []'] }));
	assert.equal(applyFrontmatterUpdate(md, { empty: 1 }), edited({ 15: ['empty: 1'] }));
	assert.equal(applyFrontmatterUpdate(md, { 'mức độ': 2 }), edited({ 15: ['empty:', 'mức độ: 2'] }));
	// The same accented name, stored decomposed.
	assert.equal(
		applyFrontmatterUpdate(md, { ['Ngày tạo'.normalize('NFD')]: '2026-03-03' }),
		edited({ 3: ['Ngày tạo: 2026-03-03'] }),
	);
});

test('applyFrontmatterUpdate sets a property that is listed twice once', () => {
	const md = '---\ndue date: 1\nstatus: a\ndue date: 2\n---\nBody\n';
	assert.equal(applyFrontmatterUpdate(md, { 'due date': 3 }), '---\ndue date: 3\nstatus: a\n---\nBody\n');
	assert.equal(applyFrontmatterUpdate(md, undefined, ['due date']), '---\nstatus: a\n---\nBody\n');
});

test('applyFrontmatterUpdate writes values that read back as they were given', () => {
	const values = {
		'due date': '- x',
		quote: 'He said: "no" # really',
		lines: 'first\n---\n- second',
		link: '[[Note|alias]]',
		number: '007',
		nested: { a: [1, 'two'], b: null },
		long: 'word '.repeat(60).trim(),
	};
	const updated = applyFrontmatterUpdate('---\nstatus: a\n---\nBody\n', values);
	const [, yaml, body] = /^---\n([^]*?\n)---\n([^]*)$/.exec(updated);
	assert.deepEqual(parse(yaml), { status: 'a', ...values });
	assert.equal(body, 'Body\n');
	assert.match(updated, /^long: word .* word$/m, 'long text is not folded');
});

test('applyFrontmatterUpdate keeps Windows line breaks', () => {
	assert.equal(
		applyFrontmatterUpdate('---\r\ndue date: 1\r\nstatus: a\r\n---\r\nBody\r\n', { status: 'b', tags: ['x'] }),
		'---\r\ndue date: 1\r\nstatus: b\r\ntags:\r\n  - x\r\n---\r\nBody\r\n',
	);
});

test('applyFrontmatterUpdate removes the frontmatter with its last property', () => {
	assert.equal(applyFrontmatterUpdate('---\ndue date: 1\n---\n\n# Body\n', undefined, ['due date']), '# Body\n');
	assert.equal(applyFrontmatterUpdate('---\n---\nBody\n', { a: 1 }), '---\na: 1\n---\nBody\n');
	assert.equal(applyFrontmatterUpdate('# Body\n', undefined, ['a']), '# Body\n');
});

test('update-frontmatter refuses frontmatter it cannot read instead of rewriting it', () => {
	for (const yaml of ['title: Plan: part 2\nstatus: a', 'just some text', '- a\n- b', '{status: a}']) {
		const result = applyOperationToContent(`---\n${yaml}\n---\nBody\n`, {
			type: 'update-frontmatter',
			path: 'Note.md',
			set: { status: 'b' },
		});
		assert.equal(result.ok, false, yaml);
		assert.equal(result.code, 'invalid_content');
		assert.match(result.message, /replace_block/);
	}
});

test('applySectionPatch keeps the heading when the new text starts with a subheading or a tag', () => {
	const md = '# Note\n\n## Tasks\n\nold\n\n## Notes\n\nkeep\n';
	const patched = (text) => applySectionPatch(md, 'Tasks', text);
	assert.equal(patched('### Today\n\n- a'), '# Note\n\n## Tasks\n\n### Today\n\n- a\n\n## Notes\n\nkeep\n');
	assert.equal(patched('#urgent call An'), '# Note\n\n## Tasks\n\n#urgent call An\n\n## Notes\n\nkeep\n');
	assert.equal(patched('## Later\n\n- a'), '# Note\n\n## Tasks\n\n## Later\n\n- a\n\n## Notes\n\nkeep\n');
	// Text that repeats the heading, at any level, does not add it twice.
	assert.equal(patched('## Tasks\n- a'), '# Note\n\n## Tasks\n- a\n\n## Notes\n\nkeep\n');
	assert.equal(patched('# tasks\n\n- a'), '# Note\n\n## Tasks\n\n- a\n\n## Notes\n\nkeep\n');
});

test('section edits refuse a heading the note has more than once', () => {
	const md = '# Log\n\n## Monday\n\n### Done\n\n- a\n\n## Tuesday\n\n### Done\n\n- b\n';
	for (const type of ['patch-section', 'append']) {
		const result = applyOperationToContent(md, { type, path: 'Log.md', heading: 'Done', content: '- c' });
		assert.equal(result.ok, false, type);
		assert.equal(result.code, 'ambiguous_match');
		assert.match(result.message, /more than one heading "Done".*replace_block/);
		assert.equal(applyOperationToContent(md, { type, path: 'Log.md', heading: 'Tuesday', content: '- c' }).ok, true);
	}
});
