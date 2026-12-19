import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { extractTranscriptContextText, parseAgyTranscriptJsonl } from '../src/core/sessions/transcript.ts';
import { TurnSentRecorder } from '../src/core/sessions/sent-to-model.ts';
import {
	appendTiming,
	MAX_SAVED_TIMINGS,
	buildTurnTrace,
	findTiming,
	findTranscriptTurn,
	parseTurnTimings,
	recordFromTimeline,
	timingFromRecord,
} from '../src/core/sessions/turn-trace.ts';

const T = (sec) => `2026-12-19T18:28:${String(sec).padStart(2, '0')}Z`;
const ms = (sec) => Date.parse(T(sec));
const local = (sec) => `2026-12-20T01:28:${String(sec).padStart(2, '0')}+07:00`;

const userContent = [
	'<USER_REQUEST>',
	'@[/antidian/obsidian-context.md]@[/antidian/obsidian-context.md (editor contents)]Check the links',
	'</USER_REQUEST>',
	'<ADDITIONAL_METADATA>',
	'The current local time is: 2026-12-20T01:28:00+07:00.',
	'',
	'@[/antidian/obsidian-context.md] is a [File]:',
	'/antidian/obsidian-context.md',
	'@[/antidian/obsidian-context.md (editor contents)] is a [Text Block]:',
	'[Current Active Note: [[A]] (path: A.md)]',
	'</ADDITIONAL_METADATA>',
].join('\n');

const jsonl = [
	{ step_index: 0, type: 'USER_INPUT', created_at: T(0), content: userContent },
	{
		step_index: 1,
		type: 'PLANNER_RESPONSE',
		created_at: T(0),
		model: 'gemini-x',
		input_tokens: 1000,
		cache_read_tokens: 200,
		output_tokens: 50,
		thinking: 'Look at the links first',
		tool_calls: [
			{ name: 'call_mcp_tool', args: { ServerName: 'antidian-vault', ToolName: 'inspect_links', Arguments: { path: 'A.md' } } },
			{ name: 'call_mcp_tool', args: { ServerName: 'excalidraw', ToolName: 'get_scene', Arguments: {} } },
		],
	},
	{ step_index: 2, type: 'GENERIC', created_at: T(2), content: `Created At: ${local(2)}\nCompleted At: ${local(3)}\n{"outgoing":[]}` },
	{ step_index: 3, type: 'GENERIC', created_at: T(3), status: 'ERROR', content: `Created At: ${local(3)}\nCompleted At: ${local(3)}\n{"error":"no scene"}` },
	{ step_index: 4, type: 'PLANNER_RESPONSE', created_at: T(4), model: 'gemini-x', input_tokens: 300, cache_read_tokens: 1200, output_tokens: 80, content: 'No links.' },
]
	.map((l) => JSON.stringify(l))
	.join('\n');

test('extractTranscriptContextText reads the Obsidian context agy logged', () => {
	assert.equal(extractTranscriptContextText(userContent), '[Current Active Note: [[A]] (path: A.md)]');
	assert.equal(extractTranscriptContextText('<USER_REQUEST>hi</USER_REQUEST>'), undefined);
});

test('the transcript parser keeps each model call and its tool calls with their times', () => {
	const [turn] = parseAgyTranscriptJsonl(jsonl);
	const { timeline } = turn;
	assert.equal(timeline.startedAt, ms(0));
	assert.equal(timeline.contextText, '[Current Active Note: [[A]] (path: A.md)]');
	assert.equal(timeline.calls.length, 2);
	const [first, second] = timeline.calls;
	assert.deepEqual(first.usage, { input: 1000, cacheRead: 200, output: 50, thought: 0 });
	assert.equal(first.thought, 'Look at the links first');
	assert.deepEqual(first.tools[0], {
		toolName: 'inspect_links',
		args: { path: 'A.md' },
		start: ms(2),
		end: ms(3),
		output: '{"outgoing":[]}',
	});
	assert.equal(first.tools[1].server, 'excalidraw');
	assert.equal(first.tools[1].failed, true);
	assert.equal(second.answer, 'No links.');
	assert.deepEqual(second.tools, []);
});

test('from the transcript alone: second-precision times, and the last call has no end', () => {
	const [turn] = parseAgyTranscriptJsonl(jsonl);
	const record = recordFromTimeline({ userText: turn.userText }, turn.timeline);
	assert.equal(record.timesFrom, 'transcript');
	assert.equal(record.contextText, '[Current Active Note: [[A]] (path: A.md)]');
	assert.deepEqual(record.tools.map((t) => [t.toolName, t.source, t.text]), [
		['inspect_links', 'vault', '{"outgoing":[]}'],
		['call_mcp_tool', 'builtin', '{"error":"no scene"}'],
	]);
	const trace = buildTurnTrace(record);
	assert.equal(trace.estimated, false);
	assert.equal(trace.modelCalls, 2);
	assert.deepEqual(trace.tokens, { input: 2700, cacheRead: 1400, output: 130 });
	assert.deepEqual(
		trace.spans.map((s) => [s.kind, s.label, s.start, s.end, s.noEnd ?? false, s.failed ?? false]),
		[
			['model', 'Look at the links first', 0, 2000, false, false],
			['tool', 'inspect_links', 2000, 3000, false, false],
			['tool', 'get_scene', 3000, 3000, false, true],
			['model', 'Writing the answer', 4000, 4000, true, false],
		],
	);
	assert.equal(trace.spans[2].target, 'excalidraw/get_scene');
});

