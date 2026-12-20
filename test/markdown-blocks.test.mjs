import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
	collapseUnchangedBlocks,
	computeBlockDiff,
	diffMarkdownBlocks,
	mergeWordDiffMarkdown,
	splitMarkdownBlocks,
} from '../src/core/transactions/markdown-blocks.ts';

const kinds = (blocks) => blocks.map((b) => b.kind);

test('splitMarkdownBlocks keeps fences, math, frontmatter, and tables whole', () => {
	const text = [
		'---',
		'tags: [a]',
		'---',
		'# Title',
		'Intro line one',
		'line two',
		'',
		'```mermaid',
		'graph TD',
		'',
		'  A --> B',
		'```',
		'- one',
		'- two',
		'',
		'| a | b |',
		'| - | - |',
		'',
		'$$',
		'x^2',
		'$$',
		'> quote',
		'',
		'---',
		'after rule',
	].join('\n');
	const blocks = splitMarkdownBlocks(text);
	assert.deepEqual(kinds(blocks), [
		'frontmatter',
		'heading',
		'paragraph',
		'fence',
		'list',
		'list',
		'table',
		'math',
		'quote',
		'rule',
		'paragraph',
	]);
	assert.equal(blocks[4].text, '- one');
	const fence = blocks[3];
	assert.equal(fence.lang, 'mermaid');
	assert.equal(fence.body, 'graph TD\n\n  A --> B');
});

test('splitMarkdownBlocks keeps an unclosed fence to the end', () => {
	const blocks = splitMarkdownBlocks('text\n~~~py\nprint(1)\n\nstill code');
	assert.deepEqual(kinds(blocks), ['paragraph', 'fence']);
	assert.equal(blocks[1].body, 'print(1)\n\nstill code');
});

test('diffMarkdownBlocks pairs an edited mermaid block as changed', () => {
	const before = splitMarkdownBlocks('# A\n\n```mermaid\ngraph TD\nA-->B\n```\n\nend');
	const after = splitMarkdownBlocks('# A\n\n```mermaid\ngraph TD\nA-->C\n```\n\nend');
	const diff = diffMarkdownBlocks(before, after);
	assert.deepEqual(
		diff.map((e) => e.type),
		['same', 'changed', 'same'],
	);
	assert.equal(diff[1].after.lang, 'mermaid');
});

test('diffMarkdownBlocks reports added and removed blocks of different kinds', () => {
	const diff = diffMarkdownBlocks(splitMarkdownBlocks('a\n\nold para'), splitMarkdownBlocks('a\n\n- new item'));
	assert.deepEqual(
		diff.map((e) => e.type),
		['same', 'removed', 'added'],
	);
});

test('collapseUnchangedBlocks keeps one block of context and folds the rest', () => {
	const before = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'].join('\n\n');
	const after = ['p1', 'p2', 'p3', 'p4 changed', 'p5', 'p6'].join('\n\n');
	const diff = computeBlockDiff(before, after);
	assert.deepEqual(
		diff.map((e) => e.type),
		['skip', 'same', 'changed', 'same', 'skip'],
	);
	assert.equal(diff[0].count, 2);
	assert.equal(diff[4].count, 1);
	assert.deepEqual(collapseUnchangedBlocks(diffMarkdownBlocks(splitMarkdownBlocks('a'), splitMarkdownBlocks('a'))), []);
});

test('computeBlockDiff shows a new note as added blocks', () => {
	const diff = computeBlockDiff('', '# New\n\nBody');
	assert.deepEqual(
		diff.map((e) => e.type),
		['added', 'added'],
	);
});

test('mergeWordDiffMarkdown marks plain word edits inline', () => {
	const [before] = splitMarkdownBlocks('The launch is planned for Q1 next year.');
	const [after] = splitMarkdownBlocks('The launch is planned for Q2 next year.');
	assert.equal(mergeWordDiffMarkdown(before, after), 'The launch is planned for <del>Q1</del><ins>Q2</ins> next year.');
});

test('a list is one block per item, nested lines included', () => {
	const blocks = splitMarkdownBlocks('- buy milk\n  - oat\n- call Sam');
	assert.deepEqual(blocks.map((b) => b.text), ['- buy milk\n  - oat', '- call Sam']);
	const diff = computeBlockDiff('- buy milk\n- call Sam', '- buy milk\n- call Sam\n- pay rent');
	assert.deepEqual(diff.map((e) => e.type), ['skip', 'same', 'added']);
});

test('mergeWordDiffMarkdown marks a word added to a list item', () => {
	const [a] = splitMarkdownBlocks('- buy milk');
	const [b] = splitMarkdownBlocks('- buy oat milk');
	assert.equal(mergeWordDiffMarkdown(a, b), '- buy <ins>oat</ins> milk');
});

