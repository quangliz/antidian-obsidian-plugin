import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { ConversationRuntime } from '../src/core/conversation-runtime.ts';
import { createReadOnlyToolRegistry, createVaultToolRegistry } from '../src/core/tools/vault-registry.ts';
import { ChangeStagingManager, StagedVaultOverlay } from '../src/core/transactions/index.ts';

const vault = {};
const templates = {};
const names = (registry) => registry.getAll().map((t) => t.name).sort();

test('the read-only registry has no tool that writes', () => {
	const tools = createReadOnlyToolRegistry({ vault, templates }).getAll();
	assert.ok(tools.length > 0);
	assert.ok(tools.every((t) => !t.mutates), tools.filter((t) => t.mutates).map((t) => t.name).join(', '));
});

test('the full registry adds the write tools and update_focus', () => {
	const staging = new ChangeStagingManager();
	const full = names(createVaultToolRegistry({ vault, templates, staging, overlay: new StagedVaultOverlay(vault, staging) }));
	for (const name of names(createReadOnlyToolRegistry({ vault, templates }))) assert.ok(full.includes(name), name);
	for (const name of ['create_note', 'replace_block', 'patch_note', 'append_note', 'update_frontmatter', 'edit_note', 'move_note', 'delete_note', 'update_focus']) {
		assert.ok(full.includes(name), name);
	}
});

test('each conversation tab gets its own backend and staging, sharing the applicator', async () => {
	const applicator = {};
	const deps = {
		vault,
		templates,
		validator: {},
		diffGenerator: {},
		applicator,
		readOnlyTools: createReadOnlyToolRegistry({ vault, templates }),
		providerOptions: { quotaFetcher: async () => null },
		sideChatOptions: {},
	};
	const a = new ConversationRuntime(deps);
	const b = new ConversationRuntime(deps);
	assert.notEqual(a.provider, b.provider);
	assert.notEqual(a.agent, b.agent);
	assert.notEqual(a.provider.getMcpToolServer(), b.provider.getMcpToolServer());
	assert.notEqual(a.agent.getStagingManager(), b.agent.getStagingManager());
	assert.notEqual(a.sideChat, b.sideChat);
	assert.equal(a.provider.getSessionId(), null, 'nothing starts before the first prompt');
	await a.destroy();
	await a.destroy();
	assert.ok(a.isDestroyed());
	assert.ok(!b.isDestroyed());
	await b.destroy();
});
