import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { createFakeApp } from './vault-obsidian-stub.mjs';
import { ChangeStagingManager } from '../src/core/transactions/index.ts';
import { ChangeSetValidator } from '../src/core/transactions/validator.ts';
import { ChangeSetDiffGenerator } from '../src/core/transactions/diff.ts';
import { MutationGate } from '../src/core/transactions/gate.ts';
import { ChangeSetApplicator } from '../src/core/transactions/applicator.ts';
import { parseHistoryEntries } from '../src/core/transactions/history.ts';
import { ReadTracker } from '../src/core/transactions/read-tracker.ts';
import { FileQueue } from '../src/core/transactions/file-queue.ts';
import { applyOperationToContent } from '../src/core/transactions/overlay.ts';

// The adapter's only runtime dependency outside the repo is Obsidian; stub it.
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
hook.deregister();

function setup(files) {
	const fake = createFakeApp(files);
	return { ...fake, vault: new ObsidianVaultAdapter(fake.app) };
}

const changeSet = (operations) => ({ id: 'cs', operations, createdAt: 0, status: 'staged' });

test('names with "..." stay inside the vault; ".." segments do not', () => {
	const { vault } = setup({});
	assert.equal(vault.isPathWithinVault('Ideas/So... what.md'), true);
	assert.equal(vault.isPathWithinVault('Notes..md'), true);
	assert.equal(vault.isPathWithinVault('../outside.md'), false);
	assert.equal(vault.isPathWithinVault('a/../b.md'), false);
	assert.equal(vault.isPathWithinVault('.obsidian/app.json'), false);
});

test('a note whose name has "..." can be edited', async () => {
	const { vault } = setup({ 'Ideas/So... what.md': 'An idea\n' });
	const result = await new ChangeSetValidator(vault).validate(
		changeSet([{ id: 'op', type: 'replace-block', path: 'Ideas/So... what.md', oldText: 'An idea', newText: 'A good idea' }]),
	);
	assert.deepEqual(result.errors, []);
});

test('a dot in a note name is not an extension', () => {
	const { vault } = setup({ 'Scripts/tool.lua': 'print(1)\n' });
	assert.equal(vault.normalizePath('People/Dr. Smith'), 'People/Dr. Smith.md');
	assert.equal(vault.normalizePath('Projects/v1.2 release'), 'Projects/v1.2 release.md');
	assert.equal(vault.normalizePath('Meeting 12.12'), 'Meeting 12.12.md');
	assert.equal(vault.normalizePath('Board.canvas'), 'Board.canvas');
	assert.equal(vault.normalizePath('data.json'), 'data.json');
	assert.equal(vault.normalizePath('Note.md'), 'Note.md');
	// An existing file keeps its path, whatever its extension.
	assert.equal(vault.normalizePath('Scripts/tool.lua'), 'Scripts/tool.lua');
});

test('creating "Dr. Smith" makes a Markdown note', async () => {
	const { vault, contentOf } = setup({});
	await vault.apply(changeSet([{ id: 'op', type: 'create', path: 'People/Dr. Smith', content: '# Dr. Smith\n' }]));
	assert.equal(contentOf('People/Dr. Smith.md'), '# Dr. Smith\n');
	assert.equal(contentOf('People/Dr. Smith'), null);
});

test('reading a heading the note lacks says so instead of labelling the whole note with it', async () => {
	const { vault } = setup({ 'Tasks.md': '# Title\n\n## Tasks\n\n- a\n' });
	const missing = await vault.readNote({ path: 'Tasks.md', heading: 'Does not exist' });
	assert.equal(missing.headingNotFound, true);
	assert.equal(missing.heading, undefined);
	assert.equal(missing.content, '# Title\n\n## Tasks\n\n- a\n');
	const found = await vault.readNote({ path: 'Tasks.md', heading: 'Tasks' });
	assert.equal(found.heading, 'Tasks');
	assert.equal(found.headingNotFound, undefined);
});

