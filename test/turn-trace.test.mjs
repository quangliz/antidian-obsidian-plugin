import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { TurnSentRecorder } from '../src/core/sessions/sent-to-model.ts';
import {
	buildTurnTrace,
	formatDuration,
	formatTick,
	niceTicks,
	thoughtLabel,
} from '../src/core/sessions/turn-trace.ts';

/** A recorder on a fake clock; `at(ms)` moves the clock. */
function recorder(options = {}) {
	let clock = 1_000_000;
	const rec = new TurnSentRecorder('Check links', [], { now: () => clock, ...options });
	return { rec, at: (ms) => (clock = 1_000_000 + ms) };
}

test('the recorder times tool calls and model text, and the trace fills model work in between', () => {
	const { rec, at } = recorder();
	at(100);
	rec.record({ type: 'thought_delta', text: '**Planning** the audit\nthen more' });
	at(2000);
	rec.record({ type: 'tool_start', toolName: 'inspect_links', toolArgs: { view: 'orphans' }, callId: 'mcp-1' });
	at(2500);
	rec.record({ type: 'tool_end', toolName: 'inspect_links', toolOutput: { orphans: [] }, callId: 'mcp-1' });
	rec.record({
		type: 'tool_result_sent',
		result: { callId: 'mcp-1', toolName: 'inspect_links', source: 'vault', args: { view: 'orphans' }, text: '{}', files: [] },
	});
	at(2600);
	rec.record({ type: 'tool_start', toolName: 'read_note', toolArgs: { path: 'A.md' }, callId: 'mcp-2' });
	at(3000);
	rec.record({ type: 'tool_end', toolName: 'read_note', toolOutput: { error: 'Not found' }, callId: 'mcp-2' });
	at(3100);
	rec.record({ type: 'answer_delta', text: 'Done.' });
	at(5000);
	rec.finish();
	at(9000);
	rec.finish(); // only the first one counts

	const trace = buildTurnTrace(rec.snapshot());
	assert.equal(trace.durationMs, 5000);
	assert.deepEqual(
		trace.spans.map((s) => [s.kind, s.label, s.start, s.end, s.failed ?? false]),
		[
			['model', 'Planning the audit', 0, 2000, false],
			['tool', 'inspect_links', 2000, 2500, false],
			// The 100 ms between the two calls is too short to show.
			['tool', 'read_note', 2600, 3000, true],
			['model', 'Writing the answer', 3000, 5000, false],
		],
	);
	assert.equal(trace.spans[1].target, 'orphans');
	assert.equal(trace.spans[1].sent.text, '{}');
	assert.equal(trace.spans[3].answer, 'Done.');
	assert.equal(trace.modelCalls, 2);
	assert.equal(trace.toolCalls, 2);
	assert.equal(trace.errors, 1);
	// Two steps tie at 2 s: the earlier one is marked slowest.
	assert.equal(trace.slowestId, trace.spans[0].id);
});

test('hidden wrapper calls, late Ask-mode tool_end, and unfinished calls', () => {
	const { rec, at } = recorder({
		hideTool: (name, args) => name === 'call_mcp_tool' && args.ServerName === 'antidian-vault',
	});
	rec.record({ type: 'tool_start', toolName: 'call_mcp_tool', toolArgs: { ServerName: 'antidian-vault' }, callId: 'acp-1' });
	rec.record({ type: 'tool_start', toolName: 'delete_note', toolArgs: { path: 'Old.md' }, callId: 'mcp-1' });
	at(300);
	rec.record({ type: 'tool_end', toolName: 'delete_note', toolOutput: { pendingApproval: true }, callId: 'mcp-1' });
	rec.record({ type: 'tool_end', toolName: 'call_mcp_tool', toolOutput: {}, callId: 'acp-1' });
	at(800);
	rec.record({ type: 'tool_start', toolName: 'search_web', toolArgs: { query: 'x' }, callId: 'acp-2' });
	at(900);
	rec.finish();
	at(60_000);
	// The user approves later: its second tool_end must not stretch the call.
	rec.record({ type: 'tool_end', toolName: 'delete_note', toolOutput: { applied: true }, callId: 'mcp-1' });

	const spans = buildTurnTrace(rec.snapshot()).spans;
	assert.deepEqual(
		spans.map((s) => [s.label, s.start, s.end, s.unfinished ?? false]),
		[
			['delete_note', 0, 300, false],
			['Model', 300, 800, false],
			['search_web', 800, 900, true],
		],
	);
});

test('a permission wait and ask_question count as waiting', () => {
	const { rec, at } = recorder();
	rec.record({ type: 'tool_start', toolName: 'ask_question', toolArgs: {}, callId: 'acp-1' });
	at(4000);
	rec.record({ type: 'tool_end', toolName: 'ask_question', toolOutput: {}, callId: 'acp-1' });
	rec.addWaiting('Permission: read_file', 1_004_000, 1_006_000);
	at(6000);
	rec.finish();
	const trace = buildTurnTrace(rec.snapshot());
	assert.deepEqual(
		trace.spans.map((s) => [s.kind, s.label]),
		[
			['waiting', 'ask_question'],
			['waiting', 'Permission: read_file'],
		],
	);
	assert.equal(trace.toolCalls, 1);
	assert.equal(trace.modelCalls, 0);
});

test('a turn with no steps is one model stretch', () => {
	const { rec, at } = recorder();
	at(1200);
	rec.finish();
	const trace = buildTurnTrace(rec.snapshot());
	assert.deepEqual(trace.spans.map((s) => [s.kind, s.start, s.end]), [['model', 0, 1200]]);
	assert.equal(trace.slowestId, undefined);
});

test('niceTicks, formatDuration, formatTick, thoughtLabel', () => {
	assert.deepEqual(niceTicks(129_000), [0, 60_000, 120_000]);
	assert.deepEqual(niceTicks(5_000), [0, 2_000, 4_000]);
	assert.deepEqual(niceTicks(350), [0, 100, 200, 300]);
	assert.deepEqual(niceTicks(0), [0]);
	assert.equal(formatDuration(400), '400ms');
	assert.equal(formatDuration(3.4), '3ms');
	assert.equal(formatDuration(6_140), '6.1s');
	assert.equal(formatDuration(46_000), '46s');
	assert.equal(formatDuration(129_000), '2m 9s');
	assert.equal(formatDuration(120_000), '2m');
	assert.equal(formatTick(0), '0s');
	assert.equal(formatTick(500), '500ms');
	assert.equal(formatTick(15_000), '15s');
	assert.equal(formatTick(90_000), '1m 30s');
	assert.equal(thoughtLabel('\n\n## **Reading** the note\nmore'), 'Reading the note');
	assert.equal(thoughtLabel('   '), undefined);
	assert.equal(thoughtLabel('x'.repeat(100), 10), `${'x'.repeat(9)}…`);
});
