import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { ContextCompiler } from '../src/core/context/compiler.ts';
import {
	RULE_FILE_LIMIT_BYTES,
	folderInstructionCandidates,
	truncateRuleFile,
} from '../src/core/vault-instructions.ts';

test('lists the instruction files of each folder above a note, outermost first, skipping the root', () => {
	assert.deepEqual(folderInstructionCandidates('Note.md'), []);
	assert.deepEqual(folderInstructionCandidates('Journal/2026/Day.md'), [
		'Journal/AGENTS.md',
		'Journal/GEMINI.md',
		'Journal/2026/AGENTS.md',
		'Journal/2026/GEMINI.md',
	]);
	assert.deepEqual(folderInstructionCandidates('.trash/Old.md'), []);
});

test('cuts long rule files on a line boundary', () => {
	assert.equal(truncateRuleFile('short'), 'short');
	const long = `${'a'.repeat(RULE_FILE_LIMIT_BYTES - 5)}\n${'b'.repeat(100)}`;
	const cut = truncateRuleFile(long);
	assert.ok(!cut.includes('b'));
	assert.match(cut, /cut off at 24 KB/);
});

function vault(files) {
	return {
		async getNoteOutline() {
			return null;
		},
		async readNote({ path }) {
			if (path in files) return { path, content: files[path] };
			// Mimic link resolution finding a same-named file elsewhere.
			if (path.endsWith('AGENTS.md') && 'AGENTS.md' in files) {
				return { path: 'AGENTS.md', content: files['AGENTS.md'] };
			}
			return null;
		},
	};
}

test('sends folder instructions once per session, again when they change', async () => {
	const files = {
		'AGENTS.md': 'root rules agy loads itself',
		'Journal/AGENTS.md': 'Write in first person.',
		'Journal/2026/GEMINI.md': 'Dates are ISO.',
	};
	const compiler = new ContextCompiler({ vaultService: vault(files) });

	const first = await compiler.compile('hi', { activeFile: 'Journal/2026/Day.md' });
	assert.match(first.context, /Folder instructions from Journal\/AGENTS\.md, for notes in Journal\/[\s\S]*first person/);
	assert.match(first.context, /Journal\/2026\/GEMINI\.md[\s\S]*ISO/);
	assert.ok(!first.context.includes('root rules'));
	assert.ok(first.context.indexOf('Journal/AGENTS.md') < first.context.indexOf('Journal/2026/GEMINI.md'));

	const again = await compiler.compile('more', { activeFile: 'Journal/Other.md' });
	assert.ok(!again.context.includes('Folder instructions'));

	files['Journal/AGENTS.md'] = 'Write in third person.';
	const changed = await compiler.compile('more', { activeFile: 'Journal/Other.md' });
	assert.match(changed.context, /third person/);

	compiler.reset();
	const fresh = await compiler.compile('new session', { activeFile: 'Journal/Other.md' });
	assert.match(fresh.context, /third person/);
});