test('patch_note writes exactly what was validated and shown in the diff', async () => {
	const base = '# Title\n\n## Tasks\n\n- a\n\n## Notes\n\nkeep me\n';
	for (const op of [
		{ id: 'op', type: 'patch-section', path: 'Tasks.md', heading: 'Notes', content: 'keep me\nand more' },
		{ id: 'op', type: 'patch-section', path: 'Tasks.md', heading: 'Tasks', content: '- a\n- b' },
	]) {
		const { vault, contentOf } = setup({ 'Tasks.md': base });
		const expected = applyOperationToContent(base, op);
		await vault.apply(changeSet([op]));
		assert.equal(contentOf('Tasks.md'), expected.content, `patching "${op.heading}"`);
	}
});

test('patch_note does not depend on a metadata cache that lags behind the file', async () => {
	const { app, vault, contentOf, freezeCache } = setup({ 'Tasks.md': '# Title\n\n## Tasks\n\n- a\n\n## Notes\n\nkeep me\n' });
	freezeCache();
	const file = app.vault.getAbstractFileByPath('Tasks.md');
	await app.vault.modify(file, '# Title\n\nA long intro added at the top.\n\n## Tasks\n\n- a\n\n## Notes\n\nkeep me\n');
	const op = { id: 'op', type: 'patch-section', path: 'Tasks.md', heading: 'Tasks', content: '- a\n- b' };
	await vault.apply(changeSet([op]));
	assert.equal(contentOf('Tasks.md'), '# Title\n\nA long intro added at the top.\n\n## Tasks\n\n- a\n- b\n\n## Notes\n\nkeep me\n');
});

test('search returns one result per file, so one note cannot fill every slot', async () => {
	const { vault } = setup({
		'Big.md': '# Kafka intro\n\n## Kafka setup\n\n## Kafka tuning\n\nkafka kafka\n',
		'Other.md': 'Some notes about kafka.\n',
	});
	const results = await vault.searchNotes({ query: 'kafka', limit: 3 });
	assert.deepEqual(results.map((r) => r.path), ['Big.md', 'Other.md']);
	assert.ok(results[0].matches > 1);
});

test('the agent cannot write the hook, plugin, or MCP files agy runs', async () => {
	const { vault } = setup({ 'Note.md': 'x\n' });
	const validator = new ChangeSetValidator(vault);
	for (const path of [
		'_agents/hooks.json',
		'.agents/hooks.json',
		'.Agents/Hooks.json',
		'_agent/mcp_config.json',
		'.agent/plugins.json',
		'_agents/plugins/kit/hooks.json',
		'.agents/plugins/kit/run.sh',
	]) {
		const result = await validator.validate(changeSet([{ id: 'op', type: 'create', path, content: '{}' }]));
		assert.equal(result.errors[0]?.code, 'protected_path', path);
	}
	const moved = await validator.validate(
		changeSet([{ id: 'op', type: 'move', path: 'Note.md', newPath: '_agents/hooks.json' }]),
	);
	assert.equal(moved.errors[0]?.code, 'protected_path');
	// Skills, rules, and other notes in those folders are still the user's to have edited.
	for (const path of ['.agents/skills/review/SKILL.md', '_agents/rules/style.md', '_agents/hooks notes.md']) {
		const result = await validator.validate(changeSet([{ id: 'op', type: 'create', path, content: 'x' }]));
		assert.deepEqual(result.errors, [], path);
	}
});

function createGate(vault) {
	const staging = new ChangeStagingManager();
	const gate = new MutationGate({
		staging,
		validator: new ChangeSetValidator(vault),
		diffGenerator: new ChangeSetDiffGenerator(vault),
		applicator: {
			apply: async (single) => {
				await vault.apply(single);
				return { id: single.id, appliedAt: Date.now(), operations: [] };
			},
		},
		vault,
	});
	staging.startTurn();
	const review = (op, opts) => {
		const cs = staging.stage(op);
		const output = { staged: true, changeSetId: cs.id, operationId: cs.operations.at(-1).id };
		return gate.review({ callId: 'mcp-1', toolName: 'tool', toolArgs: {}, output }, opts);
	};
	return { gate, review };
}

test('a change waiting for approval locks its file under any spelling of the path', async () => {
	const { vault } = setup({ 'Projects/Foo.md': 'alpha\nbeta\n' });
	const { review } = createGate(vault);
	const opts = { mode: 'ask', requestApproval: () => new Promise(() => {}) };
	const first = await review({ type: 'replace-block', path: 'Foo', oldText: 'alpha', newText: 'ALPHA' }, opts);
	assert.equal(first.pendingApproval, true);
	const second = await review({ type: 'replace-block', path: 'Projects/Foo.md', oldText: 'beta', newText: 'BETA' }, opts);
	assert.equal(second.pendingApproval, undefined);
	assert.match(second.error, /earlier change waiting/);
});

