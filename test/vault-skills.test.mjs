import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
	VaultSkillCollisionError,
	VaultSkillRevisionError,
	VaultSkillValidationError,
	VaultSkillStore,
	parseSkillMarkdown,
	serializeSkillMarkdown,
	validateSkillName,
} from '../src/core/skills/vault-skills.ts';

function createMemoryStorage(initial = {}, { caseInsensitive = false } = {}) {
	const files = new Map(Object.entries(initial));
	const dirs = new Set();
	for (const filePath of files.keys()) {
		const parts = filePath.split('/');
		for (let i = 1; i < parts.length; i++) {
			dirs.add(parts.slice(0, i).join('/'));
		}
	}

	const resolve = (keys, path, sensitive = false) => {
		if (sensitive || !caseInsensitive) return keys.has(path) ? path : undefined;
		return [...keys.keys()].find((key) => key.toLowerCase() === path.toLowerCase());
	};
	return {
		async exists(p, sensitive = false) {
			return Boolean(resolve(dirs, p, sensitive) ?? resolve(files, p, sensitive));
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
			return files.get(resolve(files, p)) ?? null;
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
			const source = resolve(dirs, fromPath);
			if (!source) throw new Error('Missing source');
			if (await this.exists(toPath)) throw new Error('Target exists');
			dirs.delete(source);
			dirs.add(toPath);
			const fromPrefix = `${source}/`;
			for (const dir of [...dirs]) {
				if (dir.startsWith(fromPrefix)) {
					dirs.delete(dir);
					dirs.add(`${toPath}/${dir.slice(fromPrefix.length)}`);
				}
			}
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
	assert.match(doc.frontmatterSource, /author: team/);

	const serialized = serializeSkillMarkdown(
		{ name: 'daily-digest', description: 'Updated', instructions: 'Step 1\nStep 2' },
		doc.frontmatterSource,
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

const root = '.agents/skills';
const example = (name) => ({ name, description: 'Describe the skill.', instructions: 'Do work.' });
const skillPath = (name) => `${root}/${name}/SKILL.md`;

test('folder boundary rejects invalid single components before any adapter access', async () => {
	const storage = new Proxy({}, {
		get(_target, key) { throw new Error(`Unexpected adapter access: ${String(key)}`); },
	});
	const store = new VaultSkillStore(storage);
	for (const candidate of ['', '.', '..', 'not/a-segment', 'not\\a-segment', 'not\0a-segment', 'trailing.', 'reserved:stream']) {
		await assert.rejects(() => store.update(candidate, 'unused', example('next')), VaultSkillValidationError);
		await assert.rejects(() => store.repair(candidate, 'unused', example('next')), VaultSkillValidationError);
		await assert.rejects(() => store.trash(candidate, 'unused'), VaultSkillValidationError);
	}
});

test('case-only repair passes through a temporary sibling and preserves companion folders', async () => {
	const storage = createMemoryStorage({
		[skillPath('Weekly-Review')]: '---\nname: Weekly-Review\ndescription: Summary\n---\nBody\n',
		[`${root}/Weekly-Review/scripts/tool.sh`]: 'script bytes',
		[`${root}/Weekly-Review/references/style.md`]: 'reference bytes',
	}, { caseInsensitive: true });
	const moves = [];
	const rename = storage.renameFolder.bind(storage);
	storage.renameFolder = async (from, to) => {
		moves.push([from, to]);
		await rename(from, to);
	};
	const store = new VaultSkillStore(storage);
	const [diagnostic] = (await store.list()).diagnostics;
	assert.equal(diagnostic.repairDraft.name, 'weekly-review');
	await store.repair(diagnostic.folderName, diagnostic.repairDraft.revision, example('weekly-review'));
	assert.equal(await storage.exists(`${root}/weekly-review`, true), true);
	assert.equal(await storage.exists(`${root}/Weekly-Review`, true), false);
	assert.equal(await storage.readFile(`${root}/weekly-review/scripts/tool.sh`), 'script bytes');
	assert.equal(await storage.readFile(`${root}/weekly-review/references/style.md`), 'reference bytes');
	assert.equal(moves.length, 2);
	assert.equal(moves[0][1], moves[1][0]);
	assert.notEqual(moves[0][1].toLowerCase(), moves[1][1].toLowerCase());
});

test('rename rejects occupied names and leaves both directories unchanged', async () => {
	const storage = createMemoryStorage({
		[skillPath('weekly-review')]: serializeSkillMarkdown(example('weekly-review')),
		[skillPath('taken')]: serializeSkillMarkdown(example('taken')),
	}, { caseInsensitive: true });
	const store = new VaultSkillStore(storage);
	const [old] = (await store.list()).skills.filter((s) => s.name === 'weekly-review');
	await assert.rejects(() => store.update(old.name, old.revision, example('taken')), VaultSkillCollisionError);
	assert.equal((await store.list()).skills.length, 2);
});

test('failed renamed write restores directory, original document and companion files', async () => {
	const raw = serializeSkillMarkdown(example('old'));
	const storage = createMemoryStorage({
		[skillPath('old')]: raw,
		[`${root}/old/scripts/tool.sh`]: 'original script',
	});
	const write = storage.writeFile.bind(storage);
	storage.writeFile = async (file, content) => {
		if (file === skillPath('new')) {
			await write(file, 'partially written');
			throw new Error('disk full');
		}
		await write(file, content);
	};
	const store = new VaultSkillStore(storage);
	const [existing] = (await store.list()).skills;
	await assert.rejects(() => store.update('old', existing.revision, example('new')), /disk full/);
	assert.equal(await storage.exists(`${root}/new`), false);
	assert.equal(await storage.readFile(skillPath('old')), raw);
	assert.equal(await storage.readFile(`${root}/old/scripts/tool.sh`), 'original script');
});

test('failed second step of case-only rename restores the original folder', async () => {
	const raw = '---\nname: Weekly-Review\ndescription: Summary\n---\nBody\n';
	const storage = createMemoryStorage({ [skillPath('Weekly-Review')]: raw }, { caseInsensitive: true });
	const rename = storage.renameFolder.bind(storage);
	storage.renameFolder = async (from, to) => {
		if (to === `${root}/weekly-review`) throw new Error('folder locked');
		await rename(from, to);
	};
	const store = new VaultSkillStore(storage);
	const [diagnostic] = (await store.list()).diagnostics;
	await assert.rejects(() => store.repair(diagnostic.folderName, diagnostic.repairDraft.revision, example('weekly-review')), /folder locked/);
	assert.deepEqual(await storage.listSubfolders(root), ['Weekly-Review']);
	assert.equal(await storage.readFile(skillPath('Weekly-Review')), raw);
});

test('trash and repair reject stale revisions without removing or overwriting a changed skill', async () => {
	const storage = createMemoryStorage();
	const store = new VaultSkillStore(storage);
	const created = await store.create(example('original'));
	const replacement = serializeSkillMarkdown({ ...example('original'), description: 'New disk value' });
	await storage.writeFile(skillPath('original'), replacement);
	await assert.rejects(() => store.trash('original', created.revision), VaultSkillRevisionError);
	await assert.rejects(() => store.repair('original', created.revision, example('original')), VaultSkillRevisionError);
	assert.equal(await storage.readFile(skillPath('original')), replacement);
});

test('YAML multiline descriptions preserve blank paragraphs, folding, comments and CRLF', () => {
	const cases = [
		['description: |-\n  First paragraph.\n\n  Second paragraph.', 'First paragraph.\n\nSecond paragraph.'],
		['description: >-\n  First line\n  continued.\n\n  Separate paragraph.', 'First line continued.\nSeparate paragraph.'],
		['description: First line\n  continued.', 'First line continued.'],
		['description: |+\n  Keep newlines\n\n', 'Keep newlines\n\n'],
	];
	for (const [scalar, expected] of cases) {
		const raw = `---\nname: draft\n# Retain this comment\nmetadata:\n  owners: [team, docs]\n${scalar.trimEnd()}${scalar.endsWith('\n\n') ? '\n\n' : '\n'}---\nDo work.\n`.replaceAll('\n', '\r\n');
		const parsed = parseSkillMarkdown(raw, 'draft');
		assert.equal(parsed.description, expected);
		const saved = serializeSkillMarkdown(parsed, parsed.frontmatterSource);
		assert.equal(parseSkillMarkdown(saved, 'draft').description, expected);
		assert.match(saved, /# Retain this comment/);
		assert.match(saved, /metadata:\n {2}owners: \[\s*team, docs\s*\]/);
	}
});

test('malformed YAML is surfaced without discarding any of the document', async () => {
	const raw = '---\nname: example\nmetadata: [unterminated\n---\nBody\n';
	const storage = createMemoryStorage({ [skillPath('example')]: raw });
	const store = new VaultSkillStore(storage);
	const [diagnostic] = (await store.list()).diagnostics;
	assert.match(diagnostic.message, /Invalid SKILL.md YAML/);
	assert.equal(diagnostic.repairDraft, undefined);
	assert.equal(await storage.readFile(skillPath('example')), raw);
});