test('mergeWordDiffMarkdown marks two replaced words in a short sentence', () => {
	const [a] = splitMarkdownBlocks('The team meets every Monday at nine.');
	const [b] = splitMarkdownBlocks('The team meets every Tuesday at ten.');
	assert.equal(
		mergeWordDiffMarkdown(a, b),
		'The team meets every <del>Monday</del><ins>Tuesday</ins> at <del>nine.</del><ins>ten.</ins>',
	);
});

test('mergeWordDiffMarkdown refuses syntax changes and rewrites', () => {
	const [a] = splitMarkdownBlocks('See the plan for details.');
	const [link] = splitMarkdownBlocks('See the [[plan]] for details.');
	assert.equal(mergeWordDiffMarkdown(a, link), null);
	const [rewrite] = splitMarkdownBlocks('Totally different words entirely here.');
	assert.equal(mergeWordDiffMarkdown(a, rewrite), null);
	const [fenceA] = splitMarkdownBlocks('```js\nx\n```');
	const [fenceB] = splitMarkdownBlocks('```js\ny\n```');
	assert.equal(mergeWordDiffMarkdown(fenceA, fenceB), null);
});

test('splitMarkdownBlocks recognises HTML, comments, and indented code', () => {
	const text = [
		'<div class="box">',
		'Hello <b>there</b>',
		'</div>',
		'',
		'%% start',
		'',
		'hidden note',
		'%%',
		'<!-- one-line -->',
		'',
		'    indented code',
		'    more',
		'',
		'Plain text.',
	].join('\n');
	assert.deepEqual(kinds(splitMarkdownBlocks(text)), ['html', 'comment', 'comment', 'indented', 'paragraph']);
	assert.equal(splitMarkdownBlocks(text)[1].text, '%% start\n\nhidden note\n%%');
});

test('mergeWordDiffMarkdown leaves HTML and indented code to the before/after view', () => {
	const [htmlA] = splitMarkdownBlocks('<p>Old words here</p>');
	const [htmlB] = splitMarkdownBlocks('<p>New words here</p>');
	assert.equal(mergeWordDiffMarkdown(htmlA, htmlB), null);
	const [codeA] = splitMarkdownBlocks('    let a = one');
	const [codeB] = splitMarkdownBlocks('    let a = two');
	assert.equal(mergeWordDiffMarkdown(codeA, codeB), null);
});

test('tableRowChanges marks added and edited rows, and gives up on removals', async () => {
	const { tableRowChanges } = await import('../src/core/transactions/markdown-blocks.ts');
	const table = (...rows) => splitMarkdownBlocks(['| Task | Owner |', '| - | - |', ...rows].join('\n'))[0];
	assert.deepEqual(tableRowChanges(table('| Draft | Ana |'), table('| Draft | Ana |', '| Review | Bao |')), {
		added: [1],
		changed: [],
	});
	assert.deepEqual(tableRowChanges(table('| Draft | Ana |', '| Ship | Cy |'), table('| Draft | Bao |', '| Ship | Cy |')), {
		added: [],
		changed: [{ row: 0, beforeCells: ['Draft', 'Ana'] }],
	});
	assert.equal(tableRowChanges(table('| Draft | Ana |', '| Ship | Cy |'), table('| Ship | Cy |')), null);
	const other = splitMarkdownBlocks('| Task | Due |\n| - | - |\n| Draft | Ana |')[0];
	assert.equal(tableRowChanges(table('| Draft | Ana |'), other), null);
});

test('blocks record their line range, list items included', () => {
	const blocks = splitMarkdownBlocks('---\na: 1\n---\n# H\n\npara one\npara two\n\n- x\n  - y\n- z\n\n```js\n1\n```');
	assert.deepEqual(
		blocks.map((b) => [b.kind, b.startLine, b.endLine]),
		[
			['frontmatter', 0, 2],
			['heading', 3, 3],
			['paragraph', 5, 6],
			['list', 8, 9],
			['list', 10, 10],
			['fence', 12, 14],
		],
	);
});

test('groupBlockChanges gives the old lines each run of changes replaces', async () => {
	const { groupBlockChanges } = await import('../src/core/transactions/markdown-blocks.ts');
	const before = '# T\n\nold one\n\nkeep\n\nold two\nstill two\n\nend';
	const after = '# T\n\nnew one\n\nkeep\n\nend\n\nadded last';
	const groups = groupBlockChanges(before, after);
	assert.equal(groups.length, 3);
	assert.deepEqual([groups[0].fromLine, groups[0].toLine], [2, 2]);
	assert.equal(groups[0].entries[0].type, 'changed');
	assert.deepEqual([groups[1].fromLine, groups[1].toLine], [6, 7]);
	assert.equal(groups[1].beforeText, 'old two\nstill two');
	assert.equal(groups[1].afterText, '');
	assert.deepEqual([groups[2].fromLine, groups[2].afterLine], [null, 9]);
	assert.equal(groups[2].afterText, 'added last');
	const top = groupBlockChanges('a', 'new\n\na');
	assert.deepEqual([top[0].fromLine, top[0].afterLine], [null, -1]);
});
