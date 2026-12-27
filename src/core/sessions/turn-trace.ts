import {
	describeToolTarget,
	type RecordedStep,
	type SentFile,
	type SentToolResult,
	type TurnSentRecord,
} from './sent-to-model';
import type { ModelCallUsage, TranscriptTimeline, SavedTurn } from '../types/sessions';
import type { BlockedToolReason } from '../types/permissions';

const BLOCKED_REASONS = new Set<string>(['vault', 'write', 'shell', 'address', 'user', 'unanswered'] satisfies BlockedToolReason[]);

/**
 * A turn's timeline for the trace view. Tool calls and waits are drawn as
 * recorded. Model calls come from agy's transcript when it is available; for a
 * turn without one (a live turn before agy wrote it), model work is estimated as
 * the gaps between tool calls. Pure.
 */

/** Gaps shorter than this between tool calls are not shown as model work. */
export const MIN_MODEL_GAP_MS = 150;

export type TraceSpanKind = 'model' | 'tool' | 'waiting';

export interface TraceSpan {
	id: string;
	kind: TraceSpanKind;
	label: string;
	/** What a tool call was about: a path, a query… */
	target?: string;
	/** Milliseconds from the start of the turn. */
	start: number;
	end: number;
	failed?: boolean;
	/** The tool had not answered when the turn ended. */
	unfinished?: boolean;
	/** A model call whose end agy did not log (drawn up to the end of the turn as known). */
	noEnd?: boolean;
	toolName?: string;
	args?: Record<string, unknown>;
	/** What the model received from this tool call. */
	sent?: SentToolResult;
	/** Model work: the reasoning streamed in this stretch. */
	thought?: string;
	/** Model work: the reply streamed in this stretch. */
	answer?: string;
	/** A real model call: which model, and its tokens. */
	model?: string;
	usage?: ModelCallUsage;
}

export interface TurnTrace {
	durationMs: number;
	spans: TraceSpan[];
	modelCalls: number;
	/** True when model calls are estimated from gaps (no transcript yet). */
	estimated: boolean;
	toolCalls: number;
	errors: number;
	/** Tokens over the turn's model calls, when agy logged them. */
	tokens?: { input: number; cacheRead: number; output: number };
	/** The longest step, when there are at least two. */
	slowestId?: string;
}

type TextStep = Extract<RecordedStep, { type: 'text' }>;
type ToolStep = Extract<RecordedStep, { type: 'tool' }>;
type ModelStep = Extract<RecordedStep, { type: 'model' }>;