test('a read under one spelling guards an edit under another', async () => {
	const { app, vault, contentOf } = setup({ 'Projects/Foo.md': 'alpha\nbeta\n' });
	const reads = new Map();
	const { review } = createGate(vault);
	const opts = {
		mode: 'auto',
		recordReadMtime: (p, m) => reads.set(p, m),
		getReadMtime: (p) => reads.get(p),
	};
	// read_note records the path its read resolved to.
	const note = await vault.readNote({ path: 'Projects/Foo' });
	reads.set(note.path, note.mtime);
	await app.vault.modify(app.vault.getAbstractFileByPath('Projects/Foo.md'), 'alpha\nbeta\nuser line\n');
	const out = await review({ type: 'edit', path: 'Projects/Foo', content: 'agent\n' }, opts);
	assert.equal(out.applied, false);
	assert.match(out.error, /stale_base/);
	assert.equal(contentOf('Projects/Foo.md'), 'alpha\nbeta\nuser line\n');
});

test('edit_note on an existing file needs a read first', async () => {
	const { vault, contentOf } = setup({ 'Note.md': '# Note\n\nuser text\n' });
	const reads = new Map();
	const { review } = createGate(vault);
	const opts = { mode: 'auto', recordReadMtime: (p, m) => reads.set(p, m), getReadMtime: (p) => reads.get(p) };
	const blind = await review({ type: 'edit', path: 'Note.md', content: 'agent\n' }, opts);
	assert.equal(blind.applied, false);
	assert.match(blind.error, /read_note before replacing/);
	assert.equal(contentOf('Note.md'), '# Note\n\nuser text\n');

	const note = await vault.readNote({ path: 'Note.md' });
	reads.set(note.path, note.mtime);
	const informed = await review({ type: 'edit', path: 'Note.md', content: 'agent\n' }, opts);
	assert.equal(informed.applied, true);
	// Its own write counts as a read: a second edit in the same session goes through.
	const again = await review({ type: 'edit', path: 'Note.md', content: 'agent 2\n' }, opts);
	assert.equal(again.applied, true);
	// A new note needs no read.
	const created = await review({ type: 'create', path: 'New.md', content: 'x\n' }, opts);
	assert.equal(created.applied, true);
});

/** Gates that share one vault, undo history, and queue, like conversations in tabs. */
function createConversations(files, count = 1) {
	const fake = setup(files);
	const validator = new ChangeSetValidator(fake.vault);
	const queue = new FileQueue();
	const applicator = new ChangeSetApplicator(fake.vault, validator, undefined, queue);
	const conversations = Array.from({ length: count }, () => {
		const staging = new ChangeStagingManager();
		const gate = new MutationGate({
			staging,
			validator,
			diffGenerator: new ChangeSetDiffGenerator(fake.vault),
			applicator,
			vault: fake.vault,
			queue,
		});
		staging.startTurn();
		const reads = new ReadTracker();
		const opts = {
			mode: 'auto',
			recordReadMtime: (p, m, whole = false) => reads.record(p, m, whole),
			getReadMtime: (p) => reads.mtime(p),
			getWholeReadMtime: (p) => reads.wholeMtime(p),
		};
		return {
			read: async (path, heading) => {
				const note = await fake.vault.readNote({ path, heading });
				reads.record(note.path, note.mtime, note.heading === undefined);
			},
			outline: async (path) => {
				const outline = await fake.vault.getNoteOutline(path);
				reads.record(outline.path, outline.mtime, false);
			},
			// The tools take the base from the path as the model spelled it.
			write: (op, extra) => {
				const cs = staging.stage({ ...op, baseMtime: reads.mtime(op.path) });
				const output = { staged: true, changeSetId: cs.id, operationId: cs.operations.at(-1).id };
				return gate.review({ callId: 'mcp-1', toolName: 'tool', toolArgs: {}, output }, Object.defineProperties({ ...opts }, Object.getOwnPropertyDescriptors(extra ?? {})));
			},
		};
	});
	return { ...fake, applicator, conversations };
}

