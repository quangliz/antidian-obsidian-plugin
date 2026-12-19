import type { AgentStepEvent } from '../agent';
import type { ModelCallUsage } from '../types/sessions';

/**
 * What one turn sent to the model, for the context inspector: the prompt, the
 * attached Obsidian context, attachments, and every tool result the model got
 * back during the turn. Pure: the agent feeds it events, the view reads it.
 */

/** A file or image sent as bytes; only its size is kept, never the bytes. */
export interface SentFile {
	/** Vault path, or the attachment's name when it has one. */
	name?: string;
	mimeType: string;
	bytes: number;
}

export type SentToolSource =
	/** Antidian's own `antidian-vault` server: the exact text it returned. */
	| 'vault'
	/** An `agy` built-in tool (web search, reading a skill file…), as `agy` reported its result. */
	| 'builtin';

export interface SentToolResult {
	callId?: string;
	toolName: string;
	source: SentToolSource;
	args?: Record<string, unknown>;
	/** Text the model received (for `builtin`, the result `agy` reported). */
	text: string;
	files: SentFile[];
}

/** One timed step of a turn, in epoch milliseconds. */
export type RecordedStep =
	| {
			type: 'tool';
			callId?: string;
			toolName: string;
			args?: Record<string, unknown>;
			start: number;
			/** Missing when the turn ended first (stopped, or the tool never answered). */
			end?: number;
			failed?: boolean;
	  }
	/** Streamed model text: reasoning (`thought`) or the reply (`answer`), first chunk's time. */
	| { type: 'text'; kind: 'thought' | 'answer'; at: number; text: string }
	/** The turn waited for the user (a permission question). */
	| { type: 'waiting'; label: string; start: number; end: number }
	/** A model call agy logged in its transcript. `end` is unknown for a turn's last call without saved timing. */
	| {
			type: 'model';
			start: number;
			end?: number;
			model?: string;
			usage?: ModelCallUsage;
			thought?: string;
			answer?: string;
			toolNames: string[];
	  };

export interface TurnSentRecord {
	userText: string;
	/** The `obsidian-context.md` block; undefined when nothing new was attached. */
	contextText?: string;
	media: SentFile[];
	tools: SentToolResult[];
	/** When the turn started and ended (epoch ms); `endedAt` unset while it runs. */
	startedAt?: number;
	endedAt?: number;
	steps?: RecordedStep[];
	/**
	 * Where the times come from: this run (`live`, milliseconds), Antidian's saved
	 * timing (`saved`, milliseconds), or agy's transcript alone (`transcript`, seconds).
	 */
	timesFrom?: 'live' | 'saved' | 'transcript';
	/** The permission mode the turn ran in, when known. */
	mode?: 'ask' | 'plan' | 'auto';
	/** The user stopped the turn. */
	stopped?: boolean;
}

export interface TurnSentRecorderOptions {
	now?: () => number;
	/** Tool calls to leave out of the timeline, e.g. agy's wrapper around a vault tool call. */
	hideTool?: (toolName: string, args: Record<string, unknown>) => boolean;
	/** The permission mode the turn runs in. */
	mode?: 'ask' | 'plan' | 'auto';
}

const hasError = (output: unknown): boolean =>
	typeof output === 'object' && output !== null && 'error' in output;

export interface SentSummary {
	messageChars: number;
	contextChars: number;
	toolChars: number;
	toolCount: number;
	fileCount: number;
	fileBytes: number;
}

/** Size in bytes of base64 data, without decoding it. */
export function base64Bytes(data: string): number {
	const clean = data.replace(/\s/g, '');
	const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
	return Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
}

/** Collects one turn's record, with the time of each step, as the agent runs it. */
/** Attachments as the trace lists them: name, type, and size. */
export function sentFilesFromMedia(
	media: Array<{ type: string; mimeType?: string; data?: string; uri?: string }>,
): SentFile[] {
	return media.map((m) => ({
		...(m.uri ? { name: m.uri.split(/[\\/]/).pop() || m.uri } : {}),
		mimeType: m.mimeType ?? m.type,
		bytes: m.data ? base64Bytes(m.data) : 0,
	}));
}

export class TurnSentRecorder {
	private data: TurnSentRecord & { steps: RecordedStep[] };
	private now: () => number;
	private hideTool?: TurnSentRecorderOptions['hideTool'];
	private hiddenCalls = new Set<string>();

	constructor(
		userText: string,
		media: Array<{ type: string; mimeType?: string; data?: string; uri?: string }> = [],
		options: TurnSentRecorderOptions = {},
	) {
		this.now = options.now ?? (() => Date.now());
		this.hideTool = options.hideTool;
		this.data = {
			startedAt: this.now(),
			timesFrom: 'live',
			...(options.mode ? { mode: options.mode } : {}),
			steps: [],
			userText,
			media: sentFilesFromMedia(media),
			tools: [],
		};
	}

	setContext(text: string | undefined): void {
		this.data.contextText = text && text.trim() ? text : undefined;
	}

	addToolResult(result: SentToolResult): void {
		this.data.tools.push(result);
	}

