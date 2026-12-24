import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { createFakeApp, TFile } from './vault-obsidian-stub.mjs';
import { IgnoreRules, describeIgnored, followRenames, withoutIgnoredContext, withoutIgnoredLinks } from '../src/core/ignore.ts';
import { ChangeSetValidator } from '../src/core/transactions/validator.ts';
import { ChangeStagingManager, StagedVaultOverlay } from '../src/core/transactions/index.ts';
import { createReadOnlyToolRegistry, createVaultToolRegistry } from '../src/core/tools/vault-registry.ts';

const obsidianStub = new URL('./vault-obsidian-stub.mjs', import.meta.url).href;
const hook = registerHooks({
	resolve(specifier, context, nextResolve) {
		if (specifier === 'obsidian' && context.parentURL?.includes('/src/obsidian/adapters/')) {
			return { url: obsidianStub, shortCircuit: true };
		}
		return nextResolve(specifier, context);
	},
});
const { ObsidianVaultAdapter } = await import('../src/obsidian/adapters/vault.ts');
const { ObsidianIgnoreFile } = await import('../src/obsidian/adapters/ignore-file.ts');
hook.deregister();

const SECRET = 'the zebra password';

/** A vault with a private folder whose notes link to, and are linked from, visible ones. */
function setup(rules = 'Private/\n') {
	const fake = createFakeApp({
		'Home.md': '# Home\n\nzebra facts\n',
		'Projects/Plan.md': '# Plan\n',
		'Private/Diary.md': `# Diary\n\n${SECRET}\n`,
		'Private/Plan.md': `# Secret plan\n\n${SECRET}\n`,
	});
	fake.app.metadataCache.resolvedLinks = {
		'Home.md': { 'Private/Diary.md': 1, 'Projects/Plan.md': 1 },
		'Projects/Plan.md': {},
		'Private/Diary.md': { 'Home.md': 2 },
		'Private/Plan.md': {},
	};
	fake.app.metadataCache.unresolvedLinks = { 'Private/Diary.md': { 'Secret person': 1 } };
	const ignored = new IgnoreRules(rules);
	return { ...fake, ignored, vault: new ObsidianVaultAdapter(fake.app, ignored) };
}

const changeSet = (operations) => ({ id: 'cs', operations, createdAt: 0, status: 'staged' });

test('patterns work as in .gitignore', () => {
	const rules = new IgnoreRules(
		['# comment', '', 'Private/', '/Root.md', 'Clients/*/contract.md', '*.pdf', '!Shared.pdf', '**/drafts/**', '\\#tag.md'].join('\r\n'),
	);
	for (const path of [
		'Private/a.md',
		'Work/Private/deep/a.md',
		'Root.md',
		'Clients/Acme/contract.md',
		'Files/scan.pdf',
		'a/drafts/b/c.md',
		'#tag.md',
	]) {
		assert.equal(rules.ignores(path), true, path);
	}
	for (const path of ['Private.md', 'Sub/Root.md', 'Clients/Acme/notes.md', 'Files/Shared.pdf', 'comment', 'Home.md']) {
		assert.equal(rules.ignores(path), false, path);
	}
});

test('a file inside an ignored folder cannot be let back in', () => {
	assert.equal(new IgnoreRules('Private/\n!Private/ok.md').ignores('Private/ok.md'), true);
	assert.equal(new IgnoreRules('Private/*\n!Private/ok.md').ignores('Private/ok.md'), false);
});

test('matching ignores case, Unicode form, and how the path is written', () => {
	const rules = new IgnoreRules('\uFEFFNhật ký/\n');
	assert.equal(rules.ignores('nhật ký/a.md'), true);
	assert.equal(rules.ignores('Nhật ký/a.md'.normalize('NFD')), true);
	assert.equal(rules.ignores('./Nhật ký//a.md'), true);
	assert.equal(rules.ignores('Nhật ký\\a.md'), true);
	assert.equal(rules.ignores('/Nhật ký/a.md'), true);
});

test('odd paths are not matched and do not throw', () => {
	const rules = new IgnoreRules('*');
	for (const path of ['', '/', '.', '..', '../x.md']) assert.equal(rules.ignores(path), false, path);
});

test('the rules file is always ignored, whatever the rules say', () => {
	for (const text of ['', '!.antidianignore', '!*']) {
		assert.equal(new IgnoreRules(text).ignores('.antidianignore'), true);
		assert.equal(new IgnoreRules(text).ignores('.AntidianIgnore'), true);
	}
	assert.equal(new IgnoreRules('').ignores('Home.md'), false);
});

