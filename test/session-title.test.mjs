import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanSessionTitle } from '../src/core/sessions/title.ts';

test('keeps titles the CLI generated', () => {
	assert.equal(cleanSessionTitle('  Obsidian Folder Codeword Query '), 'Obsidian Folder Codeword Query');
});

test('drops the context mentions of a fallback title', () => {
	assert.equal(
		cleanSessionTitle('@[/antidian/obsidian-context.md]@[/antidian/obsidian-context.md (editor contents)] Summarize my week'),
		'Summarize my week',
	);
	assert.equal(cleanSessionTitle('@[file:///antidian/obsidian-context.md] Plan the trip...'), 'Plan the trip...');
});

test('a title cut off inside the mentions has nothing to show', () => {
	assert.equal(
		cleanSessionTitle('@[/antidian/obsidian-context.md]@[/antidian/obsidian-context.md (editor contents...'),
		undefined,
	);
	assert.equal(cleanSessionTitle(''), undefined);
	assert.equal(cleanSessionTitle(undefined), undefined);
});
