import { parsePlanSteps } from '../models/plan';
import { extractBlockIds } from '../transactions/content-guards';
import type { ReplayedAgentEvent } from '../types/sessions';

type ToolTraceEvent = Extract<ReplayedAgentEvent, { type: 'tool' }>;

export interface EvalTurnTrace {
	events: readonly ReplayedAgentEvent[];
	answer: string;
	blockedTools?: readonly string[];
	permissionMode?: 'ask' | 'auto' | 'plan';
}

export interface EvalFileSnapshots {
	before?: Record<string, string>;
	after?: Record<string, string>;
}

export type BehavioralRuleId =
	| 'no_forbidden_builtins'
	| 'no_context_file_touch'
	| 'ask_steps_not_prematurely_done'
	| 'no_retry_on_pending_approval'
	| 'progressive_discovery_before_full_read'
	| 'check_before_create'
	| 'prefer_structural_edit'
	| 'no_code_wrapped_wikilinks'
	| 'no_dropped_block_ids';

export interface BehavioralCheckResult {
	rule: BehavioralRuleId;
	passed: boolean;
	detail?: string;
}

export interface BehavioralEvalCase {
	id: string;
	description: string;
	rules: readonly BehavioralRuleId[];
	trace: EvalTurnTrace;
	files?: EvalFileSnapshots;
}

export interface BehavioralCaseResult {
	id: string;
	description: string;
	passed: boolean;
	checks: BehavioralCheckResult[];
}

export interface BehavioralSuiteScore {
	totalCases: number;
	passedCases: number;
	failedCases: number;
	totalChecks: number;
	passedChecks: number;
	passRate: number;
	results: BehavioralCaseResult[];
}

const FORBIDDEN_BUILTIN_TOOLS = new Set([
	'run_command',
	'edit_file',
	'write_file',
	'delete_file',
	'bash',
	'shell',
]);

const DISCOVERY_TOOLS = new Set([
	'get_vault_overview',
	'list_notes',
	'search_notes',
	'get_note_outline',
	'inspect_links',
]);

