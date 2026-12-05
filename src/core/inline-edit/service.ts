import { AntigravityAcpClient } from '../models/antigravity-acp';
import { resolveAppDataDir } from '../models/app-data-dir';
import { McpToolServer } from '../models/mcp-tool-server';
import { ToolRegistry } from '../tools';
import {
	buildInlineEditPrompt,
	buildInlineEditSystemPrompt,
	normalizeInsertionText,
	parseInlineEditResponse,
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
}

export interface InlineEditRunCallbacks {
	onStatus?: (message: string) => void;
	onThoughtDelta?: (text: string) => void;
	onAnswerDelta?: (text: string) => void;
}

/**
 * Isolated ACP runner for in-editor Inline Edit requests.
 * Runs in read-only plan mode with its own session so it never interferes with
 * the sidebar conversation or mutates vault files directly.
 */
export class InlineEditService {
	private readonly mcpToolServer?: McpToolServer;
	private readonly client: AntigravityAcpClient;
	private activeAbort: AbortController | null = null;

	constructor(options: InlineEditServiceOptions) {
		if (options.readOnlyTools) {
			this.mcpToolServer = new McpToolServer(options.readOnlyTools);
		}
		this.client = new AntigravityAcpClient({
			cliPath: options.cliPath,
			caCertificates: options.caCertificates,
			cwd: options.cwd,
			model: options.model,
			thoughtLevel: options.thoughtLevel,
			systemPrompt: buildInlineEditSystemPrompt(options.cwd),
			mcpToolServer: this.mcpToolServer,
			appDataDir: `${resolveAppDataDir()}-aux`,
		});
	}

	setModel(model?: string): void {
		if (model) this.client.setModel(model);
	}

	setThoughtLevel(level?: string): void {
		if (level) this.client.setThoughtLevel(level);
	}

	setCliPath(cliPath?: string): void {
		this.client.setCliPath(cliPath);
	}

	setCaCertificates(caCertificates?: string): void {
		this.client.setCaCertificates(caCertificates);
	}

	async resetSession(): Promise<void> {
		this.cancel();
		await this.client.resetSession();
	}

	cancel(): void {
		this.activeAbort?.abort();
		this.client.cancel();
	}

	async runEdit(
		request: InlineEditRequest,
		callbacks?: InlineEditRunCallbacks,
	): Promise<InlineEditResult> {
		return this.executePrompt(
			buildInlineEditPrompt(request),
			request.mode === 'cursor' ? request.cursorContext.isInbetweenLines : false,
			callbacks,
		);
	}

	async sendFollowUp(
		instruction: string,
		mode: InlineEditRequest['mode'],
		isInbetweenLines = false,
		callbacks?: InlineEditRunCallbacks,
	): Promise<InlineEditResult> {
		const tag = mode === 'selection' ? '<replacement>...</replacement>' : '<insertion>...</insertion>';
		const prompt = `Follow-up instruction: ${instruction}\n\nReturn the updated output wrapped in ${tag}.`;
		return this.executePrompt(prompt, isInbetweenLines, callbacks);
	}

	private async executePrompt(
		prompt: string,
		isInbetweenLines: boolean,
		callbacks?: InlineEditRunCallbacks,
	): Promise<InlineEditResult> {
		this.cancel();
		const abort = new AbortController();
		this.activeAbort = abort;

		// Enforce read-only plan mode at the MCP boundary.
		this.mcpToolServer?.setTurnContext({
			permissionMode: 'plan',
			signal: abort.signal,
		});

		try {
			const res = await this.client.prompt(
				prompt,
				undefined,
				{
					onThoughtDelta: callbacks?.onThoughtDelta,
					onAnswerDelta: callbacks?.onAnswerDelta,
					onFocusUpdate: callbacks?.onStatus,
				},
				abort.signal,
			);

			if (res.stopReason === 'cancelled' || abort.signal.aborted) {
				return { success: false, error: 'Cancelled' };
			}

			const parsed = parseInlineEditResponse(res.answer);
			if (parsed.success && parsed.insertedText !== undefined) {
				return {
					...parsed,
					insertedText: normalizeInsertionText(parsed.insertedText, isInbetweenLines),
				};
			}
			return parsed;
		} catch (err) {
			if (abort.signal.aborted) {
				return { success: false, error: 'Cancelled' };
			}
			return {
				success: false,
				error: err instanceof Error ? err.message : String(err),
			};
		} finally {
			if (this.activeAbort === abort) {
				this.activeAbort = null;
			}
			this.mcpToolServer?.clearTurnContext();
		}
	}

	async destroy(): Promise<void> {
		this.cancel();
		await this.client.destroy();
		if (this.mcpToolServer) {
			await this.mcpToolServer.stop();
		}
	}
}