test('Auto edits made to one note at the same time are all kept, and undone one by one', async () => {
	const original = '---\nstatus: a\n---\nalpha\nbeta\n\n## Log\n\n- a\n';
	const { applicator, contentOf, conversations } = createConversations({ 'Projects/Foo.md': original });
	const [chat] = conversations;
	await chat.read('Projects/Foo.md');
	const results = await Promise.all([
		chat.write({ type: 'replace-block', path: 'Projects/Foo.md', oldText: 'alpha', newText: 'ALPHA' }),
		chat.write({ type: 'replace-block', path: 'Foo', oldText: 'beta', newText: 'BETA' }),
		chat.write({ type: 'append', path: 'Projects/Foo.md', heading: 'Log', content: '- b' }),
		chat.write({ type: 'update-frontmatter', path: 'Projects/Foo.md', set: { status: 'b' } }),
	]);
	assert.deepEqual(results.map((r) => r.error ?? r.applied), [true, true, true, true]);
	assert.equal(contentOf('Projects/Foo.md'), '---\nstatus: b\n---\nALPHA\nBETA\n\n## Log\n\n- a\n\n- b\n');

	for (const { appliedChangeSetId } of results.reverse()) {
		assert.equal((await applicator.rollback(appliedChangeSetId)).success, true);
	}
	assert.equal(contentOf('Projects/Foo.md'), original);
});

test('the user approves the file a change really hits, and the history names it', async () => {
	const { applicator, contentOf, conversations } = createConversations({ 'Projects/Foo.md': 'alpha\n' });
	const [chat] = conversations;
	await chat.read('Projects/Foo.md');
	const asked = [];
	let decide;
	const pending = await chat.write(
		{ type: 'replace-block', path: 'Foo', oldText: 'alpha', newText: 'ALPHA' },
		{
			mode: 'ask',
			turnStartedAt: 1234,
			requestApproval: (request) => {
				asked.push([request.operation.path, request.diff.path]);
				return new Promise((resolve) => (decide = resolve));
			},
		},
	);
	assert.equal(pending.pendingApproval, true);
	assert.deepEqual(asked, [['Projects/Foo.md', 'Projects/Foo.md']]);

	decide('approve');
	while (applicator.history.list().length === 0) await new Promise((resolve) => setTimeout(resolve, 1));
	const [entry] = applicator.history.list();
	assert.equal(contentOf('Projects/Foo.md'), 'ALPHA\n');
	assert.equal(entry.operations[0].path, 'Projects/Foo.md');
	// Kept so a rewind of the reopened conversation finds exactly this change.
	assert.equal(entry.turnStartedAt, 1234);
	assert.equal(parseHistoryEntries(JSON.parse(JSON.stringify({ entries: [entry] })))[0].turnStartedAt, 1234);
});

test('a whole-note rewrite made at the same time as another edit is refused, not written over it', async () => {
	for (const path of ['Projects/Foo.md', 'Foo']) {
		const { contentOf, conversations } = createConversations({ 'Projects/Foo.md': 'alpha\nbeta\n' });
		const [chat] = conversations;
		await chat.read('Projects/Foo.md');
		const [edit, rewrite] = await Promise.all([
			chat.write({ type: 'replace-block', path: 'Projects/Foo.md', oldText: 'alpha', newText: 'ALPHA' }),
			chat.write({ type: 'edit', path, content: 'alpha\nbeta\ngamma\n' }),
		]);
		assert.equal(edit.applied, true);
		assert.equal(rewrite.applied, false);
		assert.match(rewrite.error, /stale_base/);
		assert.equal(contentOf('Projects/Foo.md'), 'ALPHA\nbeta\n');
	}
});

test('two conversations writing one note at the same time do not lose an edit', async () => {
	for (const mode of ['auto', 'ask']) {
		const { contentOf, conversations } = createConversations({ 'Note.md': 'alpha\nbeta\n' }, 2);
		const edits = [['alpha', 'ALPHA'], ['beta', 'BETA']];
		const outcomes = await Promise.all(
			conversations.map(async (chat, i) => {
				const [oldText, newText] = edits[i];
				let onDecided;
				const decided = new Promise((resolve) => {
					onDecided = (_callId, output) => resolve(output);
				});
				const requestApproval = async () => 'approve';
				const output = await chat.write(
					{ type: 'replace-block', path: 'Note.md', oldText, newText },
					{ mode, requestApproval, onDecided },
				);
				return output.pendingApproval ? decided : output;
			}),
		);
		assert.deepEqual(outcomes.map((o) => o.error ?? o.applied), [true, true], mode);
		assert.equal(contentOf('Note.md'), 'ALPHA\nBETA\n', mode);
	}
});

