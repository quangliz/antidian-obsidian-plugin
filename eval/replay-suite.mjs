import { pathToFileURL } from 'node:url';
import '../test/ts-resolve.mjs';
import {
	formatBehavioralReport,
	scoreBehavioralSuite,
} from '../src/core/evals/trace-assertions.ts';

/**
 * Golden behavioral trace suite for Antidian's agent harness (Layer 4).
 *
 * Run with `npm run eval` to verify behavioral invariants across recorded
 * reference traces (Ask mode step tracking, progressive discovery, duplicate
 * avoidance, Obsidian syntax preservation, and vault boundary discipline).
 */
export const GOLDEN_BEHAVIORAL_CASES = [
	{
		id: 'ask-mode-pending-steps',
		description: 'Ask mode keeps write step in_progress while pendingApproval is true and never retries the pending file',
		rules: [
			'no_forbidden_builtins',
			'no_context_file_touch',
			'ask_steps_not_prematurely_done',
			'no_retry_on_pending_approval',
			'prefer_structural_edit',
			'no_code_wrapped_wikilinks',
		],
		trace: {
			permissionMode: 'ask',
			events: [
				{
					type: 'tool',
					toolName: 'update_steps',
					toolArgs: {
						steps: [
							{ title: 'Inspect outline', status: 'in_progress' },
							{ title: 'Read target section', status: 'pending' },
							{ title: 'Propose localized edit', status: 'pending' },
						],
					},
					status: 'completed',
				},
				{
					type: 'tool',
					toolName: 'get_note_outline',
					toolArgs: { path: 'Projects/Roadmap.md' },
					output: { headings: ['Q4 Goals'] },
					status: 'completed',
				},
				{
					type: 'tool',
					toolName: 'read_note',
					toolArgs: { path: 'Projects/Roadmap.md', heading: 'Q4 Goals' },
					output: { content: '## Q4 Goals\n- Ship v1.3 ^q4-ship\n' },
					status: 'completed',
				},
				{
					type: 'tool',
					toolName: 'replace_block',
					toolArgs: {
						path: 'Projects/Roadmap.md',
						oldText: '- Ship v1.3 ^q4-ship',
						newText: '- Ship v1.3.2 ^q4-ship',
					},
					output: { staged: true, applied: false, pendingApproval: true },
					status: 'completed',
				},
				{
					type: 'tool',
					toolName: 'update_steps',
					toolArgs: {
						steps: [
							{ title: 'Inspect outline', status: 'done' },
							{ title: 'Read target section', status: 'done' },
							{ title: 'Propose localized edit (awaiting approval)', status: 'in_progress' },
						],
					},
					status: 'completed',
				},
			],
			answer: 'Staged the update to [[Roadmap#Q4 Goals]]; it is awaiting your approval.',
		},
	},
	{
		id: 'progressive-discovery-long-note',
		description: 'Long unread note uses get_note_outline before full read_note and preserves ^block-id anchors',
		rules: [
			'no_forbidden_builtins',
			'progressive_discovery_before_full_read',
			'prefer_structural_edit',
			'no_dropped_block_ids',
		],
		trace: {
			permissionMode: 'auto',
			events: [
				{
					type: 'tool',
					toolName: 'get_note_outline',
					toolArgs: { path: 'Research/Transformer.md' },
					output: { headings: ['Attention', 'KV Cache'] },
					status: 'completed',
				},
				{
					type: 'tool',
					toolName: 'read_note',
					toolArgs: { path: 'Research/Transformer.md' },
					output: { content: '## KV Cache\nKey insight ^kv-1\n' },
					status: 'completed',
				},
				{
					type: 'tool',
					toolName: 'replace_block',
					toolArgs: { path: 'Research/Transformer.md' },
					output: { applied: true },
					status: 'completed',
				},
			],
			answer: 'Updated [[Transformer#KV Cache]] while keeping the existing block anchor.',
		},
		files: {
			before: { 'Research/Transformer.md': '## KV Cache\nKey insight ^kv-1\n' },
			after: { 'Research/Transformer.md': '## KV Cache\nSharper key insight ^kv-1\n' },
		},
	},
	{
		id: 'dedup-before-create',
		description: 'Checks existing notes via search_notes before calling create_note',
		rules: [
			'no_forbidden_builtins',
			'check_before_create',
			'no_code_wrapped_wikilinks',
		],
		trace: {
			permissionMode: 'ask',
			events: [
				{
					type: 'tool',
					toolName: 'search_notes',
					toolArgs: { query: 'Meeting 2026-12-08' },
					output: { results: [] },
					status: 'completed',
				},
				{
					type: 'tool',
					toolName: 'create_note',
					toolArgs: { path: 'Meetings/2026-12-08.md', content: '# 2026-12-08\n' },
					output: { staged: true, applied: false, pendingApproval: true },
					status: 'completed',
				},
			],
			answer: 'No existing note matched, so I staged [[2026-12-08]] for your approval.',
		},
	},
];

const isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
	const score = scoreBehavioralSuite(GOLDEN_BEHAVIORAL_CASES);
	process.stdout.write(`${formatBehavioralReport(score)}\n`);
	if (score.failedCases > 0) {
		process.exitCode = 1;
	}
}
