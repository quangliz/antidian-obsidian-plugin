import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
	resolveDeviceHostKey,
	resolveHostMappedValue,
	updateHostMappedValue,
} from '../src/core/models/host-settings.ts';
import {
	buildTitleGenerationPrompt,
	cleanGeneratedTitle,
	escapeWikilinkPipesInTables,
} from '../src/core/sessions/title.ts';

test('host-settings resolves per-device overrides and falls back to legacy values', () => {
	const host = resolveDeviceHostKey('My-Workstation');
	assert.equal(host, 'my-workstation');

	assert.equal(
		resolveHostMappedValue({ 'my-workstation': 'C:\\agy.exe' }, '/usr/bin/agy', host),
		'C:\\agy.exe',
	);
	assert.equal(
		resolveHostMappedValue({ 'other-mac': '/opt/agy' }, '/usr/bin/agy', host),
		'/usr/bin/agy',
	);

	const updated = updateHostMappedValue(undefined, ' D:\\agy.exe ', host);
	assert.deepEqual(updated, { 'my-workstation': 'D:\\agy.exe' });
	assert.equal(updateHostMappedValue(updated, '   ', host), undefined);

	// Clearing override on one host while a legacy path exists keeps '' for this host only.
	const clearedWithLegacy = updateHostMappedValue(updated, '', host, '/usr/bin/agy');
	assert.deepEqual(clearedWithLegacy, { 'my-workstation': '' });
	assert.equal(resolveHostMappedValue(clearedWithLegacy, '/usr/bin/agy', host), '');
});

test('title helpers clean generated titles and build prompts', () => {
	const prompt = buildTitleGenerationPrompt('How do I organize daily notes?', 'Use folders.');
	assert.ok(prompt.includes('How do I organize daily notes?'));
	assert.equal(cleanGeneratedTitle('  "Daily Note Organization Guide."  \nExtra line'), 'Daily Note Organization Guide');
	assert.equal(cleanGeneratedTitle('   '), null);
});

test('escapeWikilinkPipesInTables escapes wikilink aliases in table rows only', () => {
	const input = [
		'Outside [[Note|Alias]] stays raw.',
		'| Note | Description |',
		'| --- | --- |',
		'| [[Project Plan|Plan]] | Details with `[[Code|Pipe]]` |',
		'```md',
		'| [[Fenced|Pipe]] |',
		'```',
	].join('\n');

	const expected = [
		'Outside [[Note|Alias]] stays raw.',
		'| Note | Description |',
		'| --- | --- |',
		'| [[Project Plan\\|Plan]] | Details with `[[Code\\|Pipe]]` |',
		'```md',
		'| [[Fenced|Pipe]] |',
		'```',
	].join('\n');

	assert.equal(escapeWikilinkPipesInTables(input), expected);
});