test('a write is worked out from what the file holds at that moment', async () => {
	const { app, vault, contentOf } = setup({ 'Note.md': 'alpha\nbeta\n' });
	const { process } = app.vault;
	// The user saves the note after the agent's change starts and before it is written.
	app.vault.process = async (file, fn) => {
		await app.vault.modify(file, 'alpha\nbeta\nuser line\n');
		return process(file, fn);
	};
	await vault.apply(changeSet([{ id: 'op', type: 'replace-block', path: 'Note.md', oldText: 'alpha', newText: 'ALPHA' }]));
	assert.equal(contentOf('Note.md'), 'ALPHA\nbeta\nuser line\n');
	await assert.rejects(
		vault.apply(changeSet([{ id: 'op', type: 'replace-block', path: 'Note.md', oldText: 'gone', newText: 'x' }])),
		/oldText was not found/,
	);
});

test('undo keeps what the user saved just before the agent\'s change was written', async () => {
	const { app, applicator, contentOf, conversations } = createConversations({ 'Projects/Foo.md': 'alpha\nbeta\n' });
	const { process } = app.vault;
	app.vault.process = async (file, fn) => {
		await app.vault.modify(file, 'alpha\nbeta\nuser line\n');
		return process(file, fn);
	};
	const result = await conversations[0].write({ type: 'replace-block', path: 'Foo', oldText: 'alpha', newText: 'ALPHA' });
	assert.equal(contentOf('Projects/Foo.md'), 'ALPHA\nbeta\nuser line\n');
	assert.equal((await applicator.rollback(result.appliedChangeSetId)).success, true);
	assert.equal(contentOf('Projects/Foo.md'), 'alpha\nbeta\nuser line\n');
});

test('undo waits for an edit being written to the same note, and does not remove it', async () => {
	const { applicator, contentOf, conversations } = createConversations({ 'Note.md': 'alpha\nbeta\n' });
	const [chat] = conversations;
	const first = await chat.write({ type: 'replace-block', path: 'Note.md', oldText: 'alpha', newText: 'ALPHA' });
	const [second, undo] = await Promise.all([
		chat.write({ type: 'replace-block', path: 'Note.md', oldText: 'beta', newText: 'BETA' }),
		applicator.rollback(first.appliedChangeSetId),
	]);
	assert.equal(second.applied, true);
	assert.equal(undo.success, false);
	assert.equal(undo.conflicts[0].reason, 'modified');
	assert.equal(contentOf('Note.md'), 'ALPHA\nBETA\n');
	// With nothing being written, two clicks on Undo undo it once.
	const clicks = await Promise.allSettled([1, 2].map(() => applicator.rollback(second.appliedChangeSetId)));
	assert.deepEqual(clicks.map((c) => c.status), ['fulfilled', 'rejected']);
	assert.equal(contentOf('Note.md'), 'ALPHA\nbeta\n');
});

test('a note moves to the vault root under its own name, and back', async () => {
	for (const path of ['Projects/Plan.md', 'Plan']) {
		const { applicator, contentOf, conversations } = createConversations({ 'Projects/Plan.md': 'text\n' });
		const moved = await conversations[0].write({ type: 'move', path, newPath: 'Plan.md' });
		assert.equal(moved.error, undefined, path);
		assert.equal(moved.applied, true, path);
		assert.equal(contentOf('Plan.md'), 'text\n');
		assert.equal(contentOf('Projects/Plan.md'), null);
		assert.equal((await applicator.rollback(moved.appliedChangeSetId)).success, true);
		assert.equal(contentOf('Projects/Plan.md'), 'text\n');
		assert.equal(contentOf('Plan.md'), null);
	}
	// A note that really is at the target still stops the move.
	const { conversations } = createConversations({ 'Projects/Plan.md': 'a\n', 'Plan.md': 'b\n' });
	const refused = await conversations[0].write({ type: 'move', path: 'Projects/Plan.md', newPath: 'Plan.md' });
	assert.match(refused.error, /file_already_exists/);
});

