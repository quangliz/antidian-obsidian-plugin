import { clearTimeout as nodeClearTimeout, setTimeout as nodeSetTimeout } from 'timers';
import { AntigravityAcpClient, type AntigravityAcpOptions } from '../models/antigravity-acp';
import { McpToolServer } from '../models/mcp-tool-server';
import { webPagesOnly } from '../models/tool-permissions';
import { AUX_IDLE_STOP_MS, resolveAuxAppDataDir } from '../models/app-data-dir';
import type { BundledSkill } from '../models/bundled-skills';
import type { ToolRegistry } from '../tools';
import type { ToolPermissionHandler } from '../types/permissions';
import {
	buildInlineEditFollowUp,
	buildInlineEditPrompt,
	buildInlineEditSystemPrompt,
	parseInlineEditResponse,
	type InlineEditContextFile,
	type InlineEditMode,
	type InlineEditRequest,
	type InlineEditResult,
} from './prompt';

export interface InlineEditServiceOptions {
	cliPath?: string;
	caCertificates?: string;
	cwd?: string;
	model?: string;
	thoughtLevel?: string;
	readOnlyTools?: ToolRegistry;
	/** Same guard as the sidebar's client: confirms the vault's hooks and agent plugins. */
	guardWorkspace?: () => Promise<void>;
	bundledSkills?: readonly BundledSkill[];
	/** Asks the user before a web page is opened. Without it, none is. */
	askWebAddress?: ToolPermissionHandler;
	/** Stops the `agy` process after this long without an edit (default 5 minutes; 0 keeps it). */
	idleStopMs?: number;
}

export interface InlineEditRunCallbacks {
	onStatus?: (message: string) => void;
	onThoughtDelta?: (text: string) => void;
	onAnswerDelta?: (text: string) => void;
}

type InlineEditClient = Pick<AntigravityAcpClient, 'prompt' | 'resetSession' | 'destroy'> &
	Partial<Pick<AntigravityAcpClient, 'loadSession' | 'getSessionId'>>;

/** Isolated, read-only ACP runner. Every operation on the auxiliary client is serialized. */
export class InlineEditService {
	private readonly options: InlineEditServiceOptions;
	private readonly createClient: (options: AntigravityAcpOptions) => InlineEditClient;
	private mcpToolServer?: McpToolServer;
	private client?: InlineEditClient;
	private settingsChanged = false;
	private activeAbort: AbortController | null = null;
	private operation: Promise<unknown> = Promise.resolve();
	private destroyed = false;
	private idleTimer: ReturnType<typeof nodeSetTimeout> | null = null;
	/** The edit's session when the idle process was stopped: a follow-up reloads it. */
	private idleSessionId: string | null = null;

