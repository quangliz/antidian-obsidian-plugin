import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { ChangeSet } from '@codemirror/state';
import { InlineEditService } from '../src/core/inline-edit/service.ts';
import { ToolRegistry } from '../src/core/tools/index.ts';
import { mapInlineEditRange } from '../src/core/inline-edit/anchor.ts';

function deferred() {
	const { promise, resolve } = Promise.withResolvers();
	return { promise, resolve };
}

const request = {
	mode: 'selection', instruction: 'Tighten', notePath: 'Test.md', selectedText: 'A draft',
};

test('Inline Edit initializes lazily and settings do not start an auxiliary client', async () => {
	let starts = 0;
	const service = new InlineEditService({ readOnlyTools: new ToolRegistry() }, (opts) => {
		starts++;
		assert.equal(opts.model, 'test-model');
		assert.equal(opts.mcpToolServer.isPlanMode(), true);
		return {
			prompt: async () => ({ answer: '<replacement>Draft</replacement>' }),
			resetSession: async () => {},
			destroy: async () => {},
		};
	});
	service.setModel('test-model');
	service.setThoughtLevel('low');
	await service.resetSession();
	assert.equal(starts, 0);
	assert.deepEqual(await service.runEdit(request), { success: true, editedText: 'Draft' });
	assert.equal(starts, 1);
	await service.destroy();
});

test('cancel, reset and retry serialize on one client and preserve Plan mode', async () => {
	const entered = deferred();
	const release = deferred();
	const calls = [];
	let promptCount = 0;
	let stoppedStatus = 0;
	let server;
	const service = new InlineEditService({ readOnlyTools: new ToolRegistry() }, (opts) => {
		server = opts.mcpToolServer;
		return {
			async prompt(_prompt, _media, callbacks, signal) {
				calls.push('prompt');
				assert.equal(server.isPlanMode(), true);
				if (++promptCount === 1) {
					entered.resolve();
					await release.promise;
					assert.equal(signal.aborted, true);
					callbacks.onFocusUpdate('obsolete');
				}
				return { answer: '<replacement>Draft</replacement>' };
			},
			async resetSession() {
				assert.equal(server.isPlanMode(), true);
				calls.push('reset');
			},
			async destroy() {},
		};
	});
	const first = service.runEdit(request, { onStatus: () => stoppedStatus++ });
	await entered.promise;
	assert.match((await service.runEdit(request)).error, /already running/);
	const resetting = service.resetSession();
	const retry = service.runEdit(request);
	await Promise.resolve();
	assert.deepEqual(calls, ['prompt']);
	release.resolve();
	assert.deepEqual(await first, { success: false, error: 'Cancelled' });
	await resetting;
	assert.equal((await retry).success, true);
	assert.deepEqual(calls, ['prompt', 'reset', 'prompt']);
	assert.equal(stoppedStatus, 0);
	assert.equal(server.isPlanMode(), true);
	await service.destroy();
});

test('blocked tool results never surface an applicable partial edit, and Refine gets its notes', async () => {
	const service = new InlineEditService({}, () => ({
		async prompt(prompt) {
			assert.match(prompt, /<referenced_note path="Guide.md">\nExample/);
			return { answer: '<replacement>partial</replacement>', stopReason: 'blocked' };
		},
		async resetSession() {},
		async destroy() {},
	}));
	const result = await service.sendFollowUp('Try again', 'selection', [{ path: 'Guide.md', content: 'Example' }]);
	assert.equal(result.success, false);
	assert.equal(result.editedText, undefined);
	assert.match(result.error, /read-only/);
	await service.destroy();
});

test('CodeMirror changes preserve one cursor anchor and keep edited selections ordered', () => {
	assert.deepEqual(mapInlineEditRange({ from: 3, to: 3 }, ChangeSet.of({ from: 3, insert: 'abc' }, 8)),
		{ from: 6, to: 6 });
	assert.deepEqual(mapInlineEditRange({ from: 3, to: 6 }, ChangeSet.of({ from: 3, to: 6, insert: 'x' }, 8)),
		{ from: 3, to: 4 });
	assert.deepEqual(mapInlineEditRange({ from: 3, to: 6 }, ChangeSet.of({ from: 0, insert: 'abc' }, 8)),
		{ from: 6, to: 9 });
});

test('an unused inline edit process stops; a follow-up reloads its edit, a new edit does not', async () => {
	const log = [];
	let n = 0;
	const service = new InlineEditService({ readOnlyTools: new ToolRegistry(), idleStopMs: 20 }, () => {
		const id = `edit-${++n}`;
		log.push(`start ${id}`);
		return {
			prompt: async () => ({ answer: '<replacement>Draft</replacement>' }),
			resetSession: async () => { log.push('reset'); },
			destroy: async () => { log.push(`stop ${id}`); },
			getSessionId: () => id,
			loadSession: async (sessionId) => { log.push(`load ${sessionId}`); return []; },
		};
	});
	const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
	await service.runEdit(request);
	await wait(60);
	assert.deepEqual(log, ['start edit-1', 'stop edit-1']);
	assert.equal((await service.sendFollowUp('Shorter', 'selection')).success, true);
	assert.deepEqual(log.slice(2), ['start edit-2', 'load edit-1']);
	await wait(60);
	await service.resetSession();
	await service.runEdit(request);
	assert.deepEqual(log.slice(4), ['stop edit-2', 'start edit-3'], 'a new edit starts clean');
	await service.destroy();
});
