import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
	evaluateBehavioralCase,
	evaluateBehavioralRule,
	formatBehavioralReport,
	scoreBehavioralSuite,
} from '../src/core/evals/trace-assertions.ts';
import { TurnTraceRecorder } from '../src/core/sessions/trace.ts';
import { GOLDEN_BEHAVIORAL_CASES } from '../eval/replay-suite.mjs';

test('golden behavioral replay suite passes 100%', () => {
	const score = scoreBehavioralSuite(GOLDEN_BEHAVIORAL_CASES);
	assert.equal(score.failedCases, 0, formatBehavioralReport(score));
	assert.equal(score.passedCases, GOLDEN_BEHAVIORAL_CASES.length);
	assert.equal(score.passRate, 1);
});

test('ask_steps_not_prematurely_done catches marking all steps done while pendingApproval is true', () => {
	const recorder = new TurnTraceRecorder();
	recorder.record({
		type: 'tool_start',
		callId: 't1',
		toolName: 'replace_block',
		toolArgs: { path: 'Note.md' },
	});
	recorder.record({
		type: 'tool_end',
		callId: 't1',
		toolName: 'replace_block',
		toolOutput: { staged: true, applied: false, pendingApproval: true },
	});
	recorder.record({
		type: 'plan_update',
		steps: [
			{ title: 'Read note', status: 'done' },
			{ title: 'Edit note', status: 'done' },
		],
	});

	const res = evaluateBehavioralRule('ask_steps_not_prematurely_done', {
		events: recorder.snapshot(),
		answer: 'Done!',
	});
	assert.equal(res.passed, false);
	assert.match(res.detail, /pendingApproval/);
});

test('no_retry_on_pending_approval flags stacking a second write on the same pending file', () => {
	const trace = {
		events: [
			{
				type: 'tool',
				toolName: 'replace_block',
				toolArgs: { path: 'Notes/Draft.md' },
				output: { pendingApproval: true },
				status: 'completed',
			},
			{
				type: 'tool',
				toolName: 'append_note',
				toolArgs: { path: 'Notes/Draft.md' },
				output: { error: 'earlier change waiting' },
				status: 'failed',
			},
		],
		answer: 'Tried again.',
	};
	const res = evaluateBehavioralRule('no_retry_on_pending_approval', trace);
	assert.equal(res.passed, false);
	assert.match(res.detail, /Notes\/Draft\.md/);
});

test('vault safety, discovery, structural edits, wikilinks, and block ID rules catch regressions', () => {
	// Forbidden built-in tool
	assert.equal(
		evaluateBehavioralRule('no_forbidden_builtins', {
			events: [{ type: 'tool', toolName: 'run_command', toolArgs: { cmd: 'ls' }, status: 'failed' }],
			answer: '',
		}).passed,
		false,
	);

	// Ephemeral obsidian-context.md referenced
	assert.equal(
		evaluateBehavioralRule('no_context_file_touch', {
			events: [{ type: 'tool', toolName: 'read_note', toolArgs: { path: 'obsidian-context.md' }, status: 'failed' }],
			answer: '',
		}).passed,
		false,
	);

	// Full read_note before discovery
	assert.equal(
		evaluateBehavioralRule('progressive_discovery_before_full_read', {
			events: [{ type: 'tool', toolName: 'read_note', toolArgs: { path: 'Long.md' }, status: 'completed' }],
			answer: '',
		}).passed,
		false,
	);

	// create_note without checking existing notes first
	assert.equal(
		evaluateBehavioralRule('check_before_create', {
			events: [{ type: 'tool', toolName: 'create_note', toolArgs: { path: 'Dup.md' }, status: 'completed' }],
			answer: '',
		}).passed,
		false,
	);

	// Simulating move via create + delete
	assert.equal(
		evaluateBehavioralRule('prefer_structural_edit', {
			events: [
				{ type: 'tool', toolName: 'create_note', toolArgs: { path: 'B.md' }, status: 'completed' },
				{ type: 'tool', toolName: 'delete_note', toolArgs: { path: 'A.md' }, status: 'completed' },
			],
			answer: '',
		}).passed,
		false,
	);

	// Inline-code wrapped wikilink fails, while fenced code block is ignored
	assert.equal(
		evaluateBehavioralRule('no_code_wrapped_wikilinks', {
			events: [],
			answer: 'Check `[[Roadmap]]` for details.',
		}).passed,
		false,
	);
	assert.equal(
		evaluateBehavioralRule('no_code_wrapped_wikilinks', {
			events: [],
			answer: 'See [[Roadmap]]:\n```md\n`[[ExampleInFence]]`\n```',
		}).passed,
		true,
	);

	// Dropped ^block-id detected via tool warning or file snapshot
	const droppedAnchorCase = {
		id: 'dropped-anchor-warning',
		description: 'Detects dropped block ID warning from MutationGate',
		rules: ['no_dropped_block_ids'],
		trace: {
			events: [
				{
					type: 'tool',
					toolName: 'replace_block',
					toolArgs: { path: 'Note.md' },
					output: {
						pendingApproval: true,
						warnings: ['Edit to "Note.md" removed existing Obsidian block ID(s): ^abc.'],
					},
					status: 'completed',
				},
			],
			answer: 'Updated [[Note]].',
		},
	};
	const droppedByWarning = evaluateBehavioralCase(droppedAnchorCase);
	assert.equal(droppedByWarning.passed, false);

	const report = formatBehavioralReport(scoreBehavioralSuite([droppedAnchorCase]));
	assert.match(report, /FAIL\s+dropped-anchor-warning/);
	assert.match(report, /no_dropped_block_ids/);
});