	constructor(
		options: InlineEditServiceOptions,
		createClient: (options: AntigravityAcpOptions) => InlineEditClient =
			(options) => new AntigravityAcpClient(options),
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

	private serialize<T>(run: () => Promise<T>): Promise<T> {
		const result = this.operation.then(run);
		this.operation = result.catch(() => undefined);
		return result;
	}

	resetSession(): Promise<void> {
		if (this.destroyed) return Promise.resolve();
		this.cancel();
		this.idleSessionId = null;
		return this.serialize(async () => { await this.client?.resetSession(); });
	}

	cancel(): void {
		this.activeAbort?.abort();
	}

	runEdit(request: InlineEditRequest, callbacks?: InlineEditRunCallbacks): Promise<InlineEditResult> {
		return this.executePrompt(buildInlineEditPrompt(request), request.mode, callbacks);
	}

	sendFollowUp(
		instruction: string,
		mode: InlineEditMode,
		contextFiles?: InlineEditContextFile[],
		callbacks?: InlineEditRunCallbacks,
	): Promise<InlineEditResult> {
		return this.executePrompt(buildInlineEditFollowUp(instruction, mode, contextFiles), mode, callbacks);
	}

	private async getClient(): Promise<InlineEditClient> {
		if (this.settingsChanged && this.client) {
			await this.disposeClient();
		}
		if (!this.client) {
			const { cliPath, caCertificates, cwd, model, thoughtLevel, readOnlyTools, guardWorkspace, bundledSkills } = this.options;
			this.mcpToolServer = readOnlyTools ? new McpToolServer(readOnlyTools) : undefined;
			this.mcpToolServer?.setTurnContext({ permissionMode: 'plan' });
			this.client = this.createClient({
				cliPath, caCertificates, cwd, model, thoughtLevel,
				systemPrompt: buildInlineEditSystemPrompt(cwd),
				mcpToolServer: this.mcpToolServer,
				appDataDir: resolveAuxAppDataDir(),
				guardWorkspace,
				bundledSkills,
			});
			this.settingsChanged = false;
			// A follow-up after an idle stop continues the same edit.
			const carry = this.idleSessionId;
			this.idleSessionId = null;
			if (carry) await this.client.loadSession?.(carry).catch(() => undefined);
		}
		return this.client;
	}

	private executePrompt(
		prompt: string,
		mode: InlineEditMode,
		callbacks?: InlineEditRunCallbacks,
	): Promise<InlineEditResult> {
		if (this.destroyed) return Promise.resolve({ success: false, error: 'Inline edit is closed.' });
		if (this.activeAbort && !this.activeAbort.signal.aborted) {
			return Promise.resolve({ success: false, error: 'An inline edit is already running.' });
		}
		const abort = new AbortController();
		this.activeAbort = abort;
		this.clearIdleStop();
		const cancelled = { success: false, error: 'Cancelled' };
		return this.serialize(async () => {
			let server: McpToolServer | undefined;
			try {
				if (abort.signal.aborted) return cancelled;
				const client = await this.getClient();
				if (abort.signal.aborted) return cancelled;
				server = this.mcpToolServer;
				server?.setTurnContext({ permissionMode: 'plan', signal: abort.signal });
				const res = await client.prompt(prompt, undefined, {
					onThoughtDelta: (text) => { if (!abort.signal.aborted) callbacks?.onThoughtDelta?.(text); },
					onAnswerDelta: (text) => { if (!abort.signal.aborted) callbacks?.onAnswerDelta?.(text); },
					onFocusUpdate: (text) => { if (!abort.signal.aborted) callbacks?.onStatus?.(text); },
					...(this.options.askWebAddress ? { onPermissionRequest: webPagesOnly(this.options.askWebAddress) } : {}),
				}, abort.signal);
				if (abort.signal.aborted || res.stopReason === 'cancelled') return cancelled;
				if (res.stopReason === 'blocked' || res.blockedTools?.length) {
					return { success: false, error: 'Inline Edit is read-only. A requested tool was blocked.' };
				}
				return parseInlineEditResponse(res.answer, mode);
			} catch (err) {
				return abort.signal.aborted ? cancelled : {
					success: false,
					error: err instanceof Error ? err.message : String(err),
				};
			} finally {
				// No later prompt can have started. Drop the turn signal, not the read-only policy.
				server?.setTurnContext({ permissionMode: 'plan' });
				if (this.activeAbort === abort) this.activeAbort = null;
				this.scheduleIdleStop();
			}
		});
	}

	private async disposeClient(): Promise<void> {
		const client = this.client;
		const server = this.mcpToolServer;
		this.client = undefined;
		this.mcpToolServer = undefined;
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

	/** An unused process holds a few hundred MB, so it stops until the next edit. */
	private scheduleIdleStop(): void {
		this.clearIdleStop();
		const delay = this.options.idleStopMs ?? AUX_IDLE_STOP_MS;
		if (delay <= 0 || this.destroyed || !this.client) return;
		const timer = nodeSetTimeout(() => {
			this.idleTimer = null;
			if (this.destroyed || (this.activeAbort && !this.activeAbort.signal.aborted)) return;
			void this.serialize(async () => {
				const busy = this.activeAbort && !this.activeAbort.signal.aborted;
				if (this.destroyed || !this.client || this.idleTimer !== null || busy) return;
				this.idleSessionId = this.client.getSessionId?.() ?? null;
				await this.disposeClient();
			}).catch(() => undefined);
		}, delay);
		timer.unref?.();
		this.idleTimer = timer;
	}

	async destroy(): Promise<void> {
		this.destroyed = true;
		this.clearIdleStop();
		this.cancel();
		await this.serialize(() => this.disposeClient());
	}
}
