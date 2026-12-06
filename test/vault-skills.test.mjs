import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
	VaultSkillCollisionError,
	VaultSkillRevisionError,
	VaultSkillStore,
	parseSkillMarkdown,
	serializeSkillMarkdown,
	validateSkillName,
} from '../src/core/skills/vault-skills.ts';

function createMemoryStorage(initial = {}) {
	const files = new Map(Object.entries(initial));
	const dirs = new Set();
	for (const filePath of files.keys()) {
		const parts = filePath.split('/');
		for (let i = 1; i < parts.length; i++) {
			dirs.add(parts.slice(0, i).join('/'));
		}
	}

	return {
		async exists(p) {
			return dirs.has(p) || files.has(p);
		},
		async listSubfolders(root) {
			const prefix = `${root}/`;
			const out = new Set();
			for (const d of dirs) {
				if (d.startsWith(prefix)) {
					const rest = d.slice(prefix.length);
					if (rest && !rest.includes('/')) out.add(rest);
				}
			}
			return [...out];
		},
		async readFile(p) {
			return files.get(p) ?? null;
		},
		async writeFile(p, content) {
			const parent = p.split('/').slice(0, -1).join('/');
			if (parent) dirs.add(parent);
			files.set(p, content);
		},
		async mkdir(p) {
			dirs.add(p);
		},
		async renameFolder(fromPath, toPath) {
			if (dirs.has(fromPath)) {
				dirs.delete(fromPath);
				dirs.add(toPath);
			}
			const fromPrefix = `${fromPath}/`;
			for (const k of [...files.keys()]) {
				if (k.startsWith(fromPrefix)) {
					const val = files.get(k);
					files.delete(k);
					if (val !== undefined) {
						files.set(`${toPath}/${k.slice(fromPrefix.length)}`, val);
					}
				}
			}
		},
		async trashFolder(p) {
			dirs.delete(p);
			const prefix = `${p}/`;
			for (const k of [...files.keys()]) {
				if (k.startsWith(prefix)) files.delete(k);
			}
		},
	};
}

test('validateSkillName enforces portable slug rules and reserved words', () => {
	assert.equal(validateSkillName('weekly-review'), null);
	assert.notEqual(validateSkillName('WeeklyReview'), null);
	assert.notEqual(validateSkillName('con'), null);
	assert.notEqual(validateSkillName('true'), null);
	assert.notEqual(validateSkillName('a--b'), null);
});

test('parseSkillMarkdown and serializeSkillMarkdown round-trip preserving extra frontmatter', () => {
	const raw = `---
author: team
name: daily-digest
description: Summarize daily notes
---
Step 1: Read today.
`;
	const doc = parseSkillMarkdown(raw, 'daily-digest');
	assert.equal(doc.name, 'daily-digest');
	assert.equal(doc.description, 'Summarize daily notes');
	assert.equal(doc.instructions, 'Step 1: Read today.');
	assert.deepEqual(doc.extraFrontmatterLines, ['author: team']);

	const serialized = serializeSkillMarkdown(
		{ name: 'daily-digest', description: 'Updated', instructions: 'Step 1\nStep 2' },
		doc.extraFrontmatterLines,
	);
	assert.ok(serialized.includes('author: team'));
	assert.ok(serialized.includes('description: Updated'));
});

test('VaultSkillStore creates, updates, renames, repairs, and trashes skills safely', async () => {
	const storage = createMemoryStorage({
		'.agents/skills/broken-skill/SKILL.md': 'No frontmatter here',
	});
	const store = new VaultSkillStore(storage);

	const initial = await store.list();
	assert.equal(initial.skills.length, 0);
	assert.equal(initial.diagnostics.length, 1);
	assert.equal(initial.diagnostics[0]?.folderName, 'broken-skill');

	// Repair broken skill
	await store.repair('broken-skill', initial.diagnostics[0].repairDraft.revision, {
		name: 'broken-skill',
		description: 'Fixed desc',
		instructions: 'Do work',
	});

	const created = await store.create({
		name: 'weekly-plan',
		description: 'Plan the week',
		instructions: 'Check tasks.',
	});
	assert.equal(created.name, 'weekly-plan');

	await assert.rejects(
		() => store.create({ name: 'weekly-plan', description: 'dup', instructions: 'x' }),
		VaultSkillCollisionError,
	);

	await assert.rejects(
		() => store.update('weekly-plan', 'wrong-rev', { name: 'weekly-plan', description: 'x', instructions: 'y' }),
		VaultSkillRevisionError,
	);

	await storage.writeFile('.agents/skills/weekly-plan/scripts/helper.sh', 'echo ok\n');

	const renamed = await store.update('weekly-plan', created.revision, {
		name: 'week-planner',
		description: 'Plan week v2',
		instructions: 'Check tasks v2.',
	});
	assert.equal(renamed.name, 'week-planner');
	assert.equal(await storage.exists('.agents/skills/weekly-plan'), false);
	assert.equal(
		await storage.readFile('.agents/skills/week-planner/scripts/helper.sh'),
		'echo ok\n',
	);

	await store.trash('week-planner', renamed.revision);
	const afterTrash = await store.list();
	assert.equal(afterTrash.skills.length, 1);
	assert.equal(afterTrash.skills[0]?.name, 'broken-skill');
});
