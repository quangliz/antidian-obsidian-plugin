import { clearTimeout as nodeClearTimeout, setTimeout as nodeSetTimeout } from 'timers';
import type { ForkedTurn } from '../context/compiler';
import { AntigravityAcpClient, type AntigravityAcpOptions } from '../models/antigravity-acp';
import { AUX_IDLE_STOP_MS, resolveAuxAppDataDir } from '../models/app-data-dir';
import type { BundledSkill } from '../models/bundled-skills';
import { McpToolServer } from '../models/mcp-tool-server';
import { webPagesOnly } from '../models/tool-permissions';
import type { ToolRegistry } from '../tools';
import type { ToolPermissionHandler } from '../types/permissions';
import { SIDE_CHAT_SYSTEM_PROMPT, buildFollowUpSideQuestion, buildSideQuestionPrompt } from './prompt';
import { sideThreadTurns, type SideThreadTurn } from './threads';

export interface SideChatServiceOptions {
	cliPath?: string;
	caCertificates?: string;
	cwd?: string;
	model?: string;
	thoughtLevel?: string;
	readOnlyTools?: ToolRegistry;
	guardWorkspace?: () => Promise<void>;
	bundledSkills?: readonly BundledSkill[];
	/** Asks the user before a web page is opened. Without it, none is. */
	askWebAddress?: ToolPermissionHandler;
	/** Stops the `agy` process after this long without a question (default 5 minutes; 0 keeps it). */
	idleStopMs?: number;
}

export interface SideChatCallbacks {
	onAnswerDelta?: (text: string) => void;
	onThoughtDelta?: (text: string) => void;
}

/** `threadId` is the side thread's own session id, for reopening it later. */
export type SideChatResult = { answer: string; threadId?: string } | { error: string; cancelled?: boolean };

export type SideThreadResult = { turns: SideThreadTurn[] } | { error: string };

type SideChatClient = Pick<
	AntigravityAcpClient,
	'prompt' | 'resetSession' | 'destroy' | 'loadSession' | 'getSessionId'
>;

/** Runs side questions in a lazily started, read-only `agy` session of its own. */
export class SideChatService {
	private readonly options: SideChatServiceOptions;
	private readonly createClient: (options: AntigravityAcpOptions) => SideChatClient;
	private client?: SideChatClient;
	private server?: McpToolServer;
	private settingsChanged = false;
	private hasTurn = false;
	/** Session id of the open thread once it has an answer. */
	private threadId: string | null = null;
	private abort: AbortController | null = null;
	private destroyed = false;
	private idleTimer: ReturnType<typeof nodeSetTimeout> | null = null;
	/** The open thread when the idle process was stopped: the next question reloads it. */
	private idleThread: string | null = null;

	constructor(
		options: SideChatServiceOptions,
		createClient: (options: AntigravityAcpOptions) => SideChatClient = (o) =>
			new AntigravityAcpClient(o),
	) {
		this.options = { ...options };
		this.createClient = createClient;
	}

	private setOption(key: 'model' | 'thoughtLevel' | 'cliPath' | 'caCertificates', value?: string): void {
		if (this.options[key] === value) return;
		this.options[key] = value;
		this.settingsChanged = true;
	}

	setModel(model?: string): void { this.setOption('model', model); }
	setThoughtLevel(level?: string): void { this.setOption('thoughtLevel', level); }
	setCliPath(cliPath?: string): void { this.setOption('cliPath', cliPath); }
	setCaCertificates(value?: string): void { this.setOption('caCertificates', value); }

	isRunning(): boolean {
		return this.abort !== null;
	}

	/**
	 * Asks a question. The first one of a thread carries `turns` (the main
	 * conversation); follow-ups continue the same side session. `selection` is
	 * the passage of an answer the question is about, if any.
	 */
	async ask(
		question: string,
		turns: readonly ForkedTurn[],
		callbacks: SideChatCallbacks = {},
		selection?: string,
	): Promise<SideChatResult> {
		if (this.destroyed) return { error: 'Side questions are closed.' };
		if (this.abort) return { error: 'A side question is already being answered.' };
		const abort = new AbortController();
		this.abort = abort;
		this.clearIdleStop();
		try {
			const client = await this.getClient();
			this.server?.setTurnContext({ permissionMode: 'plan', signal: abort.signal });
			const prompt = this.hasTurn
				? buildFollowUpSideQuestion(question, selection)
				: buildSideQuestionPrompt(turns, question, selection);
			const res = await client.prompt(
				prompt,
				undefined,
				{
					onAnswerDelta: (t) => { if (!abort.signal.aborted) callbacks.onAnswerDelta?.(t); },
					onThoughtDelta: (t) => { if (!abort.signal.aborted) callbacks.onThoughtDelta?.(t); },
					...(this.options.askWebAddress ? { onPermissionRequest: webPagesOnly(this.options.askWebAddress) } : {}),
				},
				abort.signal,
			);
			if (abort.signal.aborted || res.stopReason === 'cancelled') return { error: 'Stopped.', cancelled: true };
			this.hasTurn = true;
			this.threadId = client.getSessionId() ?? this.threadId;
			if (res.blockedTools?.length && !res.answer.trim()) {
				return { error: 'Side questions are read-only; a tool the answer needed was blocked.' };
			}
			return { answer: res.answer, ...(this.threadId ? { threadId: this.threadId } : {}) };
		} catch (err) {
			if (abort.signal.aborted) return { error: 'Stopped.', cancelled: true };
			return { error: err instanceof Error ? err.message : String(err) };
		} finally {
			this.server?.setTurnContext({ permissionMode: 'plan' });
			if (this.abort === abort) this.abort = null;
			this.scheduleIdleStop();
		}
	}

