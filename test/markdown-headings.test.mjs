import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { createFakeApp } from './vault-obsidian-stub.mjs';
import { applySectionPatch, extractMarkdownHeadings, extractSection } from '../src/core/transactions/markdown.ts';

const obsidianStub = new URL('./vault-obsidian-stub.mjs', import.meta.url).href;
const hook = registerHooks({
	resolve(specifier, context, nextResolve) {
		if (specifier === 'obsidian') return { url: obsidianStub, shortCircuit: true };
		return nextResolve(specifier, context);
	},
});
const { ObsidianVaultAdapter } = await import('../src/obsidian/adapters/vault.ts');
hook.deregister();

/**
 * Notes and the headings Obsidian 1.16.2 itself finds in them:
 * level, text, and the offsets where the heading starts and ends.
 */
const OBSIDIAN = [
	['   ## B\n', [[2, 'B', 0, 7]]],
	['x\n\n    ## B\n', []],
	['##B\n', []],
	['##\n', [[2, '', 0, 2]]],
	['## B ##\n', [[2, 'B', 0, 7]]],
	['## C#\n', [[2, 'C#', 0, 5]]],
	['Dec\n---\n', [[2, 'Dec', 0, 7]]],
	['Dec\n===\n', [[1, 'Dec', 0, 7]]],
	['Dec\n-\n', [[2, 'Dec', 0, 5]]],
	['Dec\n---   \n', []],
	['Dec\n   ---\n', []],
	['line one\nline two\n---\nafter\n', []],
	['Dec\n\n---\n', []],
	['- item\n---\n', []],
	['> q\n---\n', []],
	['> q\nlazy\n---\n', [[2, 'lazy', 4, 12]]],
	['---\na: 1\n---\nDec\n---\n', [[2, 'Dec', 13, 20]]],
	['# A\n---\n', [[1, 'A', 0, 3]]],
	['```\n# x\n```\n# y\n', [[1, 'y', 12, 15]]],
	['``` code ```\n# y\n', [[1, 'y', 13, 16]]],
	['````\n```\n# x\n```\n````\n# y\n', [[1, 'y', 22, 25]]],
	['```\n# x\n``` js\n# z\n```\n# y\n', [[1, 'y', 23, 26]]],
	['```\n# x\n\n# y\n', []],
	['```\n# x\n    ```\n# y\n```\n# z\n', [[1, 'z', 24, 27]]],
	['- a\n  ```\n# x\n  ```\n# y\n', [[1, 'x', 10, 13]]],
	['- a\n  ```\n  # x\n  ```\n# y\n', [[1, 'y', 22, 25]]],
	['> ```\n> # x\n# y\n', [[1, 'y', 12, 15]]],
	['%% c %%\n# y\n', [[1, 'y', 8, 11]]],
	['%%\n# x\n%%\n# y\n', [[1, 'y', 10, 13]]],
	['text %% open\n# x\n%% # z\n# y\n', [[1, 'x', 13, 16]]],
	['%%\n# x\n\n# y\n', []],
	['`%%`\n# y\n%%\n', [[1, 'y', 5, 8]]],
	['%%\nx\n%% # y\n# z\n', [[1, 'y', 7, 11], [1, 'z', 12, 15]]],
	['<div>\n# x\n</div>\n# y\n', []],
	['<div>\n\n# x\n\n</div>\n# y\n', [[1, 'x', 7, 10]]],
	['<!--\n# x\n\n# z\n-->\n# y\n', [[1, 'y', 18, 21]]],
	['<pre>\n# x\n\n# z\n</pre>\n# y\n', [[1, 'y', 22, 25]]],
	['<details>\n<summary>S</summary>\n\n# x\n\n</details>\n\n# y\n', [[1, 'x', 32, 35], [1, 'y', 49, 52]]],
	['para\n<custom-x>\n# x\n', [[1, 'x', 16, 19]]],
	['$$\n# x\n$$\n# y\n', [[1, 'y', 10, 13]]],
	['$$a$$\n# y\n', [[1, 'y', 6, 9]]],
	['$$ a\n# x\nb $$\n# y\n', [[1, 'y', 14, 17]]],
	['> # q\n\n# y\n', [[1, 'y', 7, 10]]],
	['> [!note] t\n> ## q\n> text\n\n# y\n', [[1, 'y', 27, 30]]],
	['- # l\n- b\n\n# y\n', [[1, 'y', 11, 14]]],
	['- a\n\n   # y\n', []],
	['- a\n\n # y\n', [[1, 'y', 5, 9]]],
	['---\n# x\n\n# y\n', [[1, 'x', 4, 7], [1, 'y', 9, 12]]],
	['--- \na: 1\n---\n# y\n', [[2, 'a: 1', 5, 13], [1, 'y', 14, 17]]],
	['---\na: 1\n...\n# y\n', [[1, 'y', 13, 16]]],
	['# A\r\n\r\nDec\r\n---\r\n\r\n## B\r\n', [[1, 'A', 0, 3], [2, 'Dec', 7, 15], [2, 'B', 19, 23]]],
	['```\r\n# x\r\n```\r\n# y\r\n', [[1, 'y', 15, 18]]],
	['# A\rtext\r# B\r', [[1, 'A', 0, 3], [1, 'B', 9, 12]]],
	['| a | b |\n|---|---|\n| 1 | 2 |\n# y\n', [[1, 'y', 30, 33]]],
	['---\n# x\n...\n# y\n---\n# z\n', [[1, 'z', 20, 23]]],
	['%%\nx\n%% tail\n---\n', [[2, 'tail', 7, 16]]],
	['%%\n# x\n%%%%\n# y\n%%\n# z\n', [[1, 'z', 19, 22]]],
	['$$\na $$ b\n# x\n$$\n# y\n', [[1, 'y', 17, 20]]],
	['- a\nlazy\n# y\n', [[1, 'y', 9, 12]]],
	['x\n2. a\n   # h\n# y\n', [[1, 'h', 7, 13], [1, 'y', 14, 17]]],
	['- [ ] a\nlazy\n---\n', []],
	['  - a\n  # h\n', [[1, 'h', 6, 11]]],
	['- ```\n  c\ntext\n---\n', []],
	['> a\ntext\n---\n', [[2, 'text', 4, 12]]],
	['| a | b |\n|---|---|\nplain\n---\n', [[2, 'plain', 20, 29]]],
	['| a | b |\n|---|---|\n| 1 | 2 |\n===\n', []],
	['text\n<div>\n# x\n\n# y\n', [[1, 'y', 16, 19]]],
	['<b>x</b>\n---\n', [[2, '<b>x</b>', 0, 12]]],
	['    code\ntext\n---\n', [[2, 'text', 9, 17]]],
	['# a #b#\n', [[1, 'a #b#', 0, 7]]],
	['a\nb\n\nc\n---\n', [[2, 'c', 5, 10]]],
	['[^1]: n\ntext\n---\n', [[2, 'text', 8, 16]]],
];