test('links from and to ignored files are left out', () => {
	const links = withoutIgnoredLinks({ 'a.md': { 'P/x.md': 1, 'b.md': 2 }, 'P/x.md': { 'a.md': 1 } }, new IgnoreRules('P/'));
	assert.deepEqual(links, { 'a.md': { 'b.md': 2 } });
});

test('context from an ignored file is dropped, and only its name kept for the composer', () => {
	const rules = new IgnoreRules('Private/');
	const context = {
		activeFile: 'Private/Diary.md',
		selection: SECRET,
		cursor: { line: 1, ch: 2 },
		openFiles: ['Home.md', 'Private/Plan.md'],
		canvasSelection: { canvasPath: 'Private/b.canvas', nodeIds: ['1'] },
		excalidrawSelection: { filePath: 'Private/d.excalidraw.md', elementIds: ['1'] },
	};
	assert.deepEqual(withoutIgnoredContext(context, rules), {
		activeFile: undefined,
		selection: undefined,
		cursor: undefined,
		openFiles: ['Home.md'],
		canvasSelection: undefined,
		excalidrawSelection: undefined,
		ignoredFile: 'Private/Diary.md',
	});
	const visible = { activeFile: 'Home.md', selection: 'x', openFiles: ['Home.md'] };
	assert.deepEqual(withoutIgnoredContext(visible, rules), visible);
});

test('no read tool shows an ignored note, its name, or its links', async () => {
	const { vault } = setup();
	const seen = JSON.stringify([
		await vault.searchNotes({ query: 'zebra' }),
		await vault.searchNotes({ query: 'diary' }),
		await vault.listNotes(),
		await vault.listNotes({ folder: 'Private' }),
		await vault.getVaultOverview(),
		await vault.getNoteOutline('Home.md'),
		await vault.inspectLinks({ path: 'Home.md', depth: 2, includeUnlinkedMentions: true }),
		await vault.inspectLinks({ view: 'hubs' }),
		await vault.inspectLinks({ view: 'orphans' }),
		await vault.inspectLinks({ view: 'unresolved' }),
	]);
	assert.match(seen, /Home\.md/);
	assert.doesNotMatch(seen, /Private|Diary|password|Secret/);
});