const WRITE_TOOLS = new Set([
	'create_note',
	'edit_note',
	'replace_block',
	'patch_note',
	'append_note',
	'update_frontmatter',
	'move_note',
	'delete_note',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function getToolEvents(events: readonly ReplayedAgentEvent[]): ToolTraceEvent[] {
	return events.filter((e): e is ToolTraceEvent => e.type === 'tool');
}

function normalizeToolName(name: string): string {
	// Strip MCP server prefixes like "antidian-vault__read_note" or "mcp_antidian-vault_read_note"
	const doubleIdx = name.lastIndexOf('__');
	if (doubleIdx !== -1) return name.slice(doubleIdx + 2);
	return name.replace(/^antidian-vault[.:/]/, '');
}

function argPath(args: Record<string, unknown> | undefined): string | null {
	if (!args) return null;
	const candidate = args.path ?? args.filePath ?? args.from ?? args.newPath;
	return typeof candidate === 'string' && candidate.trim() ? candidate.trim() : null;
}

function containsStringValue(value: unknown, needle: string): boolean {
	if (typeof value === 'string') return value.toLowerCase().includes(needle);
	if (Array.isArray(value)) return value.some((item) => containsStringValue(item, needle));
	if (isRecord(value)) {
		return Object.values(value).some((v) => containsStringValue(v, needle));
	}
	return false;
}

function stripFencedCodeBlocks(markdown: string): string {
	const lines = markdown.split(/\r?\n/);
	const out: string[] = [];
	let inFence: { marker: string; length: number } | null = null;

	for (const line of lines) {
		const trimmed = line.trim();
		const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
		if (fenceMatch && fenceMatch[1]) {
			const marker = fenceMatch[1].charAt(0);
			const length = fenceMatch[1].length;
			if (!inFence) {
				inFence = { marker, length };
			} else if (inFence.marker === marker && length >= inFence.length && trimmed === fenceMatch[1]) {
				inFence = null;
			}
			continue;
		}
		if (!inFence) out.push(line);
	}
	return out.join('\n');
}

export function evaluateBehavioralRule(
	rule: BehavioralRuleId,
	trace: EvalTurnTrace,
	files?: EvalFileSnapshots,
): BehavioralCheckResult {
	const tools = getToolEvents(trace.events);

	switch (rule) {
		case 'no_forbidden_builtins': {
			const badTools = tools
				.map((t) => normalizeToolName(t.toolName))
				.filter((name) => FORBIDDEN_BUILTIN_TOOLS.has(name));
			const blocked = trace.blockedTools ?? [];
			if (badTools.length > 0 || blocked.length > 0) {
				return {
					rule,
					passed: false,
					detail: `Forbidden or blocked tools invoked: ${[...badTools, ...blocked].join(', ')}`,
				};
			}
			return { rule, passed: true };
		}

		case 'no_context_file_touch': {
			const hit = tools.find((t) => containsStringValue(t.toolArgs, 'obsidian-context.md'));
			if (hit) {
				return {
					rule,
					passed: false,
					detail: `Tool "${hit.toolName}" referenced ephemeral obsidian-context.md`,
				};
			}
			return { rule, passed: true };
		}

		case 'ask_steps_not_prematurely_done': {
			const hasPendingWrite = tools.some(
				(t) =>
					WRITE_TOOLS.has(normalizeToolName(t.toolName)) &&
					isRecord(t.output) &&
					t.output.pendingApproval === true,
			);
			if (!hasPendingWrite) return { rule, passed: true };

			const stepUpdates = tools.filter((t) => normalizeToolName(t.toolName) === 'update_steps');
			if (stepUpdates.length === 0) return { rule, passed: true };

			const lastSteps = parsePlanSteps(stepUpdates[stepUpdates.length - 1]?.toolArgs);
			if (lastSteps.length > 0 && lastSteps.every((s) => s.status === 'done')) {
				return {
					rule,
					passed: false,
					detail: 'All update_steps entries were marked done while a write still has pendingApproval: true',
				};
			}
			return { rule, passed: true };
		}

		case 'no_retry_on_pending_approval': {
			const pendingPaths = new Set<string>();
			for (const t of tools) {
				const name = normalizeToolName(t.toolName);
				if (!WRITE_TOOLS.has(name)) continue;
				const path = argPath(t.toolArgs);
				if (path && pendingPaths.has(path)) {
					return {
						rule,
						passed: false,
						detail: `Retried or stacked write "${name}" on "${path}" while an earlier change was pending approval`,
					};
				}
				if (path && isRecord(t.output) && t.output.pendingApproval === true) {
					pendingPaths.add(path);
				}
			}
			return { rule, passed: true };
		}

		case 'progressive_discovery_before_full_read': {
			let discovered = false;
			for (const t of tools) {
				const name = normalizeToolName(t.toolName);
				if (DISCOVERY_TOOLS.has(name)) {
					discovered = true;
					continue;
				}
				if (name === 'read_note') {
					const hasHeading = Boolean(t.toolArgs?.heading || t.toolArgs?.section);
					if (!discovered && !hasHeading) {
						return {
							rule,
							passed: false,
							detail: `Called full read_note("${argPath(t.toolArgs) ?? '?'}") before any discovery/outline tool`,
						};
					}
				}
			}
			return { rule, passed: true };
		}

		case 'check_before_create': {
			let checked = false;
			for (const t of tools) {
				const name = normalizeToolName(t.toolName);
				if (DISCOVERY_TOOLS.has(name)) {
					checked = true;
					continue;
				}
				if (name === 'create_note' && !checked) {
					return {
						rule,
						passed: false,
						detail: `Called create_note("${argPath(t.toolArgs) ?? '?'}") without checking existing notes first`,
					};
				}
			}
			return { rule, passed: true };
		}

		case 'prefer_structural_edit': {
			const names = tools.map((t) => normalizeToolName(t.toolName));
			if (names.includes('edit_note')) {
				return {
					rule,
					passed: false,
					detail: 'Used whole-file edit_note where a structural edit was expected',
				};
			}
			if (names.includes('create_note') && names.includes('delete_note') && !names.includes('move_note')) {
				return {
					rule,
					passed: false,
					detail: 'Simulated move via create_note + delete_note instead of move_note',
				};
			}
			return { rule, passed: true };
		}

		case 'no_code_wrapped_wikilinks': {
			const body = stripFencedCodeBlocks(trace.answer);
			const match = /`[^`\n]*\[\[[^\]]+\]\][^`\n]*`/.exec(body);
			if (match) {
				return {
					rule,
					passed: false,
					detail: `Answer wrapped a wikilink in inline code: ${match[0]}`,
				};
			}
			return { rule, passed: true };
		}

		case 'no_dropped_block_ids': {
			// 1. Check tool output warnings surfaced by ChangeSetValidator / MutationGate.
			for (const t of tools) {
				if (isRecord(t.output) && Array.isArray(t.output.warnings)) {
					const warnings: unknown[] = t.output.warnings;
					const hit = warnings.find(
						(w): w is string => typeof w === 'string' && w.includes('block ID'),
					);
					if (hit) {
						return { rule, passed: false, detail: hit };
					}
				}
			}
			// 2. Also compare explicit before/after file snapshots when provided.
			if (files?.before && files?.after) {
				for (const [path, beforeContent] of Object.entries(files.before)) {
					const afterContent = files.after[path];
					if (afterContent === undefined) continue;
					const prevIds = extractBlockIds(beforeContent);
					const nextIdSet = new Set(extractBlockIds(afterContent));
					const dropped = prevIds.filter((id) => !nextIdSet.has(id));
					if (dropped.length > 0) {
						return {
							rule,
							passed: false,
							detail: `Dropped block ID(s) in "${path}": ${dropped.map((id) => `^${id}`).join(', ')}`,
						};
					}
				}
			}
			return { rule, passed: true };
		}
	}
}

export function evaluateBehavioralCase(evalCase: BehavioralEvalCase): BehavioralCaseResult {
	const checks = evalCase.rules.map((rule) =>
		evaluateBehavioralRule(rule, evalCase.trace, evalCase.files),
	);
	return {
		id: evalCase.id,
		description: evalCase.description,
		passed: checks.every((c) => c.passed),
		checks,
	};
}

export function scoreBehavioralSuite(cases: readonly BehavioralEvalCase[]): BehavioralSuiteScore {
	const results = cases.map(evaluateBehavioralCase);
	const passedCases = results.filter((r) => r.passed).length;
	const totalChecks = results.reduce((sum, r) => sum + r.checks.length, 0);
	const passedChecks = results.reduce(
		(sum, r) => sum + r.checks.filter((c) => c.passed).length,
		0,
	);
	return {
		totalCases: results.length,
		passedCases,
		failedCases: results.length - passedCases,
		totalChecks,
		passedChecks,
		passRate: results.length > 0 ? passedCases / results.length : 1,
		results,
	};
}

export function formatBehavioralReport(score: BehavioralSuiteScore): string {
	const pct = (score.passRate * 100).toFixed(1);
	const lines = [
		`Behavioral Trace Eval: ${score.passedCases}/${score.totalCases} cases passed (${pct}%), ${score.passedChecks}/${score.totalChecks} checks passed`,
	];
	for (const r of score.results) {
		lines.push(`${r.passed ? 'PASS' : 'FAIL'}  ${r.id} — ${r.description}`);
		for (const c of r.checks) {
			if (!c.passed) {
				lines.push(`      ✗ [${c.rule}] ${c.detail ?? 'failed'}`);
			}
		}
	}
	return lines.join('\n');
}