test('headings are found where Obsidian finds them', () => {
	for (const [note, expected] of OBSIDIAN) {
		const found = extractMarkdownHeadings(note).map((h) => [h.level, h.heading, h.startOffset, h.headingEndOffset]);
		assert.deepEqual(found, expected, JSON.stringify(note));
	}
});

test('a section ends at the next heading, whichever way that heading is written', () => {
	const notes = {
		underlined: '## Tasks\n\n- a\n\nDecisions\n---\n\nKeep me.\n',
		'after a one-line code span': '## Tasks\n\n``` code ```\n\n## Decisions\n\nKeep me.\n',
		'after a fence inside a longer fence': '## Tasks\n\n````\n```\n````\n\n## Decisions\n\nKeep me.\n',
		'after a comment that shows a heading': '## Tasks\n\n%%\n## Old\n%%\n\n## Decisions\n\nKeep me.\n',
	};
	for (const [name, note] of Object.entries(notes)) {
		assert.doesNotMatch(extractSection(note, 'Tasks'), /Keep me/, name);
		const patched = applySectionPatch(note, 'Tasks', '- b');
		assert.match(patched, /^## Tasks\n\n- b\n\n/, name);
		assert.match(patched, /Decisions\n(---\n)?\nKeep me\.\n$/, name);
	}
});

test('an underlined heading keeps its underline when its section is replaced', () => {
	const note = 'Tasks\n---\n\n- a\n\nLater\n---\n\nx\n';
	const expected = 'Tasks\n---\n\n- b\n\nLater\n---\n\nx\n';
	assert.equal(applySectionPatch(note, 'Tasks', '- b'), expected);
	assert.equal(applySectionPatch(note, 'Tasks', 'Tasks\n---\n\n- b'), expected);
	assert.equal(applySectionPatch(note, 'Tasks', '## Tasks\n\n- b'), expected);
});

test('"C" does not match the heading "C#"', () => {
	assert.equal(extractSection('## C#\n\nx\n', 'C'), null);
	assert.equal(extractSection('## C#\n\nx\n', 'C#'), '## C#\n\nx');
});

test('the section the agent reads is the section an edit replaces', async () => {
	for (const [note] of OBSIDIAN) {
		const { app } = createFakeApp({ 'N.md': note });
		const vault = new ObsidianVaultAdapter(app);
		for (const { heading } of extractMarkdownHeadings(note)) {
			if (!heading) continue;
			const read = await vault.readNote({ path: 'N.md', heading });
			assert.equal(read.content, extractSection(note, heading), JSON.stringify(note));
			assert.equal(await vault.headingExists('N.md', heading), true);
		}
	}
});