	cancel(): void {
		this.abort?.abort();
	}

	/** Ends the thread: the next question starts a new side session. */
	async close(): Promise<void> {
		this.cancel();
		this.hasTurn = false;
		this.threadId = null;
		this.idleThread = null;
		await this.client?.resetSession().catch(() => undefined);
		this.scheduleIdleStop();
	}

	/**
	 * Reopens a saved side thread: `agy` replays it, and later questions
	 * continue it. Returns its questions and answers to show.
	 */
	async resume(threadId: string): Promise<SideThreadResult> {
		if (this.destroyed) return { error: 'Side questions are closed.' };
		if (this.abort) return { error: 'A side question is being answered.' };
		if (this.threadId === threadId && this.hasTurn) return { turns: [] };
		this.clearIdleStop();
		this.idleThread = null;
		try {
			const client = await this.getClient();
			this.hasTurn = false;
			this.threadId = null;
			const replayed = await client.loadSession(threadId);
			this.hasTurn = true;
			this.threadId = threadId;
			return { turns: sideThreadTurns(replayed) };
		} catch (err) {
			return { error: err instanceof Error ? err.message : String(err) };
		} finally {
			this.scheduleIdleStop();
		}
	}

	private async getClient(): Promise<SideChatClient> {
		// New settings need a new process; the open thread is loaded into it, as
		// it is after the idle process was stopped.
		const carry = this.client
			? (this.settingsChanged && this.hasTurn ? this.threadId : null)
			: this.idleThread;
		this.idleThread = null;
		if (this.settingsChanged && this.client) await this.disposeClient();
		if (!this.client) {
			const { cliPath, caCertificates, cwd, model, thoughtLevel, readOnlyTools, guardWorkspace, bundledSkills } = this.options;
			this.server = readOnlyTools ? new McpToolServer(readOnlyTools) : undefined;
			this.server?.setTurnContext({ permissionMode: 'plan' });
			this.client = this.createClient({
				cliPath,
				caCertificates,
				cwd,
				model,
				thoughtLevel,
				systemPrompt: SIDE_CHAT_SYSTEM_PROMPT,
				mcpToolServer: this.server,
				appDataDir: resolveAuxAppDataDir(),
				guardWorkspace,
				bundledSkills,
			});
			this.settingsChanged = false;
			this.hasTurn = false;
			this.threadId = null;
			if (carry) {
				await this.client.loadSession(carry).then(
					() => { this.hasTurn = true; this.threadId = carry; },
					() => undefined,
				);
			}
		}
		return this.client;
	}

	private async disposeClient(): Promise<void> {
		const client = this.client;
		const server = this.server;
		this.client = undefined;
		this.server = undefined;
		try {
			await client?.destroy();
		} finally {
			await server?.stop();
		}
	}

	private clearIdleStop(): void {
		if (this.idleTimer !== null) nodeClearTimeout(this.idleTimer);
		this.idleTimer = null;
	}

	/** An unused process holds a few hundred MB, so it stops until the next question. */
	private scheduleIdleStop(): void {
		this.clearIdleStop();
		const delay = this.options.idleStopMs ?? AUX_IDLE_STOP_MS;
		if (delay <= 0 || this.destroyed || !this.client) return;
		const timer = nodeSetTimeout(() => {
			this.idleTimer = null;
			if (this.abort || this.destroyed || !this.client) return;
			this.idleThread = this.hasTurn ? this.threadId : null;
			void this.disposeClient().catch(() => undefined);
		}, delay);
		timer.unref?.();
		this.idleTimer = timer;
	}

	async destroy(): Promise<void> {
		this.destroyed = true;
		this.clearIdleStop();
		this.cancel();
		await this.disposeClient();
	}
}
