import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
	RULE_FILE_LIMIT_BYTES,
	VAULT_INSTRUCTIONS_TEMPLATE,
	describeInstructionFiles,
	pickInstructionFile,
} from '../src/core/vault-instructions.ts';

test('opens AGENTS.md first, then GEMINI.md, else creates AGENTS.md', () => {
	assert.deepEqual(pickInstructionFile(['GEMINI.md', 'AGENTS.md']), { path: 'AGENTS.md', exists: true });
	assert.deepEqual(pickInstructionFile(['GEMINI.md']), { path: 'GEMINI.md', exists: true });
	assert.deepEqual(pickInstructionFile([]), { path: 'AGENTS.md', exists: false });
});

test('describes the files and warns past the size agy reads', () => {
	assert.match(describeInstructionFiles([]), /No AGENTS\.md or GEMINI\.md/);
	assert.equal(
		describeInstructionFiles([{ path: 'AGENTS.md', bytes: 900 }]),
		'AGENTS.md is read at the start of every conversation.',
	);
	assert.equal(
		describeInstructionFiles([
			{ path: 'AGENTS.md', bytes: 100 },
			{ path: 'GEMINI.md', bytes: RULE_FILE_LIMIT_BYTES + 5000 },
		]),
		'AGENTS.md is read at the start of every conversation. GEMINI.md is 29 KB; only the first 24 KB is read.',
	);
});

test('the template keeps its guidance in a comment and stays small', () => {
	assert.match(VAULT_INSTRUCTIONS_TEMPLATE, /^# Vault instructions\n\n<!--[\s\S]*-->\n$/);
	assert.ok(new TextEncoder().encode(VAULT_INSTRUCTIONS_TEMPLATE).length < 1000);
});
