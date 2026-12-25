import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { ChangeSetDiffGenerator } from '../src/core/transactions/diff.ts';
import { computeInlineDiffBlocks } from '../src/core/transactions/inline-blocks.ts';

function vaultWith(path, content) {
	return {
		normalizePath: (p) => p,
		async readNote({ path: p }) {
			return p === path ? { path: p, content } : null;
		},
	};
}

async function diffFor(path, content, op) {
	const generator = new ChangeSetDiffGenerator(vaultWith(path, content));
	const diff = await generator.generate({
		id: 'cs',
		createdAt: 0,
		status: 'staged',
		operations: [{ path, ...op }],
	});
	return diff.files[0];
}

const NOTE = [
	'## Thursday',
	'- [ ] Return library books',
	'- [ ] Call the landlord',
	'- [ ] Water the plants',
	'',
	'## Friday',
	'- [ ] Pick up groceries',
	'',
].join('\n');
const LINE_COUNT = NOTE.split('\n').length;

test('replace-block diff records where oldText starts in the file', async () => {
	const file = await diffFor('Week.md', NOTE, {
		type: 'replace-block',
		oldText: '- [ ] Call the landlord',
		newText: '- [x] Call the landlord',
	});
	assert.equal(file.oldStartLine, 3);
	// Chat-panel hunks stay snippet-relative.
	assert.equal(file.hunks[0].lines[0].oldLineNumber, 1);

	const blocks = computeInlineDiffBlocks(file, LINE_COUNT);
	assert.equal(blocks.length, 1);
	assert.deepEqual(blocks[0].removedLines, [3]);
	assert.equal(blocks[0].anchorLine, 3);
	assert.deepEqual(blocks[0].addedLines, ['- [x] Call the landlord']);
	assert.equal(blocks[0].showActions, true);
});

test('replace-block whose oldText starts mid-line maps to that line', async () => {
	const file = await diffFor('Week.md', NOTE, {
		type: 'replace-block',
		oldText: 'Water the plants',
		newText: 'Water the garden',
	});
	assert.equal(file.oldStartLine, 4);
	assert.deepEqual(computeInlineDiffBlocks(file, LINE_COUNT)[0].removedLines, [4]);
});

test('patch-section diff records where the section starts in the file', async () => {
	const file = await diffFor('Week.md', NOTE, {
		type: 'patch-section',
		heading: 'Friday',
		content: '- [ ] Pick up groceries\n- [ ] Book dentist',
	});
	assert.equal(file.oldStartLine, 6);

	const blocks = computeInlineDiffBlocks(file, LINE_COUNT);
	// The action bar sits under ## Friday (line 6), not under ## Thursday.
	assert.equal(blocks[0].showActions, true);
	assert.equal(blocks[0].anchorLine, 6);
	const task = blocks.find((b) => b.addedLines.includes('- [ ] Book dentist'));
	assert.ok(task);
	// Added after "- [ ] Pick up groceries" (line 7).
	assert.equal(task.anchorLine, 7);
	for (const block of blocks) {
		for (const line of block.removedLines) assert.ok(line >= 6);
		assert.ok(block.anchorLine >= 6);
	}
});

test('patch-section diff shows all of the new text, also after a heading of the same level in it', async () => {
	const file = await diffFor('Week.md', NOTE, {
		type: 'patch-section',
		heading: 'Thursday',
		content: '- [ ] Rest\n\n## Notes\n\nSlept well',
	});
	assert.equal(file.newContent, '## Thursday\n\n- [ ] Rest\n\n## Notes\n\nSlept well');
	assert.equal(file.deletions, 3);
});

test('full-file diffs keep file-relative positions without an offset', async () => {
	const file = await diffFor('Week.md', NOTE, {
		type: 'edit',
		content: NOTE.replace('Call the landlord', 'Call the plumber'),
	});
	assert.equal(file.oldStartLine, undefined);
	assert.deepEqual(computeInlineDiffBlocks(file, LINE_COUNT)[0].removedLines, [3]);
});

test('multi-hunk replace-block maps distant hunks to exact file lines with one action bar', async () => {
	const longNote =
		Array.from({ length: 30 }, (_, i) => `Line ${String(i + 1).padStart(2, '0')}`).join('\n') +
		'\n';
	const lineCount = longNote.split('\n').length;
	const file = await diffFor('Long.md', longNote, {
		type: 'replace-block',
		edits: [
			{ oldText: 'Line 26', newText: 'Line 26 revised' },
			{ oldText: 'Line 03', newText: 'Line 03 revised' },
		],
	});

	assert.equal(file.oldStartLine, undefined);
	assert.equal(file.hunks.length, 2);

	const blocks = computeInlineDiffBlocks(file, lineCount);
	assert.equal(blocks.length, 2);
	assert.deepEqual(blocks[0].removedLines, [3]);
	assert.equal(blocks[0].anchorLine, 3);
	assert.deepEqual(blocks[0].addedLines, ['Line 03 revised']);
	assert.equal(blocks[0].showActions, true);

	assert.deepEqual(blocks[1].removedLines, [26]);
	assert.equal(blocks[1].anchorLine, 26);
	assert.deepEqual(blocks[1].addedLines, ['Line 26 revised']);
	assert.equal(blocks[1].showActions, false);
});

test('multi-hunk replace-block with nearby edits places each block accurately in one hunk', async () => {
	const file = await diffFor('Week.md', NOTE, {
		type: 'replace-block',
		edits: [
			{ oldText: '- [ ] Return library books', newText: '- [x] Return library books' },
			{ oldText: '- [ ] Pick up groceries', newText: '- [x] Pick up groceries' },
		],
	});

	assert.equal(file.oldStartLine, undefined);
	const blocks = computeInlineDiffBlocks(file, LINE_COUNT);
	assert.equal(blocks.length, 2);
	assert.deepEqual(blocks[0].removedLines, [2]);
	assert.equal(blocks[0].anchorLine, 2);
	assert.deepEqual(blocks[0].addedLines, ['- [x] Return library books']);
	assert.equal(blocks[0].showActions, true);

	assert.deepEqual(blocks[1].removedLines, [7]);
	assert.equal(blocks[1].anchorLine, 7);
	assert.deepEqual(blocks[1].addedLines, ['- [x] Pick up groceries']);
	assert.equal(blocks[1].showActions, false);
});
