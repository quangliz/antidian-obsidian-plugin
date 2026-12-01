import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
	buildResponseNote,
	deriveResponseTitle,
	formatInsertion,
	hasYamlFrontmatter,
	sanitizeResponseTitle,
} from '../src/core/sessions/response-note.ts';

test('deriveResponseTitle extracts the first H1 or H2 heading in document order', () => {
	assert.equal(
		deriveResponseTitle('# Project Roadmap\n\n## Details\n\nShip in Q1.', 'fallback'),
		'Project Roadmap',
	);
	assert.equal(
		deriveResponseTitle('Intro line.\n\n## Q3 Priorities ##\n\n# Later Heading', 'fallback'),
		'Q3 Priorities',
	);
	assert.equal(
		deriveResponseTitle('### Too deep\n\nPlain body.', 'Summarize the Q3 plan'),
		'Summarize the Q3 plan',
	);
});

test('deriveResponseTitle ignores frontmatter and fenced code blocks', () => {
	const markdown = [
		'---',
		'# Not a heading inside frontmatter',
		'tags:',
		'  - draft',
		'---',
		'',
		'```bash',
		'# bash comment should be ignored',
		'echo hi',
		'```',
		'',
		'~~~python',
		'## python comment should be ignored',
		'~~~',
		'',
		'## Real Section Title',
		'',
		'Body text.',
	].join('\n');

	assert.equal(deriveResponseTitle(markdown, 'Fallback prompt'), 'Real Section Title');
});

test('deriveResponseTitle strips inline markdown and sanitizes forbidden filename chars', () => {
	assert.equal(
		deriveResponseTitle('# Summary of [[Projects/Roadmap|Q1 Roadmap]] & [[Inbox]]'),
		'Summary of Q1 Roadmap & Inbox',
	);
	assert.equal(
		deriveResponseTitle('## Read [Obsidian Docs](https://help.obsidian.md) and `snake_case_fn`'),
		'Read Obsidian Docs and snake_case_fn',
	);
	assert.equal(
		deriveResponseTitle('# **Bold** *Italic* ~~Old~~ a/b: c? [x] #tag'),
		'Bold Italic Old a b c x tag',
	);
	assert.equal(deriveResponseTitle('# ...hidden...'), 'hidden');
	assert.equal(deriveResponseTitle('# Kế hoạch du lịch Huế'), 'Kế hoạch du lịch Huế');
	assert.equal(deriveResponseTitle('## 日本語のノート'), '日本語のノート');
	assert.equal(deriveResponseTitle(`# ${'x'.repeat(200)}`).length, 80);
});

test('deriveResponseTitle skips unusable headings and falls back cleanly to prompt or default', () => {
	assert.equal(deriveResponseTitle('# ???\n\n## Actual Title', 'Prompt'), 'Actual Title');
	assert.equal(deriveResponseTitle('# ???\n\nJust text.', 'Draft a weekly review\nwith details'), 'Draft a weekly review');
	assert.equal(deriveResponseTitle('Plain response without headings', ''), 'Agent response');
	assert.equal(deriveResponseTitle('Plain response', '???///'), 'Agent response');
	assert.equal(deriveResponseTitle('', undefined), 'Agent response');
});

test('deriveResponseTitle skips leading selection blocks in fallbackPrompt', () => {
	const promptWithSelection = [
		'From [[Daily Note]] (L12-14):',
		'> Some highlighted text',
		'> across two lines',
		'',
		'Turn this into action items',
	].join('\n');
	assert.equal(deriveResponseTitle('Here are the items:\n- One\n- Two', promptWithSelection), 'Turn this into action items');

	const selectionOnly = [
		'Selected text (L3):',
		'> Key idea from the article',
	].join('\n');
	assert.equal(deriveResponseTitle('Expanded explanation.', selectionOnly), 'Key idea from the article');
});

test('buildResponseNote produces clean unobtrusive Markdown by default', () => {
	const note = buildResponseNote('\r\n\r\n## Summary\r\n\r\n- First item\r\n- Second item\r\n\r\n');
	assert.equal(note, '## Summary\n\n- First item\n- Second item\n');
	assert.doesNotMatch(note, /^---/);
	assert.equal(buildResponseNote('   \n\t  '), '');
});

test('buildResponseNote adds optional metadata only when requested and never duplicates frontmatter', () => {
	const created = new Date(2026, 10, 28, 9, 5);
	const withMeta = buildResponseNote('## Notes\n\nBody text.', {
		created,
		sessionId: 'sess-42',
	});
	assert.equal(
		withMeta,
		[
			'---',
			'created: 2026-11-28T09:05',
			'antidian-session: sess-42',
			'---',
			'',
			'## Notes',
			'',
			'Body text.',
			'',
		].join('\n'),
	);

	const alreadyHasFrontmatter = '---\ntags:\n  - research\n---\n\n# Existing\n\nBody.';
	assert.equal(
		buildResponseNote(alreadyHasFrontmatter, { created, sessionId: 'sess-42' }),
		`${alreadyHasFrontmatter}\n`,
	);

	const dotTerminatedFrontmatter = '---\ntitle: Test\n...\n\nBody.';
	assert.equal(hasYamlFrontmatter(dotTerminatedFrontmatter), true);
	assert.equal(
		buildResponseNote(dotTerminatedFrontmatter, { created }),
		`${dotTerminatedFrontmatter}\n`,
	);

	const horizontalRuleOnly = 'Intro paragraph.\n\n---\n\nSecond section.';
	assert.equal(hasYamlFrontmatter(horizontalRuleOnly), false);
	assert.match(buildResponseNote(horizontalRuleOnly, { created }), /^---\ncreated: 2026-11-28T09:05\n---\n\nIntro paragraph\./);
});

test('formatInsertion normalizes line endings and trims outer noise while preserving structure', () => {
	assert.equal(formatInsertion('  inline excerpt  '), 'inline excerpt');
	assert.equal(
		formatInsertion('\r\n\r\n## Heading\r\n\r\n- Item 1\r\n  - Nested\r\n\r\n'),
		'## Heading\n\n- Item 1\n  - Nested',
	);
	assert.equal(formatInsertion('   \r\n\t '), '');
});

test('sanitizeResponseTitle strips control characters and bounds trailing dots after truncation', () => {
	assert.equal(sanitizeResponseTitle('Hello\u0000\u0007World'), 'Hello World');
	const longWithDots = `${'a'.repeat(78)}...extra`;
	assert.equal(sanitizeResponseTitle(longWithDots), 'a'.repeat(78));
});