test('reading an ignored path is refused with the reason', async () => {
	const { vault } = setup();
	for (const read of [
		() => vault.readNote({ path: 'Private/Diary.md' }),
		() => vault.readNote({ path: 'private/diary' }),
		() => vault.readBinary('Private/scan.pdf'),
		() => vault.getNoteOutline('Private/Diary.md'),
		() => vault.inspectLinks({ path: 'Private/Diary.md' }),
		// The same answer when there is no such file, so it does not tell which exist.
		() => vault.readNote({ path: 'Private/Nothing here.md' }),
	]) {
		await assert.rejects(read, /excluded by the vault's \.antidianignore/);
	}
});

test('a title finds the visible note, never the ignored one', async () => {
	const { vault } = setup();
	assert.equal(await vault.readNote({ path: 'Diary' }), null);
	assert.equal(vault.resolveFilePath('Diary'), null);
	assert.equal(await vault.fileExists('Diary'), false);
	// "Plan" is in both folders.
	assert.equal(vault.resolveFilePath('Plan'), 'Projects/Plan.md');
	const { vault: other } = setup('Projects/\n');
	assert.equal(other.resolveFilePath('Plan'), 'Private/Plan.md');
	// A title that ends like a file name.
	const { app } = createFakeApp({ 'Private/setup.js.md': SECRET, 'Projects/setup.js.md': 'x' });
	const named = new ObsidianVaultAdapter(app, new IgnoreRules('Private/'));
	assert.equal(named.resolveFilePath('setup.js'), 'Projects/setup.js.md');
});

test('the settings say which matching files the CLI still reads', () => {
	const files = ['AGENTS.md', 'Home.md', 'Private/a.md', 'scan.pdf'];
	const cliFiles = ['AGENTS.md', '.agents/rules/style.md', '.agents/skills/a/SKILL.md', '.agents/skills/b/SKILL.md'];
	const describe = (rules) => describeIgnored(new IgnoreRules(rules), files, cliFiles);
	assert.deepEqual(describe('Private/'), { count: 'Hides 1 of 4 files from the agent.', warning: null });
	assert.deepEqual(describe('/AGENTS.md'), {
		count: 'Hides 0 of 4 files from the agent.',
		warning: 'Not hidden: AGENTS.md. The Antigravity CLI reads this file itself, whatever the patterns say.',
	});
	const all = describe('*.md');
	assert.equal(all.count, 'Hides 2 of 4 files from the agent.');
	assert.match(all.warning, /^Not hidden: AGENTS\.md, \.agents\/rules\/style\.md, \.agents\/skills\/a\/SKILL\.md, and 1 more\. .* these files /);
});

test('no change can touch an ignored path', async () => {
	const { vault, contentOf } = setup();
	const validator = new ChangeSetValidator(vault);
	for (const op of [
		{ type: 'create', path: 'Private/New.md', content: 'x' },
		{ type: 'edit', path: 'Private/Diary.md', content: 'x' },
		{ type: 'append', path: 'private/diary', content: 'x' },
		{ type: 'delete', path: 'Private/Diary.md' },
		{ type: 'move', path: 'Private/Diary.md', newPath: 'Diary.md' },
		{ type: 'move', path: 'Home.md', newPath: 'Private/Home.md' },
		{ type: 'create', path: '.antidianignore', content: '' },
	]) {
		const { errors } = await validator.validate(changeSet([{ id: 'op', ...op }]));
		assert.equal(errors[0]?.code, 'ignored_path', `${op.type} ${op.path}`);
	}
	// By title it is missing, for the check and for the write alike.
	const byTitle = [{ id: 'op', type: 'edit', path: 'Diary', content: 'x' }];
	assert.equal((await validator.validate(changeSet(byTitle))).errors[0]?.code, 'file_not_found');
	await assert.rejects(vault.apply(changeSet(byTitle)));
	assert.match(contentOf('Private/Diary.md'), /password/);
});

test('undo still restores a note that was ignored after the change', async () => {
	const { vault, contentOf } = setup();
	const result = await vault.rollback({
		changeSetId: 'cs',
		createdAt: 0,
		files: [{ path: 'Private/Diary.md', content: 'before', existed: true }],
	});
	assert.equal(result.success, true);
	assert.equal(contentOf('Private/Diary.md'), 'before');
});

test('the daily note tool refuses an ignored daily note', async () => {
	const { vault, ignored } = setup('Daily/\n');
	const templates = {
		getDailyNotesConfig: () => ({ enabled: true, folder: 'Daily', format: 'YYYY-MM-DD' }),
		getTemplatesConfig: () => ({ enabled: false, dateFormat: '', timeFormat: '' }),
		formatDate: (date) => date,
		isIgnored: (path) => ignored.ignores(path),
		listMarkdownFiles: () => [],
		exists: () => true,
		read: async () => SECRET,
	};
	const registry = createReadOnlyToolRegistry({ vault, templates });
	const result = await registry.get('get_daily_note').execute({ date: '2026-12-23' });
	assert.match(result.error, /Daily\/2026-12-23\.md.*\.antidianignore/);
});

/** Adds a disk with only the rules file, which Obsidian's index does not have. */
function withDisk(app, initial) {
	const disk = { text: initial, mtime: 1, fail: false, reads: 0 };
	app.vault.adapter = {
		exists: async () => disk.text !== null,
		stat: async () => (disk.text === null ? null : { type: 'file', mtime: disk.mtime, size: disk.text.length }),
		read: async () => {
			disk.reads++;
			if (disk.fail) throw new Error('EACCES');
			return disk.text;
		},
		write: async (path, text) => {
			assert.equal(path, '.antidianignore');
			if (disk.full) throw new Error('ENOSPC');
			disk.text = text;
			disk.mtime++;
		},
	};
	return disk;
}

test('every tool call follows the rules file as it is on disk', async () => {
	const { app } = setup();
	const disk = withDisk(app, null);
	let changes = 0;
	const file = new ObsidianIgnoreFile(app, () => changes++);
	const vault = new ObsidianVaultAdapter(app, file);
	const staging = new ChangeStagingManager();
	const registry = createVaultToolRegistry({
		vault,
		templates: {},
		staging,
		overlay: new StagedVaultOverlay(vault, staging),
		beforeToolCall: () => file.refresh(),
	});
	const read = () => registry.get('read_note').execute({ path: 'Private/Diary.md' });
	assert.match((await read()).content, /password/);

	disk.text = 'Private/';
	disk.mtime++;
	await assert.rejects(read, /antidianignore/);
	await assert.rejects(read, /antidianignore/);
	assert.equal(disk.reads, 1, 'an unchanged file is not read again');

	disk.text = null;
	assert.match((await read()).content, /password/);
	assert.equal(changes, 3);
});

test('rules that cannot be read hide everything until they can', async (t) => {
	t.mock.method(console, 'error', () => {});
	const { app } = setup();
	const disk = withDisk(app, 'Private/');
	disk.fail = true;
	const file = new ObsidianIgnoreFile(app);
	await file.refresh();
	await file.refresh();
	assert.equal(file.ignores('Home.md'), true);
	disk.fail = false;
	await file.refresh();
	assert.equal(file.ignores('Home.md'), false);
	assert.equal(file.ignores('Private/Diary.md'), true);
});

test('saving applies at once, and saving nothing makes no file', async () => {
	const { app } = setup();
	const disk = withDisk(app, null);
	const file = new ObsidianIgnoreFile(app);
	await file.save('  \n');
	assert.equal(disk.text, null);
	await file.save('Private/\n');
	assert.equal(await file.read(), 'Private/\n');
	assert.equal(file.ignores('Private/Diary.md'), true);
});

/** `rules` after one rename; `others` are the other paths in the vault (folders end in `/`). */
function follow(rules, from, to, others = []) {
	const entry = (path) => ({ path: path.replace(/\/$/, ''), folder: path.endsWith('/') });
	const { path, folder } = entry(to);
	return followRenames(rules, [{ from: entry(from).path, to: path, folder }], [to, ...others].map(entry));
}

test('a line that names a renamed or moved file follows it', () => {
	for (const [rules, from, to, expected] of [
		// Files, by path and by name.
		['Work/a.md', 'Work/a.md', 'Work/b.md', 'Work/b.md'],
		['Work/a.md', 'Work/a.md', 'a.md', '/a.md'],
		['/a.md', 'a.md', 'b.md', '/b.md'],
		['/a.md', 'a.md', 'Work/a.md', '/Work/a.md'],
		['a.md', 'Work/a.md', 'Work/b.md', 'b.md'],
		['a.md', 'a.md', 'Work/a.md', 'a.md'],
		// Folders, and paths that go through them.
		['Journal/', 'Journal/', 'Diary/', 'Diary/'],
		['Journal/', 'Journal/', 'Archive/Journal/', 'Journal/'],
		['/Journal/', 'Journal/', 'Archive/Diary/', '/Archive/Diary/'],
		['Private/*\n!Private/ok.md', 'Private/', 'Secret/', 'Secret/*\n!Secret/ok.md'],
		['Clients/*/contract.md', 'Clients/', 'Work/Clients/', 'Work/Clients/*/contract.md'],
		['Work/Clients/**', 'Work/', 'Job/', 'Job/Clients/**'],
		// Exceptions name one file, so they keep its full path.
		['Private/*\n!Private/ok.md', 'Private/ok.md', 'Private/fine.md', 'Private/*\n!Private/fine.md'],
		['*.pdf\n!Shared.pdf', 'Shared.pdf', 'Public.pdf', '*.pdf\n!/Public.pdf'],
		// Case, Unicode form, and special characters.
		['nhật ký/', 'Nhật ký/'.normalize('NFD'), 'Sổ tay/', 'Sổ tay/'],
		['Work/\\[old\\] a.md', 'Work/[old] a.md', 'Work/[new] *a*.md', 'Work/\\[new] \\*a\\*.md'],
		['What is X?.md', 'What is X?.md', 'Why X?.md', 'Why X?.md'],
		['a.md', 'a.md', '#a.md', '\\#a.md'],
		['\\!a.md', '!a.md', '!b.md', '\\!b.md'],
		// The rest of the file is kept as written.
		['﻿# Work/a.md\r\n\r\nWork/a.md  \r\n*.pdf\r\n', 'Work/a.md', 'b.md', '﻿# Work/a.md\r\n\r\n/b.md  \r\n*.pdf\r\n'],
	]) {
		assert.equal(follow(rules, from, to), expected, `${rules}: ${from} → ${to}`);
		// What the rules hid is still hidden, and nothing else is.
		const hidden = (text, path) => new IgnoreRules(text).ignores(path);
		const inside = (path) => (path.endsWith('/') ? `${path}ok.md` : path);
		assert.equal(hidden(expected, inside(to)), hidden(rules, inside(from)), to);
	}
});

test('lines that do not name the renamed file stay as they are', () => {
	for (const [rules, from, to] of [
		['*.pdf', 'a.pdf', 'b.pdf'],
		['Journal/', 'Journal.md', 'Diary.md'],
		['Journal/', 'Journal', 'Diary'],
		['Private/', 'Private/a.md', 'Home.md'],
		['# Journal/', 'Journal/', 'Diary/'],
		['/a.md', 'Work/a.md', 'Work/b.md'],
		['Work', 'Workshop/', 'Studio/'],
		['', 'a.md', 'b.md'],
	]) {
		assert.equal(follow(rules, from, to), rules, `${rules}: ${from} → ${to}`);
	}
});

test('a name used more than once keeps hiding the others, and hides nothing new', () => {
	assert.equal(follow('Journal/', 'Journal/', 'Diary/', ['Work/Journal/']), 'Journal/\nDiary/');
	assert.equal(follow('Journal/', 'Journal/', 'Diary/', ['Work/Diary/']), '/Diary/');
	assert.equal(follow('a.md', 'Work/a.md', 'Work/b.md', ['a.md', 'b.md']), 'a.md\nWork/b.md');
	// A file of that name is not what a folder line names.
	assert.equal(follow('Journal/', 'Journal/', 'Diary/', ['Work/Journal', 'Work/Diary']), 'Diary/');
});

test('moving a visible file does not change what a line hides', () => {
	// The agent can move Public/key.md, since the exception shows it.
	const rules = 'key.md\n!Public/key.md';
	assert.equal(follow(rules, 'Public/key.md', 'Public/x.md'), 'key.md\n!Public/x.md');
});

/** The rules file of a vault that reports renames to it. */
async function setupRenames(rules) {
	const fake = setup();
	const disk = withDisk(fake.app, rules);
	const file = new ObsidianIgnoreFile(fake.app);
	await file.refresh();
	return { ...fake, disk, file, rename: (from, to) => fake.rename(from, to, (f, old) => file.renamed(f, old)) };
}

test('renaming a folder updates the file before the next tool call', async () => {
	const { app, disk, file, rename } = await setupRenames('# mine\nPrivate/*\n!Private/Plan.md\n');
	rename('Private', 'Work/Secret');
	await file.refresh();
	assert.equal(disk.text, '# mine\nWork/Secret/*\n!Work/Secret/Plan.md\n');
	assert.equal(disk.mtime, 2, 'written once for the folder and its files');
	const vault = new ObsidianVaultAdapter(app, file);
	await assert.rejects(vault.readNote({ path: 'Work/Secret/Diary.md' }), /antidianignore/);
	assert.match((await vault.readNote({ path: 'Work/Secret/Plan.md' })).content, /password/);
});

test('renames one after another, and back, are all followed', async () => {
	const { disk, file, rename } = await setupRenames('Private/Diary.md');
	rename('Private/Diary.md', 'Private/Log.md');
	const first = file.refresh();
	rename('Private', 'P');
	await first;
	assert.equal(disk.text, 'P/Log.md');
	rename('P/Log.md', 'Private/Diary.md');
	await file.refresh();
	assert.equal(disk.text, 'Private/Diary.md');
	const { mtime } = disk;
	rename('Home.md', 'Start.md');
	await file.refresh();
	assert.equal(disk.mtime, mtime, 'other renames do not write the file');
});

test('a renamed file stays hidden when the rules cannot be written', async (t) => {
	t.mock.method(console, 'error', () => {});
	const { disk, file, rename } = await setupRenames('Private/');
	disk.full = true;
	rename('Private', 'Secret');
	await file.refresh();
	assert.equal(disk.text, 'Private/');
	assert.equal(file.ignores('Secret/Diary.md'), true);
});

test('no rules file is made for a rename, and an open editor follows it', async () => {
	const { disk, file, rename } = await setupRenames(null);
	let draft = 'Private/\nHome.md';
	const stop = file.onRenames((followed) => (draft = followed(draft)));
	rename('Private', 'Secret');
	await file.refresh();
	assert.equal(disk.text, null);
	assert.equal(draft, 'Secret/\nHome.md');
	stop();
	file.renamed(new TFile('Start.md', 1), 'Home.md');
	await file.refresh();
	assert.equal(draft, 'Secret/\nHome.md');
});