test('a new note may have the name of one in another folder, and undo removes only the new one', async () => {
	const { applicator, contentOf, conversations } = createConversations({ 'Projects/Plan.md': 'old\n' });
	const [chat] = conversations;
	const created = await chat.write({ type: 'create', path: 'Plan.md', content: 'new\n' });
	assert.equal(created.error, undefined);
	assert.equal(created._diff.oldContent, '');
	assert.equal(contentOf('Plan.md'), 'new\n');
	assert.equal(contentOf('Projects/Plan.md'), 'old\n');
	assert.equal((await applicator.rollback(created.appliedChangeSetId)).success, true);
	assert.equal(contentOf('Plan.md'), null);
	assert.equal(contentOf('Projects/Plan.md'), 'old\n');

	const again = await chat.write({ type: 'create', path: 'Projects/Plan.md', content: 'x\n' });
	assert.match(again.error, /exists/);
});

test('edit_note needs a read of the whole note: an outline, a section, or an append is not one', async () => {
	const text = '# Note\n\n## A\n\nfirst\n\n## B\n\nsecond\n';
	const rewrite = { type: 'edit', path: 'Note.md', content: '# Note\n' };
	const looks = {
		outline: (chat) => chat.outline('Note.md'),
		section: (chat) => chat.read('Note.md', 'A'),
		append: (chat) => chat.write({ type: 'append', path: 'Note.md', content: 'x' }),
	};
	for (const [name, look] of Object.entries(looks)) {
		const { conversations } = createConversations({ 'Note.md': text });
		const [chat] = conversations;
		await look(chat);
		const blind = await chat.write(rewrite);
		assert.equal(blind.applied, false, name);
		assert.match(blind.error, /Read all of "Note\.md" with read_note before replacing/, name);
		await chat.read('Note.md');
		assert.equal((await chat.write(rewrite)).applied, true, name);
	}

	// After a whole read, a look at part of it and an edit of its own change nothing.
	const { app, conversations } = createConversations({ 'Note.md': text });
	const [chat] = conversations;
	await chat.read('Note.md');
	await chat.outline('Note.md');
	await chat.write({ type: 'append', path: 'Note.md', content: 'x' });
	assert.equal((await chat.write(rewrite)).applied, true);
	// An outline of a note the user has changed since does not stand for having seen the change.
	await app.vault.modify(app.vault.getAbstractFileByPath('Note.md'), 'user text\n');
	await chat.outline('Note.md');
	assert.match((await chat.write(rewrite)).error, /Read all of/);
});

test('switching Auto to Ask counts for the next write, also one already waiting its turn', async () => {
	const { contentOf, conversations } = createConversations({ 'Note.md': 'alpha\nbeta\n' });
	const [chat] = conversations;
	let mode = 'auto';
	const asked = [];
	const live = {
		get mode() {
			return mode;
		},
		requestApproval: async (request) => {
			asked.push(request.operation.newText);
			return 'reject';
		},
	};
	const first = chat.write({ type: 'replace-block', path: 'Note.md', oldText: 'alpha', newText: 'ALPHA' }, {
		mode: 'auto',
		// The user switches while the first change is being written.
		recordReadMtime: () => {
			mode = 'ask';
		},
	});
	const second = chat.write({ type: 'replace-block', path: 'Note.md', oldText: 'beta', newText: 'BETA' }, live);
	assert.equal((await first).applied, true);
	assert.equal((await second).pendingApproval, true);
	assert.deepEqual(asked, ['BETA']);
	assert.equal(contentOf('Note.md'), 'ALPHA\nbeta\n');
});

test('a look at part of a note that finishes late keeps the time of the whole read', () => {
	const reads = new ReadTracker();
	reads.record('Foo.md', 11, true);
	reads.record('Foo.md', 10, false);
	assert.equal(reads.mtime('Foo.md'), 11);
	assert.equal(reads.wholeMtime('Foo.md'), 11);
	reads.record('Foo.md', 12, false);
	assert.equal(reads.mtime('Foo.md'), 12);
	assert.equal(reads.wholeMtime('Foo.md'), undefined, 'the note changed after the whole read');
	reads.record('Foo.md', 9, true);
	assert.equal(reads.wholeMtime('Foo.md'), 9, 'a restored older note counts once read whole');
});