test('with saved timing: millisecond times, waits, and the end of the last call', () => {
	const [turn] = parseAgyTranscriptJsonl(jsonl);
	const t0 = ms(0) - 400;
	const timing = {
		startedAt: t0,
		endedAt: t0 + 5_800,
		tools: [
			{ toolName: 'inspect_links', start: t0 + 2_100, end: t0 + 2_103 },
			{ toolName: 'get_scene', start: t0 + 2_200, end: t0 + 2_250, failed: true },
		],
		waits: [{ label: 'Permission: get_scene', start: t0 + 2_104, end: t0 + 2_199 }],
	};
	assert.equal(findTiming([timing], turn.timeline.startedAt), timing);
	const record = recordFromTimeline({ userText: turn.userText }, turn.timeline, { timing });
	assert.equal(record.timesFrom, 'saved');
	const spans = buildTurnTrace(record).spans;
	assert.deepEqual(
		spans.map((s) => [s.kind, s.start, s.end]),
		[
			['model', 0, 2_100],
			['tool', 2_100, 2_103],
			['waiting', 2_104, 2_199],
			['tool', 2_200, 2_250],
			// The second call starts when the tools it waited on are done, and ends with the turn.
			['model', 2_250, 5_800],
		],
	);
	assert.equal(spans.some((s) => s.noEnd), false);
});

test('a live turn keeps its own steps and gets the real model calls from the transcript', () => {
	let clock = ms(0) - 300;
	const rec = new TurnSentRecorder('Check the links', [], { now: () => clock });
	clock += 2_000;
	rec.record({ type: 'tool_start', toolName: 'inspect_links', toolArgs: { path: 'A.md' }, callId: 'mcp-1' });
	clock += 5;
	rec.record({ type: 'tool_end', toolName: 'inspect_links', toolOutput: {}, callId: 'mcp-1' });
	rec.record({
		type: 'tool_result_sent',
		result: { callId: 'mcp-1', toolName: 'inspect_links', source: 'vault', args: { path: 'A.md' }, text: 'exact text', files: [] },
	});
	clock += 3_000;
	rec.finish();
	const live = rec.snapshot();

	const turns = parseAgyTranscriptJsonl(jsonl);
	const turn = findTranscriptTurn(turns, live.startedAt, 'Check the links');
	assert.ok(turn);
	assert.equal(findTranscriptTurn(turns, live.startedAt + 60_000, 'Check the links'), undefined);

	const record = recordFromTimeline({ userText: live.userText }, turn.timeline, { live });
	assert.equal(record.timesFrom, 'live');
	const trace = buildTurnTrace(record);
	assert.equal(trace.estimated, false);
	const tool = trace.spans.find((s) => s.toolName === 'inspect_links');
	assert.equal(tool.sent.text, 'exact text');
	assert.deepEqual(
		trace.spans.filter((s) => s.kind === 'model').map((s) => [s.start, s.end, s.model]),
		[
			[0, 2_000, 'gemini-x'],
			[2_005, 5_005, 'gemini-x'],
		],
	);
});

test('timingFromRecord keeps times only, and parseTurnTimings drops malformed entries', () => {
	let clock = 1_000;
	const rec = new TurnSentRecorder('secret note text', [], { now: () => clock });
	rec.record({ type: 'tool_start', toolName: 'read_note', toolArgs: { path: 'Private.md' }, callId: 'mcp-1' });
	clock = 1_050;
	rec.record({ type: 'tool_end', toolName: 'read_note', toolOutput: { content: 'secret' }, callId: 'mcp-1' });
	rec.addWaiting('Permission: read_file', 1_060, 1_090);
	clock = 2_000;
	rec.finish();
	const timing = timingFromRecord(rec.snapshot());
	assert.deepEqual(timing, {
		startedAt: 1_000,
		endedAt: 2_000,
		tools: [{ toolName: 'read_note', start: 1_000, end: 1_050 }],
		waits: [{ label: 'Permission: read_file', start: 1_060, end: 1_090 }],
	});
	assert.doesNotMatch(JSON.stringify(timing), /secret|Private/);
	assert.equal(timingFromRecord(new TurnSentRecorder('x').snapshot()), undefined, 'unfinished turns are not saved');

	assert.deepEqual(
		parseTurnTimings({
			turns: [timing, { startedAt: 'x' }, null, { startedAt: 1, endedAt: 2, tools: [{ toolName: 3 }], waits: 'no' }],
		}),
		[timing, { startedAt: 1, endedAt: 2, tools: [], waits: [] }],
	);
	assert.deepEqual(parseTurnTimings('garbage'), []);
});

test('appendTiming keeps the latest turns only', () => {
	let list = [];
	for (let i = 0; i < MAX_SAVED_TIMINGS + 5; i++) {
		list = appendTiming(list, { startedAt: i, endedAt: i + 1, tools: [], waits: [] });
	}
	assert.equal(list.length, MAX_SAVED_TIMINGS);
	assert.equal(list[0].startedAt, 5);
	assert.equal(list.at(-1).startedAt, MAX_SAVED_TIMINGS + 4);
});