/** A short label from streamed reasoning: its first line, without Markdown marks. */
export function thoughtLabel(text: string, max = 80): string | undefined {
	const line = text
		.split('\n')
		.map((l) => l.replace(/[*_`#>]+/g, '').trim())
		.find((l) => l.length > 0);
	if (!line) return undefined;
	return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

function mergeIntervals(intervals: Array<[number, number]>): Array<[number, number]> {
	const sorted = [...intervals].sort((a, b) => a[0] - b[0]);
	const merged: Array<[number, number]> = [];
	for (const [start, end] of sorted) {
		const last = merged[merged.length - 1];
		if (last && start <= last[1]) last[1] = Math.max(last[1], end);
		else merged.push([start, end]);
	}
	return merged;
}

function modelLabel(step: { thought?: string; answer?: string; toolNames?: string[] }): string {
	const fromThought = step.thought ? thoughtLabel(step.thought) : undefined;
	if (fromThought) return fromThought;
	if (step.toolNames && step.toolNames.length > 0) {
		const names = [...new Set(step.toolNames)];
		return `Calls ${names.slice(0, 3).join(', ')}${names.length > 3 ? '…' : ''}`;
	}
	return step.answer?.trim() ? 'Writing the answer' : 'Model';
}

function stepTime(s: RecordedStep): number {
	if (s.type === 'text') return s.at;
	if (s.type === 'tool') return s.end ?? s.start;
	if (s.type === 'model') return s.end ?? s.start;
	return s.end;
}

export function buildTurnTrace(record: TurnSentRecord): TurnTrace {
	const steps = record.steps ?? [];
	const t0 = record.startedAt ?? Math.min(...steps.map((s) => (s.type === 'text' ? s.at : s.start)), Infinity);
	const start0 = Number.isFinite(t0) ? t0 : 0;
	const lastSeen = Math.max(start0, ...steps.map(stepTime));
	const tEnd = Math.max(record.endedAt ?? lastSeen, lastSeen);
	const durationMs = tEnd - start0;
	const rel = (t: number) => Math.min(durationMs, Math.max(0, t - start0));

	const spans: TraceSpan[] = [];
	let n = 0;
	for (const step of steps) {
		if (step.type === 'tool') {
			const tool: ToolStep = step;
			const sent = tool.callId ? record.tools.find((t) => t.callId === tool.callId) : undefined;
			spans.push({
				id: `s${n++}`,
				kind: tool.toolName === 'ask_question' ? 'waiting' : 'tool',
				label: tool.toolName,
				target: describeToolTarget(sent?.args ?? tool.args),
				start: rel(tool.start),
				end: rel(tool.end ?? tEnd),
				...(tool.failed ? { failed: true } : {}),
				...(tool.end === undefined ? { unfinished: true } : {}),
				toolName: tool.toolName,
				args: tool.args,
				...(sent ? { sent } : {}),
			});
		} else if (step.type === 'waiting') {
			spans.push({ id: `s${n++}`, kind: 'waiting', label: step.label, start: rel(step.start), end: rel(step.end) });
		}
	}

	const modelSteps = steps.filter((s): s is ModelStep => s.type === 'model');
	const estimated = modelSteps.length === 0;
	if (!estimated) {
		for (const m of modelSteps) {
			spans.push({
				id: `s${n++}`,
				kind: 'model',
				label: modelLabel(m),
				start: rel(m.start),
				end: rel(m.end ?? tEnd),
				...(m.end === undefined ? { noEnd: true } : {}),
				...(m.thought ? { thought: m.thought } : {}),
				...(m.answer ? { answer: m.answer } : {}),
				...(m.model ? { model: m.model } : {}),
				...(m.usage ? { usage: m.usage } : {}),
			});
		}
	} else {
		// Model work fills the time no tool call or wait covers.
		const busy = mergeIntervals(spans.map((s) => [s.start, s.end]));
		const gaps: Array<[number, number]> = [];
		let cursor = 0;
		for (const [start, end] of busy) {
			if (start > cursor) gaps.push([cursor, start]);
			cursor = Math.max(cursor, end);
		}
		if (durationMs > cursor) gaps.push([cursor, durationMs]);

		const texts = steps.filter((s): s is TextStep => s.type === 'text');
		for (const [start, end] of gaps) {
			const inGap = (k: TextStep['kind']) =>
				texts
					.filter((t) => t.kind === k && rel(t.at) >= start && rel(t.at) <= end)
					.map((t) => t.text)
					.join('');
			const thought = inGap('thought');
			const answer = inGap('answer');
			if (end - start < MIN_MODEL_GAP_MS && !thought && !answer) continue;
			spans.push({
				id: `s${n++}`,
				kind: 'model',
				label: modelLabel({ thought, answer }),
				start,
				end,
				...(thought ? { thought } : {}),
				...(answer ? { answer } : {}),
			});
		}
	}

	spans.sort((a, b) => a.start - b.start || a.end - b.end);
	let slowestId: string | undefined;
	if (spans.length >= 2) {
		let longest = -1;
		for (const s of spans) {
			if (s.noEnd) continue;
			if (s.end - s.start > longest) {
				longest = s.end - s.start;
				slowestId = s.id;
			}
		}
	}
	const usages = modelSteps.map((m) => m.usage).filter((u): u is ModelCallUsage => !!u);
	return {
		durationMs,
		spans,
		modelCalls: spans.filter((s) => s.kind === 'model').length,
		estimated,
		toolCalls: spans.filter((s) => s.toolName !== undefined).length,
		errors: spans.filter((s) => s.failed).length,
		...(usages.length > 0
			? {
					tokens: {
						input: usages.reduce((a, u) => a + u.input + u.cacheRead, 0),
						cacheRead: usages.reduce((a, u) => a + u.cacheRead, 0),
						output: usages.reduce((a, u) => a + u.output, 0),
					},
				}
			: {}),
		...(slowestId ? { slowestId } : {}),
	};
}

/** A tool call's own name; for agy's `call_mcp_tool`, the MCP tool it called. */
function innerToolName(step: ToolStep): string {
	const inner = step.args?.ToolName ?? step.args?.toolName;
	return step.toolName === 'call_mcp_tool' && typeof inner === 'string' && inner.trim() ? inner.trim() : step.toolName;
}

/** The timing of a finished live turn, to save: times only, no text. */
export function savedTurnFromRecord(
	record: TurnSentRecord,
	extra: Pick<SavedTurn, 'mode' | 'stopped' | 'blocked'> = {},
): SavedTurn | undefined {
	if (record.startedAt === undefined || record.endedAt === undefined) return undefined;
	const steps = record.steps ?? [];
	return {
		...(extra.mode ? { mode: extra.mode } : {}),
		...(extra.stopped ? { stopped: true } : {}),
		...(extra.blocked && extra.blocked.length > 0
			? { blocked: extra.blocked.slice(0, MAX_TIMED_STEPS).map(({ name, reason }) => ({ name, reason })) }
			: {}),
		startedAt: record.startedAt,
		endedAt: record.endedAt,
		tools: steps
			.filter((s): s is ToolStep => s.type === 'tool')
			.map((t) => ({
				toolName: innerToolName(t),
				start: t.start,
				...(t.end !== undefined ? { end: t.end } : {}),
				...(t.failed ? { failed: true } : {}),
			})),
		waits: steps
			.filter((s): s is Extract<RecordedStep, { type: 'waiting' }> => s.type === 'waiting')
			.map(({ label, start, end }) => ({ label, start, end })),
	};
}

const isRecordObj = (v: unknown): v is Record<string, unknown> =>
	typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Turns kept per conversation: older timings are dropped (their traces fall back to agy's seconds). */
export const MAX_SAVED_TURNS = 200;
/** Tool calls and waits kept per turn. */
const MAX_TIMED_STEPS = 500;

/** The saved list with `timing` added, capped. */
export function appendSavedTurn(list: SavedTurn[], timing: SavedTurn): SavedTurn[] {
	const capped: SavedTurn = {
		...timing,
		tools: timing.tools.slice(0, MAX_TIMED_STEPS),
		waits: timing.waits.slice(0, MAX_TIMED_STEPS),
	};
	return [...list, capped].slice(-MAX_SAVED_TURNS);
}

/** Validates saved timings read back from disk (untrusted). */
export function parseSavedTurns(raw: unknown): SavedTurn[] {
	const list = isRecordObj(raw) && Array.isArray(raw.turns) ? raw.turns : [];
	const out: SavedTurn[] = [];
	for (const item of list) {
		if (!isRecordObj(item) || !isNum(item.startedAt) || !isNum(item.endedAt)) continue;
		const tools = Array.isArray(item.tools) ? item.tools : [];
		const waits = Array.isArray(item.waits) ? item.waits : [];
		out.push({
			startedAt: item.startedAt,
			endedAt: item.endedAt,
			tools: tools
				.filter((t): t is Record<string, unknown> => isRecordObj(t) && typeof t.toolName === 'string' && isNum(t.start))
				.map((t) => ({
					toolName: t.toolName as string,
					start: t.start as number,
					...(isNum(t.end) ? { end: t.end } : {}),
					...(t.failed === true ? { failed: true } : {}),
				})),
			waits: waits
				.filter(
					(w): w is Record<string, unknown> =>
						isRecordObj(w) && typeof w.label === 'string' && isNum(w.start) && isNum(w.end),
				)
				.map((w) => ({ label: w.label as string, start: w.start as number, end: w.end as number })),
			...(item.mode === 'ask' || item.mode === 'plan' || item.mode === 'auto' ? { mode: item.mode } : {}),
			...(item.stopped === true ? { stopped: true } : {}),
			...(() => {
				const blocked = (Array.isArray(item.blocked) ? item.blocked : [])
					.filter(
						(b): b is { name: string; reason: BlockedToolReason } =>
							isRecordObj(b) &&
							typeof b.name === 'string' &&
							typeof b.reason === 'string' &&
							BLOCKED_REASONS.has(b.reason),
					)
					.map(({ name, reason }) => ({ name, reason }));
				return blocked.length > 0 ? { blocked } : {};
			})(),
		});
	}
	return out;
}

/**
 * The saved timing of the turn agy logged at `loggedAt` (to the second): the
 * one that started closest before it. Antidian starts its clock a moment
 * before agy logs the message, or longer when the user has to answer something
 * first, but the message is always logged before the turn ends.
 */
export function findSavedTurn(timings: SavedTurn[], loggedAt: number | undefined): SavedTurn | undefined {
	if (loggedAt === undefined) return undefined;
	let best: SavedTurn | undefined;
	for (const t of timings) {
		const lead = loggedAt - t.startedAt;
		if (lead < -1_500 || (lead > 15_000 && loggedAt > t.endedAt)) continue;
		if (!best || Math.abs(lead) < Math.abs(loggedAt - best.startedAt)) best = t;
	}
	return best;
}

/**
 * The transcript turn for a live turn: the one logged within a few seconds of
 * its start, preferring the same message text.
 */
export function findTranscriptTurn<T extends { userText: string; timeline?: TranscriptTimeline }>(
	turns: T[],
	startedAt: number | undefined,
	userText: string,
): T | undefined {
	if (startedAt === undefined) return undefined;
	const near = turns.filter((t) => {
		const at = t.timeline?.startedAt;
		return at !== undefined && at - startedAt >= -1_500 && at - startedAt <= 15_000;
	});
	return near.find((t) => t.userText.trim() === userText.trim()) ?? near[0];
}

/**
 * The trace record of a turn from agy's transcript, with millisecond times
 * from Antidian's saved timing (or this run's record) where they match.
 *
 * - `live`: this run's record. Its tool calls, waits, and what was sent stay;
 *   only the model calls come from the transcript.
 * - `timing`: saved timing, for a turn reopened later.
 * - neither: the transcript's own times, to the second.
 */
export function recordFromTimeline(
	base: { userText: string; media?: SentFile[] },
	timeline: TranscriptTimeline,
	options: { timing?: SavedTurn; live?: TurnSentRecord } = {},
): TurnSentRecord {
	const { live } = options;
	const timing = options.timing ?? (live ? savedTurnFromRecord(live) : undefined);
	const flat = timeline.calls.flatMap((call, c) => call.tools.map((tool) => ({ call: c, tool })));

	// Pair each transcript tool call with a timed one of the same name, in order.
	const pool = (timing?.tools ?? []).map((t) => ({ ...t, used: false }));
	const times = flat.map(({ tool }) => {
		const match = pool.find((p) => !p.used && p.toolName === tool.toolName);
		if (match) {
			match.used = true;
			return { start: match.start, end: match.end, failed: match.failed, matched: true };
		}
		return { start: tool.start, end: tool.end, failed: undefined, matched: false };
	});

	const startedAt = timing?.startedAt ?? timeline.startedAt ?? timeline.calls[0]?.start;
	const endedAt = timing?.endedAt;
	const toolTimesOf = (c: number) => flat.map((f, i) => ({ ...f, t: times[i]! })).filter((f) => f.call === c);

	const starts: Array<number | undefined> = timeline.calls.map((call, c) => {
		if (c === 0 && timing) return timing.startedAt;
		if (c > 0 && timing) {
			// Only millisecond times: a second-rounded one would misplace the call.
			const prevEnds = toolTimesOf(c - 1)
				.filter((f) => f.t.matched)
				.map((f) => f.t.end ?? f.t.start)
				.filter(isNum);
			if (prevEnds.length > 0) return Math.max(...prevEnds);
		}
		return call.start ?? (c === 0 ? startedAt : undefined);
	});
	const modelSteps: RecordedStep[] = [];
	timeline.calls.forEach((call, c) => {
		const start = starts[c];
		if (start === undefined) return;
		const ownStarts = toolTimesOf(c)
			.filter((f) => f.t.matched || !timing)
			.map((f) => f.t.start)
			.filter(isNum);
		let end: number | undefined =
			ownStarts.length > 0
				? Math.min(...ownStarts)
				: c < timeline.calls.length - 1
					? starts[c + 1]
					: endedAt;
		if (end !== undefined && end < start) end = start;
		modelSteps.push({
			type: 'model',
			start,
			...(end !== undefined ? { end } : {}),
			...(call.model ? { model: call.model } : {}),
			...(call.usage ? { usage: call.usage } : {}),
			...(call.thought ? { thought: call.thought } : {}),
			...(call.answer ? { answer: call.answer } : {}),
			toolNames: call.tools.map((t) => t.toolName),
		});
	});

	if (live) {
		return {
			...live,
			steps: [...(live.steps ?? []).filter((s) => s.type !== 'text'), ...modelSteps],
		};
	}

	const tools: SentToolResult[] = [];
	const toolSteps: RecordedStep[] = [];
	flat.forEach(({ tool }, i) => {
		const callId = `transcript-${i}`;
		const t = times[i]!;
		const failed = t.failed || tool.failed;
		if (tool.output !== undefined) {
			tools.push({
				callId,
				toolName: tool.server ? 'call_mcp_tool' : tool.toolName,
				source: tool.server ? 'builtin' : 'vault',
				args: tool.server ? { ServerName: tool.server, ToolName: tool.toolName, ...(tool.args ?? {}) } : tool.args,
				text: tool.output,
				files: [],
			});
		}
		if (t.start === undefined) return;
		toolSteps.push({
			type: 'tool',
			callId,
			toolName: tool.toolName,
			...(tool.args ? { args: tool.args } : {}),
			start: t.start,
			...(t.end !== undefined ? { end: t.end } : {}),
			...(failed ? { failed: true } : {}),
		});
	});
	const waits: RecordedStep[] = (timing?.waits ?? []).map((w) => ({ type: 'waiting', ...w }));

	return {
		userText: base.userText,
		...(timeline.contextText ? { contextText: timeline.contextText } : {}),
		media: base.media ?? [],
		tools,
		...(startedAt !== undefined ? { startedAt } : {}),
		...(endedAt !== undefined ? { endedAt } : {}),
		steps: [...toolSteps, ...waits, ...modelSteps],
		timesFrom: timing ? 'saved' : 'transcript',
		...(timing?.mode ? { mode: timing.mode } : {}),
		...(timing?.stopped ? { stopped: true } : {}),
	};
}

const TICK_STEPS_MS = [
	100, 200, 500, 1_000, 2_000, 5_000, 10_000, 15_000, 20_000, 30_000, 60_000, 120_000, 300_000, 600_000,
	1_800_000, 3_600_000,
];

/** Evenly spaced axis marks from 0, at most `maxTicks` after the first. */
export function niceTicks(durationMs: number, maxTicks = 4): number[] {
	if (durationMs <= 0) return [0];
	const step =
		TICK_STEPS_MS.find((s) => durationMs / s <= maxTicks) ?? TICK_STEPS_MS[TICK_STEPS_MS.length - 1]!;
	const ticks: number[] = [];
	for (let t = 0; t <= durationMs; t += step) ticks.push(t);
	return ticks;
}

/** "35ms", "6.1s", "46s", "2m 9s". */
export function formatDuration(ms: number): string {
	if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`;
	const sec = ms / 1000;
	if (sec < 10) return `${sec.toFixed(1)}s`;
	if (sec < 60) return `${Math.round(sec)}s`;
	const total = Math.round(sec);
	const m = Math.floor(total / 60);
	const s = total % 60;
	return s ? `${m}m ${s}s` : `${m}m`;
}

/** Axis label for a tick: "0s", "500ms"… kept short. */
export function formatTick(ms: number): string {
	if (ms === 0) return '0s';
	if (ms < 1000) return `${ms}ms`;
	const sec = ms / 1000;
	if (sec < 60) return `${Number.isInteger(sec) ? sec : sec.toFixed(1)}s`;
	const m = Math.floor(sec / 60);
	const s = Math.round(sec % 60);
	return s ? `${m}m ${s}s` : `${m}m`;
}