	/** Takes one of the agent's step events. */
	record(step: AgentStepEvent): void {
		const steps = this.data.steps;
		if (step.type === 'context_sent') {
			this.setContext(step.text);
		} else if (step.type === 'tool_result_sent') {
			this.addToolResult(step.result);
		} else if (step.type === 'tool_start') {
			if (this.hideTool?.(step.toolName, step.toolArgs)) {
				if (step.callId) this.hiddenCalls.add(step.callId);
				return;
			}
			steps.push({
				type: 'tool',
				callId: step.callId,
				toolName: step.toolName,
				args: step.toolArgs,
				start: this.now(),
			});
		} else if (step.type === 'tool_end') {
			if (step.callId && this.hiddenCalls.has(step.callId)) return;
			// Ask mode sends a second tool_end once the user decides; the call itself ended earlier.
			const open = steps.filter(
				(s): s is Extract<RecordedStep, { type: 'tool' }> => s.type === 'tool' && s.end === undefined,
			);
			const match =
				(step.callId ? open.find((s) => s.callId === step.callId) : undefined) ??
				(step.callId ? undefined : open.find((s) => s.toolName === step.toolName));
			if (!match) return;
			match.end = this.now();
			if (hasError(step.toolOutput)) match.failed = true;
		} else if (step.type === 'thought_delta' || step.type === 'answer_delta') {
			const kind = step.type === 'thought_delta' ? 'thought' : 'answer';
			const last = steps[steps.length - 1];
			if (last?.type === 'text' && last.kind === kind) last.text += step.text;
			else steps.push({ type: 'text', kind, at: this.now(), text: step.text });
		}
	}

	/** Time the turn spent waiting for the user. */
	addWaiting(label: string, start: number, end = this.now()): void {
		this.data.steps.push({ type: 'waiting', label, start, end });
	}

	/** Marks the end of the turn (once). */
	finish(): void {
		this.data.endedAt ??= this.now();
	}

	snapshot(): TurnSentRecord {
		return {
			...this.data,
			media: [...this.data.media],
			tools: this.data.tools.map((t) => ({ ...t, files: [...t.files] })),
			steps: this.data.steps.map((s) => ({ ...s })),
		};
	}
}

/** Text of a built-in tool's reported result. */
export function builtinResultText(output: unknown): string {
	if (output === undefined || output === null) return '';
	if (typeof output === 'string') return output;
	try {
		return JSON.stringify(output, null, 2) ?? '';
	} catch {
		return '(result could not be shown)';
	}
}

export function summarizeSent(record: TurnSentRecord): SentSummary {
	const toolFiles = record.tools.flatMap((t) => t.files);
	const files = [...record.media, ...toolFiles];
	return {
		messageChars: record.userText.length,
		contextChars: record.contextText?.length ?? 0,
		toolChars: record.tools.reduce((n, t) => n + t.text.length, 0),
		toolCount: record.tools.length,
		fileCount: files.length,
		fileBytes: files.reduce((n, f) => n + f.bytes, 0),
	};
}

/** What a tool call was about, for its heading: a path, a query, or a folder. */
export function describeToolTarget(args: Record<string, unknown> | undefined): string | undefined {
	if (!args) return undefined;
	// agy's call_mcp_tool: name the server and tool it called.
	const server = args.ServerName ?? args.serverName;
	const tool = args.ToolName ?? args.toolName;
	if (typeof server === 'string' && typeof tool === 'string' && server.trim() && tool.trim()) {
		return `${server.trim()}/${tool.trim()}`;
	}
	for (const key of ['path', 'Path', 'AbsolutePath', 'query', 'Query', 'url', 'Url', 'folder', 'view', 'date', 'name']) {
		const value = args[key];
		if (typeof value === 'string' && value.trim()) return value.trim();
	}
	return undefined;
}

export function formatCount(n: number, unit: string): string {
	return `${n.toLocaleString('en-US')} ${unit}${n === 1 ? '' : 's'}`;
}

export function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function fence(text: string): string {
	let ticks = '```';
	while (text.includes(ticks)) ticks += '`';
	return `${ticks}\n${text}\n${ticks}`;
}

function fileLine(file: SentFile): string {
	return `- ${file.name ?? 'Unnamed file'} (${file.mimeType}, ${formatBytes(file.bytes)})`;
}

/** The record as Markdown, for "Copy as Markdown". */
export function formatSentRecordMarkdown(record: TurnSentRecord): string {
	const lines: string[] = ['## Your message', '', fence(record.userText || '(no text)'), ''];
	lines.push('## Obsidian context', '');
	lines.push(record.contextText ? fence(record.contextText) : 'Nothing new this turn.');
	lines.push('');
	if (record.media.length > 0) {
		lines.push('## Attachments', '', ...record.media.map(fileLine), '');
	}
	lines.push('## Tool results', '');
	if (record.tools.length === 0) lines.push('None.', '');
	for (const tool of record.tools) {
		const target = describeToolTarget(tool.args);
		const source = tool.source === 'vault' ? 'vault tool' : 'built-in tool, as agy reported it';
		lines.push(`### ${tool.toolName}${target ? ` · ${target}` : ''} (${source})`, '');
		lines.push(fence(tool.text || '(empty)'));
		if (tool.files.length > 0) lines.push('', ...tool.files.map(fileLine));
		lines.push('');
	}
	return lines.join('\n').trimEnd() + '\n';
}
