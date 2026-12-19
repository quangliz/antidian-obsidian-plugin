import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { parseSkillMarkdown } from '../src/core/skills/vault-skills.ts';

const root = new URL('../examples/skills/', import.meta.url);
const folders = readdirSync(root, { withFileTypes: true })
	.filter((d) => d.isDirectory())
	.map((d) => d.name);

/** Tool names the vault server registers, read from the tool sources. */
const toolNames = new Set(
	['index.ts', 'templates.ts'].flatMap((file) =>
		[...readFileSync(new URL(`../src/core/tools/${file}`, import.meta.url), 'utf8').matchAll(/name: '([a-z_]+)'/g)].map(
			(m) => m[1],
		),
	),
);
// agy built-ins a skill may name.
const builtins = new Set(['ask_question', 'update_steps', 'search_web', 'read_url_content']);

test('every example skill parses the way the Skills settings read it', () => {
	assert.ok(folders.length >= 8, `found ${folders.length} example skills`);
	for (const folder of folders) {
		const raw = readFileSync(new URL(`${folder}/SKILL.md`, root), 'utf8');
		const doc = parseSkillMarkdown(raw, folder);
		assert.equal(doc.name, folder);
		assert.ok(doc.instructions.length > 200, `${folder} has instructions`);
	}
});

test('example skills name only tools that exist', () => {
	for (const folder of folders) {
		const raw = readFileSync(new URL(`${folder}/SKILL.md`, root), 'utf8');
		const named = [...raw.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)].map((m) => m[1]);
		for (const name of named) {
			if (!/_(note|notes|links|overview|outline|frontmatter|block|template|question|steps|web|content)$/.test(name)) continue;
			assert.ok(toolNames.has(name) || builtins.has(name), `${folder}/SKILL.md names unknown tool \`${name}\``);
		}
	}
});

test('the examples README lists every example skill', () => {
	const readme = readFileSync(new URL('README.md', root), 'utf8');
	for (const folder of folders) {
		assert.ok(readme.includes(`(${folder}/SKILL.md)`), `README lists ${folder}`);
	}
});
