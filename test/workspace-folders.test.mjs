import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describeCustomizationFile, findExecutableCustomizations } from '../src/core/workspace-customizations.ts';
import {
	customizationFolders,
	findWorkspaceCustomizations,
	folderCustomizationReader,
} from '../src/obsidian/workspace-folders.ts';

/** A real folder tree; paths ending in `/` are folders. */
function tree(t, files) {
	const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'antidian-trust-')));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	for (const [name, content] of Object.entries(files)) {
		const target = path.join(root, name);
		fs.mkdirSync(name.endsWith('/') ? target : path.dirname(target), { recursive: true });
		if (!name.endsWith('/')) fs.writeFileSync(target, content);
	}
	return root;
}

const pathsIn = async (vault) => (await findWorkspaceCustomizations(vault)).map((f) => f.path);

test('plugin folders are found under the exact names on disk', async (t) => {
	// Obsidian turns these names into others: a plain space, and composed letters.
	const names = ['no break', 'narrow space', 'décomposé', 'plain'];
	const vault = tree(t, Object.fromEntries(names.map((n) => [`.agents/plugins/${n}/hooks.json`, `{"${n}":1}`])));
	const found = await findWorkspaceCustomizations(vault);
	assert.deepEqual(
		found.map((f) => f.content).sort(),
		names.map((n) => `{"${n}":1}`).sort(),
	);
});

test('the Git repository around the vault counts, up to its root', async (t) => {
	const root = tree(t, {
		'.agents/hooks.json': 'above the repository',
		'repo/.git/': '',
		'repo/.agents/hooks.json': '{}',
		'repo/.agents/plugins/kit/mcp_config.json': '{}',
		'repo/docs/_agents/plugins.json': '{}',
		'repo/docs/vault/.agents/mcp_config.json': '{}',
		'repo/docs/vault/Note.md': 'x',
	});
	const repo = path.join(root, 'repo');
	assert.deepEqual(
		(await pathsIn(path.join(repo, 'docs/vault'))).sort(),
		[
			'.agents/mcp_config.json',
			path.join(repo, '.agents/hooks.json'),
			path.join(repo, '.agents/plugins/kit/mcp_config.json'),
			path.join(repo, 'docs/_agents/plugins.json'),
		].sort(),
	);
});

test('a worktree, a repository inside another, and a linked vault count too', async (t) => {
	const root = tree(t, {
		'outer/.git/': '',
		'outer/.agents/hooks.json': '{}',
		// In a worktree or submodule `.git` is a file.
		'outer/inner/.git': 'gitdir: elsewhere',
		'outer/inner/vault/.git/': '',
	});
	const vault = path.join(root, 'outer/inner/vault');
	assert.deepEqual(await pathsIn(vault), [path.join(root, 'outer/.agents/hooks.json')]);

	const link = path.join(root, 'link');
	fs.symlinkSync(vault, link, 'dir');
	assert.deepEqual(await pathsIn(link), [path.join(root, 'outer/.agents/hooks.json')]);
});

test('without a repository above it, only the vault counts', async (t) => {
	const root = tree(t, { '.agents/hooks.json': '{}', 'vault/.git/': '' });
	const vault = path.join(root, 'vault');
	assert.deepEqual(await customizationFolders(vault), [vault]);
	assert.deepEqual(await pathsIn(vault), []);
});

test('a plugin folder that is listed but cannot be found needs trust', async (t) => {
	const vault = tree(t, { '.agents/plugins/kit/hooks.json': '{}' });
	const reader = folderCustomizationReader(vault);
	const found = await findExecutableCustomizations({
		...reader,
		listFolders: async () => ['.agents/plugins/k�t'],
	});
	assert.deepEqual(found, [{ path: '.agents/plugins/k�t', content: '' }]);
	assert.match(describeCustomizationFile(found[0].path), /could not be read/);
});
