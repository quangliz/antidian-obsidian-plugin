import type { ForkedTurn } from '../context/compiler';
import { AntigravityAcpClient, type AntigravityAcpOptions } from '../models/antigravity-acp';
import { resolveAppDataDir } from '../models/app-data-dir';
import { McpToolServer } from '../models/mcp-tool-server';
import type { ToolRegistry } from '../tools';
import { SIDE_CHAT_SYSTEM_PROMPT, buildSideQuestionPrompt } from './prompt';

export interface SideChatServiceOptions {
	cliPath?: string;
	caCertificates?: string;
	cwd?: string;
	model?: string;
	thoughtLevel?: string;
	readOnlyTools?: ToolRegistry;
	guardWorkspace?: () => Promise<void>;
}

export interface SideChatCallbacks {
	onAnswerDelta?: (text: string) => void;
	onThoughtDelta?: (text: string) => void;
}

export type SideChatResult = { answer: string } | { error: string; cancelled?: boolean };

type SideChatClient = Pick<AntigravityAcpClient, 'prompt' | 'resetSession' | 'destroy'>;

/** Runs side questions in a lazily started, read-only `agy` session of its own. */
export class SideChatService {
	private readonly options: SideChatServiceOptions;
	private readonly createClient: (options: AntigravityAcpOptions) => SideChatClient;
	private client?: SideChatClient;
	private server?: McpToolServer;
	private settingsChanged = false;
	private hasTurn = false;
	private abort: AbortController | null = null;
	private destroyed = false;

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
	 * conversation); follow-ups continue the same side session.
	 */
	async ask(question: string, turns: readonly ForkedTurn[], callbacks: SideChatCallbacks = {}): Promise<SideChatResult> {
		if (this.destroyed) return { error: 'Side questions are closed.' };
		if (this.abort) return { error: 'A side question is already being answered.' };
		const abort = new AbortController();
		this.abort = abort;
		try {
			const client = await this.getClient();
			this.server?.setTurnContext({ permissionMode: 'plan', signal: abort.signal });
			const prompt = this.hasTurn ? `Follow-up side question: ${question}` : buildSideQuestionPrompt(turns, question);
			const res = await client.prompt(
				prompt,
				undefined,
				{
					onAnswerDelta: (t) => { if (!abort.signal.aborted) callbacks.onAnswerDelta?.(t); },
					onThoughtDelta: (t) => { if (!abort.signal.aborted) callbacks.onThoughtDelta?.(t); },
				},
				abort.signal,
			);
			if (abort.signal.aborted || res.stopReason === 'cancelled') return { error: 'Stopped.', cancelled: true };
			this.hasTurn = true;
			if (res.blockedTools?.length && !res.answer.trim()) {
				return { error: 'Side questions are read-only; a tool the answer needed was blocked.' };
			}
			return { answer: res.answer };
		} catch (err) {
			if (abort.signal.aborted) return { error: 'Stopped.', cancelled: true };
			return { error: err instanceof Error ? err.message : String(err) };
		} finally {
			this.server?.setTurnContext({ permissionMode: 'plan' });
			if (this.abort === abort) this.abort = null;
		}
	}

	cancel(): void {
		this.abort?.abort();
	}

	/** Ends the thread: the next question starts a new side session. */
	async close(): Promise<void> {
		this.cancel();
		this.hasTurn = false;
		await this.client?.resetSession().catch(() => undefined);
	}

	private async getClient(): Promise<SideChatClient> {
		if (this.settingsChanged && this.client) await this.disposeClient();
		if (!this.client) {
			const { cliPath, caCertificates, cwd, model, thoughtLevel, readOnlyTools, guardWorkspace } = this.options;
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
				appDataDir: `${resolveAppDataDir()}-aux`,
				guardWorkspace,
			});
			this.settingsChanged = false;
			this.hasTurn = false;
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

	async destroy(): Promise<void> {
		this.destroyed = true;
		this.cancel();
		await this.disposeClient();
	}
}
