import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
	describeCustomizationFile,
	findExecutableCustomizations,
	fingerprintCustomizations,
	isCustomizationTrusted,
} from '../src/core/workspace-customizations.ts';

/** An in-memory vault: file paths to contents; folders are implied by the paths. */
function reader(files) {
	const paths = Object.keys(files);
	const isFolder = (p) => paths.some((f) => f.startsWith(`${p}/`));
	return {
		exists: async (p) => p in files || isFolder(p),
		listFolders: async (p) => [
			...new Set(
				paths
					.filter((f) => f.startsWith(`${p}/`))
					.map((f) => f.slice(p.length + 1))
					.filter((rest) => rest.includes('/'))
					.map((rest) => `${p}/${rest.slice(0, rest.indexOf('/'))}`),
			),
		],
		read: async (p) => {
			if (!(p in files)) throw new Error('missing');
			return files[p];
		},
	};
}

test('finds hooks, plugin configs, and plugin hooks or servers in every root spelling', async () => {
	const found = await findExecutableCustomizations(
		reader({
			'.agents/hooks.json': '{"a":{}}',
			'.agents/skills/x/SKILL.md': 'skill',
			'.agents/rules/r.md': 'rule',
			'_agent/plugins.json': '{}',
			'.agents/plugins/kit/plugin.json': '{}',
			'.agents/plugins/kit/hooks.json': '{}',
			'.agents/plugins/kit/mcp.json': '{}',
			'.agents/plugins/plain/plugin.json': '{}',
			'Notes/.agents/hooks.json': 'not at the vault root',
		}),
	);
	assert.deepEqual(
		found.map((f) => f.path),
		[
			'_agent/plugins.json',
			'.agents/hooks.json',
			'.agents/plugins/kit/hooks.json',
			'.agents/plugins/kit/mcp.json',
		].sort((a, b) => a.localeCompare(b)),
	);
});

test('a vault with only skills and rules needs no trust', async () => {
	const found = await findExecutableCustomizations(
		reader({ '.agents/skills/x/SKILL.md': 'skill', 'AGENTS.md': 'rules' }),
	);
	assert.deepEqual(found, []);
	assert.equal(isCustomizationTrusted(found, null), true);
});

test('trust covers the exact files and contents it was given', () => {
	const files = [{ path: '.agents/hooks.json', content: '{"a":1}' }];
	const fp = fingerprintCustomizations(files);
	assert.equal(isCustomizationTrusted(files, fp), true);
	assert.equal(isCustomizationTrusted(files, null), false);
	assert.equal(
		isCustomizationTrusted([{ path: '.agents/hooks.json', content: '{"a":2}' }], fp),
		false,
	);
	assert.equal(
		isCustomizationTrusted([...files, { path: '.agents/mcp_config.json', content: '{}' }], fp),
		false,
	);
	// Order does not matter.
	const two = [
		{ path: 'b', content: '2' },
		{ path: 'a', content: '1' },
	];
	assert.equal(fingerprintCustomizations(two), fingerprintCustomizations([...two].reverse()));
});

test('describes what each file can do', () => {
	assert.match(describeCustomizationFile('.agents/hooks.json'), /shell commands/);
	assert.match(describeCustomizationFile('.agents/plugins.json'), /plugins/);
	assert.match(describeCustomizationFile('.agents/plugins/kit/mcp.json'), /local programs/);
});
