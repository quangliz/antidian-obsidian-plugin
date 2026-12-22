import test from 'node:test';
import assert from 'node:assert/strict';
import { VAULT_TOOL_ENTRIES, VAULT_TOOL_GUIDE } from '../src/core/tools/guide.ts';
import { createVaultToolRegistry } from '../src/core/tools/vault-registry.ts';
import { DEFAULT_AGENT_SYSTEM_PROMPT } from '../src/core/agent/index.ts';

// The factories only use their dependencies when a tool runs. Pass every one, optional too, so no tool goes unchecked.
const unused = new Proxy({}, { get: () => () => undefined });
const tools = createVaultToolRegistry({ vault: unused, templates: unused, staging: unused, overlay: unused, conversations: unused }).getAll();

/** `name(a, b?)` -> { name, args: [{ name, optional }] } */
function parseForm(form) {
	const m = /^(\w+)\((.*)\)$/.exec(form);
	assert.ok(m, `not a call form: ${form}`);
	const args = m[2]
		.split(',')
		.map((a) => a.trim())
		.filter(Boolean)
		.map((a) => ({ name: a.replace(/\?$/, ''), optional: a.endsWith('?') }));
	return { name: m[1], args };
}

test('the system prompt gives every vault tool its arguments, since agy shows the model tool names only', () => {
	const guided = new Map();
	for (const entry of VAULT_TOOL_ENTRIES) {
		for (const form of entry.forms) {
			const { name, args } = parseForm(form);
			guided.set(name, [...(guided.get(name) ?? []), args]);
		}
	}
	for (const tool of tools) {
		if (tool.name === 'update_focus') {
			assert.match(DEFAULT_AGENT_SYSTEM_PROMPT, /`update_focus\(focus\)`/);
			assert.deepEqual(Object.keys(tool.schema.properties), ['focus']);
			continue;
		}
		const forms = guided.get(tool.name);
		assert.ok(forms, `${tool.name} is missing from the tool guide`);
		const props = Object.keys(tool.schema.properties ?? {});
		const required = new Set(tool.schema.required ?? []);
		const named = new Set(forms.flat().map((a) => a.name));
		assert.deepEqual([...named].sort(), [...props].sort(), `${tool.name}: guide arguments differ from its schema`);
		for (const args of forms) {
			for (const r of required) {
				assert.ok(args.some((a) => a.name === r && !a.optional), `${tool.name}: required "${r}" must be in every form, unmarked`);
			}
			if (forms.length === 1) {
				for (const a of args) assert.equal(a.optional, !required.has(a.name), `${tool.name}: "${a.name}" optional mark`);
			}
		}
		guided.delete(tool.name);
	}
	assert.deepEqual([...guided.keys()], [], 'the guide names tools that do not exist');
	assert.ok(DEFAULT_AGENT_SYSTEM_PROMPT.includes(VAULT_TOOL_GUIDE));
});

test('the system prompt stays short and calm', () => {
	// About 1.1k tokens; it is sent with every model call of every turn.
	assert.ok(DEFAULT_AGENT_SYSTEM_PROMPT.length < 5000, `system prompt is ${DEFAULT_AGENT_SYSTEM_PROMPT.length} chars`);
	assert.doesNotMatch(DEFAULT_AGENT_SYSTEM_PROMPT, /\b(ALWAYS|NEVER|MUST|CRITICAL|IMPORTANT)\b/);
});
