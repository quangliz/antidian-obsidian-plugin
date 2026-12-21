import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeSkillCommands } from '../src/core/skills/catalog.ts';

const agy = [
	{ name: 'goal', description: 'Built in' },
	{ name: 'alpha', description: 'Alpha, as agy loaded it' },
	{ name: 'old', description: 'Deleted vault skill' },
	{ name: 'global', description: 'A global skill' },
];

test('vault skills added since the conversation started are offered at once', () => {
	const merged = mergeSkillCommands(agy, [
		{ name: 'alpha', description: 'Alpha, edited' },
		{ name: 'beta', description: 'New' },
	]);
	assert.deepEqual(merged.map((c) => c.name), ['goal', 'alpha', 'old', 'global', 'beta']);
	assert.equal(merged[1].description, 'Alpha, edited');
});

test('a deleted vault skill is no longer offered; global skills and commands stay', () => {
	const merged = mergeSkillCommands(agy, [{ name: 'alpha', description: 'A' }], new Set(['old', 'alpha']));
	assert.deepEqual(merged.map((c) => c.name), ['goal', 'alpha', 'global']);
});

test('names are offered once, and an empty description keeps agy\'s', () => {
	const merged = mergeSkillCommands([...agy, agy[0]], [{ name: 'alpha', description: '' }]);
	assert.equal(merged.filter((c) => c.name === 'goal').length, 1);
	assert.equal(merged.find((c) => c.name === 'alpha').description, 'Alpha, as agy loaded it');
});
