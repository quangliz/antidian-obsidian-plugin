import type { ActiveContext, ContextReference } from '../types/context';
import type { Message, MediaInput } from '../types/model';
import type { ChangeSet } from '../types/changes';
import type { ElicitationHandler } from '../types/elicitation';
import type { BlockedTool, ToolPermissionHandler } from '../types/permissions';
import type { PlanStep } from '../types/plan';
import { builtinResultText, type SentToolResult } from '../sessions/sent-to-model';
import { parseFocusText } from '../models/plan';
import { blockedToolsReply, isVaultMcpServer } from '../models/tool-permissions';
import { type HarnessPermissionMode, type Tool, type ToolContext, ToolRegistry } from '../tools';
import type { ApprovalHandler, ChangeStagingManager, MutationGate } from '../transactions';
import { ReadTracker } from '../transactions/read-tracker';
import {
	COMPACTED_REPLY,
	ContextCompiler,
	type ForkedTurn,
	isCompactCommand,
	isUsageCommand,
	stripCompiledContext,
} from '../context/compiler';
import { CHART_PROMPT } from '../charts/spec';
import { describeAttachments } from '../files';
import { VAULT_TOOL_GUIDE } from '../tools/guide';
import type { AntigravityProvider } from '../models/antigravity-provider';
import type {
	AcpSessionSummary,
	ReplayedMessage,
} from '../models/antigravity-acp';

export interface AgentOptions {
	provider: AntigravityProvider;
	tools?: ToolRegistry | Tool[];
	stagingManager?: ChangeStagingManager;
	/** Reviews each staged mutation per tool call (ask/auto modes). */
	mutationGate?: MutationGate;
	contextCompiler?: ContextCompiler;
	systemPrompt?: string;
}

export type AgentStepEvent =
	| { type: 'thinking' }
	| { type: 'thought_delta'; text: string }
	| { type: 'answer_start' }
	| { type: 'answer_delta'; text: string }
	| {
			type: 'tool_start';
			toolName: string;
			toolArgs: Record<string, unknown>;
			/** Pairs this start with its tool_end when the source provides one. */
			callId?: string;
	  }
	| { type: 'tool_end'; toolName: string; toolOutput: unknown; callId?: string }
	| { type: 'plan_update'; steps: PlanStep[] }
	| { type: 'focus_update'; focus: string }
	/** The Obsidian context attached to this turn's prompt (undefined: nothing new). */
	| { type: 'context_sent'; text?: string }
	/** A tool result the model received this turn (for the context inspector). */
	| { type: 'tool_result_sent'; result: SentToolResult }
	| {
			type: 'answer';
			text: string;
			contextUsed?: ContextReference[];
			changeSet?: ChangeSet;
	  }
	| { type: 'cancelled' }
	| { type: 'error'; message: string };

/** Per-turn settings that are not part of the conversation itself. */
export interface AgentTurnOptions {
	/** Auto mode: still ask before risky writes (see `assessChangeRisk`). Default true. Read at each write. */
	readonly confirmRiskyInAuto?: boolean;
	/** The permission mode as it is now: each tool call follows it, so a switch counts at once. */
	getPermissionMode?: () => HarnessPermissionMode;
	/** When the message was sent (ms), kept with the turn's changes so a rewind finds them again. */
	readonly startedAt?: number;
}

export interface AgentRunResult {
	answer: string;
	cancelled?: boolean;
	/** A newer message was sent into this turn, which carries it on (see `canSteer`). */
	steered?: boolean;
	/** agy's id of the turn's last message: `forkSession` can branch after this turn. */
	messageId?: string;
	/** Tool calls refused this turn: agy ends the turn on a refusal. */
	blockedTools?: BlockedTool[];
	updatedHistory: Message[];
	contextUsed: ContextReference[];
	changeSet?: ChangeSet;
	usage?: {
		promptTokens: number;
		candidatesTokens: number;
		totalTokens: number;
		cachedReadTokens: number;
		cachedWriteTokens: number;
		thoughtTokens: number;
	};
}

export const DEFAULT_AGENT_SYSTEM_PROMPT = `You are Antidian, a note-taking agent inside Obsidian; the vault is your working directory.

Vault tools:
- Read and change notes only with the \`antidian-vault\` MCP tools. Built-in file tools and shell commands are refused inside the vault, and a refused call ends your turn. Read-only built-ins (\`read_file\`, \`list_dir\`, \`grep_search\`, \`find_by_name\`) are fine for a file a \`read_note\` result says it was offloaded to (as a plain absolute path), a skill's folder, and MCP schema files.
- Their arguments are below (\`?\` = optional), so you can call them without reading their schema files:
${VAULT_TOOL_GUIDE}
- Use what is already in context; otherwise search or list before reading.
- Each write is reviewed on its own. Its result says it was applied, is waiting for approval (\`pendingApproval\`: do what its message says), or failed. Don't retry a change the user rejected; ask instead. \`read_note\` shows applied changes only.
- In Plan mode (read-only), don't write; describe the edits you propose in Markdown.
- Use a skill only when it fits the request or the user runs \`/name\`. Skills can't run scripts here, and their edits also go through these tools.
- For work with 3 or more steps, call \`update_steps\` together with your first tool call (3–6 steps) and keep it current; leave a step in progress while its write awaits approval. With the first tool call of each phase, also call \`update_focus(focus)\` with a 3–8 word status in the user's language. Skip both for quick lookups.
- For multiple-choice clarifications use \`ask_question\`; ask yes/no questions in plain text.

Notes and answers:
- Keep the user's voice and content: don't drop points or rewrite parts you weren't asked to change. Keep frontmatter conventions, block IDs (\`^id\`), callouts, embeds, and Dataview fields (\`key:: value\`). Read \`.canvas\` and Excalidraw files before changing them, and keep them valid.
- Base vault answers on the notes, and say what comes from the web or from you. Link only to notes that exist, unless you label the link as a new note.
- \`obsidian-context.md\` (active note, selection, mode, open tabs) is attached context, not a vault file: don't open, cite, or edit it.
- Cite notes as plain [[Note]] or [[Note#Heading]] links, never in backticks (they wouldn't be clickable). Answer in the user's language; edit notes in their language and style. Be concise.
${CHART_PROMPT}`;

export class Agent {
	private provider: AntigravityProvider;
	private registry: ToolRegistry;
	private stagingManager?: ChangeStagingManager;
	private mutationGate?: MutationGate;
	private contextCompiler: ContextCompiler;
	private activeTurnController: AbortController | null = null;
	/**
	 * What the model last read of each file in this session. Kept across turns, so
	 * an edit based on an earlier turn's read is still checked against changes the
	 * user made since.
	 */
	private reads = new ReadTracker();
	/** Conversations the user mentioned with `@` in this session: `read_conversation` may read only these. */
	private mentionedConversations = new Map<string, string>();
	/** A `resetSession` still under way; `run` waits for it. */
	private pendingReset: Promise<void> | null = null;

	constructor(options: AgentOptions) {
		this.provider = options.provider;
		this.stagingManager = options.stagingManager;
		this.mutationGate = options.mutationGate;
		this.contextCompiler = options.contextCompiler ?? new ContextCompiler();

		if (options.tools instanceof ToolRegistry) {
			this.registry = options.tools;
		} else {
			this.registry = new ToolRegistry();
			if (Array.isArray(options.tools)) {
				for (const tool of options.tools) {
					this.registry.register(tool);
				}
			}
		}
	}

	getRegistry(): ToolRegistry {
		return this.registry;
	}

	getStagingManager(): ChangeStagingManager | undefined {
		return this.stagingManager;
	}

	cancel(): void {
		this.activeTurnController?.abort();
		this.provider.cancel();
	}

	/**
	 * Whether a `run` started now joins the running turn instead of waiting for
	 * it: the model reads the new message at its next step. Not while the turn
	 * waits on the user (a permission or question).
	 */
	canSteer(): boolean {
		return this.provider.canSteer();
	}

	/** Conversations a reopened conversation mentioned earlier, so the model may still read them. */
	rememberMentionedConversations(mentions: Iterable<{ id: string; title: string }>): void {
		for (const m of mentions) if (m.id) this.mentionedConversations.set(m.id, m.title);
	}

	/**
	 * Starts a new conversation. What the old one decided and read is
	 * forgotten at once, before the CLI's new session exists, and a `run`
	 * started meanwhile waits for it, so callers may fire and forget.
	 */
	resetSession(): Promise<void> {
		this.cancel();
		this.mutationGate?.forgetDecisions();
		this.contextCompiler.reset();
		this.reads.clear();
		this.mentionedConversations.clear();
		const reset = this.provider.resetSession();
		const pending = reset.catch(() => undefined);
		this.pendingReset = pending;
		void pending.then(() => {
			if (this.pendingReset === pending) this.pendingReset = null;
		});
		return reset;
	}

	/**
	 * Continues in a new session that keeps `turns` from the parent conversation.
	 * The CLI forks the session itself, keeping the turns' full history (tool
	 * results included), when `whole` (the turns are the entire open
	 * conversation) or `afterMessageId` (the last kept turn's `messageId`) says
	 * where; otherwise, or when it cannot, a fresh session is seeded with the
	 * turns' text. Returns whether the CLI forked it.
	 */
	async forkSession(
		turns: ForkedTurn[],
		options: { whole?: boolean; afterMessageId?: string } = {},
	): Promise<boolean> {
		this.cancel();
		this.mutationGate?.forgetDecisions();
		this.reads.clear();
		// The fork has the same history, so what the compiler already sent still holds.
		if (options.whole && (await this.provider.forkCurrentSession())) return true;
		if (
			options.afterMessageId &&
			(await this.provider.forkCurrentSession({ afterMessageId: options.afterMessageId }))
		) {
			// Context the dropped turns sent is gone from the history: send it again.
			this.contextCompiler.reset();
			return true;
		}
		await this.provider.resetSession();
		this.contextCompiler.seedForkedHistory(turns);
		return false;
	}

	async listSessions(): Promise<AcpSessionSummary[]> {
		return this.provider.listSessions();
	}

	/**
	 * Continues a stored session. Returns its history with Antidian's injected
	 * context blocks removed from user messages, ready for display.
	 */
	async loadSession(sessionId: string): Promise<ReplayedMessage[]> {
		this.cancel();
		this.mutationGate?.forgetDecisions();
		this.reads.clear();
		this.mentionedConversations.clear();
		this.contextCompiler.reset();
		const replayed = await this.provider.loadSession(sessionId);
		const messages = replayed
			.map((m) =>
				m.role === 'user' ? { ...m, text: stripCompiledContext(m.text) } : m,
			)
			.filter(
				(m) => m.text.trim().length > 0 || (m.events?.length ?? 0) > 0,
			);
		const last = messages[messages.length - 1];
		if (last?.role === 'user' && isCompactCommand(last.text)) {
			messages.push({ role: 'agent', text: COMPACTED_REPLY, events: [] });
		}
		return messages;
	}

	async run(
		userMessage: string,
		context?: ActiveContext,
		history: Message[] = [],
		onStep?: (event: AgentStepEvent) => void,
		media?: MediaInput[],
		beforeTool?: () => Promise<void>,
		permissionMode: HarnessPermissionMode = 'ask',
		requestApproval?: ApprovalHandler,
		signal?: AbortSignal,
		requestElicitation?: ElicitationHandler,
		requestPermission?: ToolPermissionHandler,
		turnOptions: AgentTurnOptions = {},
	): Promise<AgentRunResult> {
		if (this.pendingReset) await this.pendingReset;
		const rawContextUsed: ContextReference[] = [];
		const reads = this.reads;
		const currentMode = () => turnOptions.getPermissionMode?.() ?? permissionMode;
		for (const mention of context?.mentionedConversations ?? []) {
			if (mention.id) this.mentionedConversations.set(mention.id, mention.title);
		}
		const mentionedConversations = this.mentionedConversations;
		const activeTurnChangeSet = this.stagingManager?.startTurn();

		const turnController = new AbortController();
		this.activeTurnController = turnController;
		const onExternalAbort = () => turnController.abort();
		if (signal) {
			if (signal.aborted) {
				turnController.abort();
			} else {
				signal.addEventListener('abort', onExternalAbort, { once: true });
			}
		}

		const compiled = await this.contextCompiler.compile(
			userMessage,
			context,
			permissionMode,
		);
		rawContextUsed.push(...compiled.contextRefs);
		// Ask-mode decisions made after the last turn ended reach the model here.
		const reviewNotes =
			isCompactCommand(userMessage) || isUsageCommand(userMessage)
				? undefined
				: this.mutationGate?.takeReviewNotes({ includeAwaiting: true });
		const turnContextText =
			[compiled.context, describeAttachments(media), reviewNotes].filter(Boolean).join('\n\n') || undefined;

		const currentMessages: Message[] = [
			...history,
			{
				role: 'user',
				text: userMessage,
				media,
			},
		];

		if (turnController.signal.aborted) {
			if (this.activeTurnController === turnController) {
				this.activeTurnController = null;
			}
			signal?.removeEventListener('abort', onExternalAbort);
			onStep?.({ type: 'cancelled' });
			return {
				answer: '',
				cancelled: true,
				updatedHistory: currentMessages,
				contextUsed: this.deduplicateContext(rawContextUsed),
			};
		}

		onStep?.({ type: 'context_sent', text: turnContextText });
		onStep?.({ type: 'thinking' });
		onStep?.({ type: 'answer_start' });

		/** Arguments of agy's built-in tool calls by id, for the context inspector. */
		const builtinArgs = new Map<string, Record<string, unknown>>();
		const mcpServer = this.provider.getMcpToolServer();
		const toolContext: ToolContext = {
			context,
			get permissionMode() {
				return currentMode();
			},
			signal: turnController.signal,
			recordContext: (ref: ContextReference) => {
				rawContextUsed.push(ref);
			},
			recordReadMtime: (path: string, mtime: number, whole = false) => reads.record(path, mtime, whole),
			getReadMtime: (path: string) => reads.mtime(path),
			canReadConversation: (id: string) => mentionedConversations.get(id),
			// In Plan mode the call never gets this far (see `McpToolServer`).
			reviewMutation: this.mutationGate
				? (call) =>
						this.mutationGate!.review(call, {
							get mode() {
								return currentMode() === 'auto' ? 'auto' : 'ask';
							},
							requestApproval,
							turnStartedAt: turnOptions.startedAt,
							get confirmRisky() {
								return turnOptions.confirmRiskyInAuto !== false;
							},
							recordReadMtime: (path, mtime, whole = false) => reads.record(path, mtime, whole),
							getReadMtime: (path) => reads.mtime(path),
							getWholeReadMtime: (path) => reads.wholeMtime(path),
							// The tool already returned a pending result; update its row.
							onDecided: (callId, toolOutput) =>
								onStep?.({ type: 'tool_end', toolName: call.toolName, toolOutput, callId }),
						})
				: undefined,
			takeReviewNotes: () => this.mutationGate?.takeReviewNotes(),
		};
		mcpServer?.setTurnContext(
			toolContext,
			{
				onToolStart: ({ callId, toolName, toolArgs }) => {
					if (toolName === 'update_focus') {
						const focus = parseFocusText(toolArgs);
						if (focus) onStep?.({ type: 'focus_update', focus });
						return;
					}
					void beforeTool?.();
					onStep?.({ type: 'tool_start', toolName, toolArgs, callId });
				},
				onToolEnd: ({ callId, toolName, toolArgs, toolOutput, sentText, sentFiles }) => {
					if (toolName === 'update_focus') return;
					onStep?.({ type: 'tool_end', toolName, toolOutput, callId });
					if (sentText !== undefined) {
						onStep?.({
							type: 'tool_result_sent',
							result: {
								callId,
								toolName,
								source: 'vault',
								args: toolArgs,
								text: sentText,
								files: sentFiles ?? [],
							},
						});
					}
				},
			},
		);

		try {
			const result = await this.provider.runTurn(
				userMessage,
				media,
				{
					onThoughtDelta: (text) =>
						onStep?.({ type: 'thought_delta', text }),
					onAnswerDelta: (text) =>
						onStep?.({ type: 'answer_delta', text }),
					onToolStart: (toolName, toolArgs, callId) => {
						if (callId) builtinArgs.set(callId, toolArgs);
						void beforeTool?.();
						onStep?.({
							type: 'tool_start',
							toolName,
							toolArgs,
							callId: callId ? `acp-${callId}` : undefined,
						});
					},
					onToolEnd: (toolName, toolOutput, callId) => {
						onStep?.({
							type: 'tool_end',
							toolName,
							toolOutput,
							callId: callId ? `acp-${callId}` : undefined,
						});
						const args = callId ? builtinArgs.get(callId) : undefined;
						// agy's call_mcp_tool to the vault server: the vault tool's own
						// result is already recorded, exactly as sent.
						if (toolName === 'call_mcp_tool' && isVaultMcpServer(args)) return;
						onStep?.({
							type: 'tool_result_sent',
							result: {
								callId: callId ? `acp-${callId}` : undefined,
								toolName,
								source: 'builtin',
								...(args ? { args } : {}),
								text: builtinResultText(toolOutput),
								files: [],
							},
						});
					},
					onElicitation: requestElicitation,
					onPermissionRequest: requestPermission,
					onPlanUpdate: (steps) =>
						onStep?.({ type: 'plan_update', steps }),
					onFocusUpdate: (focus) =>
						onStep?.({ type: 'focus_update', focus }),
				},
				turnController.signal,
				turnContextText,
			);

			const contextUsed = this.deduplicateContext(rawContextUsed);
			const finalChangeSet =
				activeTurnChangeSet && activeTurnChangeSet.operations.length > 0
					? activeTurnChangeSet
					: undefined;

			const usage = result.usage
				? {
						promptTokens: result.usage.promptTokens ?? 0,
						candidatesTokens: result.usage.candidatesTokens ?? 0,
						totalTokens:
							result.usage.totalTokens ??
							(result.usage.promptTokens ?? 0) +
								(result.usage.candidatesTokens ?? 0),
						cachedReadTokens: result.usage.cachedReadTokens ?? 0,
						cachedWriteTokens: result.usage.cachedWriteTokens ?? 0,
						thoughtTokens: result.usage.thoughtTokens ?? 0,
					}
				: undefined;

			if (result.stopReason === 'cancelled' || turnController.signal.aborted) {
				onStep?.({ type: 'cancelled' });
				if (result.answer) {
					currentMessages.push({
						role: 'assistant',
						text: result.answer,
					});
				}
				return {
					answer: result.answer,
					cancelled: true,
					updatedHistory: currentMessages,
					contextUsed,
					changeSet: finalChangeSet,
					usage,
					...(result.messageId ? { messageId: result.messageId } : {}),
				};
			}

			if (result.stopReason === 'steered') {
				// The turn goes on under the newer message; this one ends where it was.
				onStep?.({ type: 'answer', text: result.answer, contextUsed, changeSet: finalChangeSet });
				if (result.answer) currentMessages.push({ role: 'assistant', text: result.answer });
				return {
					answer: result.answer,
					steered: true,
					updatedHistory: currentMessages,
					contextUsed,
					changeSet: finalChangeSet,
					usage,
					...(result.messageId ? { messageId: result.messageId } : {}),
				};
			}

			onStep?.({
				type: 'answer',
				text: result.answer,
				contextUsed,
				changeSet: finalChangeSet,
			});

			currentMessages.push({
				role: 'assistant',
				// A turn agy ended on a refusal may have no text: keep why.
				text: result.answer || blockedToolsReply(result.blockedTools) || '',
			});

			return {
				answer: result.answer,
				updatedHistory: currentMessages,
				contextUsed,
				changeSet: finalChangeSet,
				usage,
				...(result.blockedTools ? { blockedTools: result.blockedTools } : {}),
				...(result.messageId ? { messageId: result.messageId } : {}),
			};
		} catch (err) {
			if (turnController.signal.aborted) {
				onStep?.({ type: 'cancelled' });
				return {
					answer: '',
					cancelled: true,
					updatedHistory: currentMessages,
					contextUsed: this.deduplicateContext(rawContextUsed),
				};
			}
			const errMsg = err instanceof Error ? err.message : String(err);
			onStep?.({ type: 'error', message: errMsg });
			return {
				answer: `Error communicating with Antigravity CLI: ${errMsg}`,
				updatedHistory: currentMessages,
				contextUsed: this.deduplicateContext(rawContextUsed),
			};
		} finally {
			if (this.activeTurnController === turnController) {
				this.activeTurnController = null;
			}
			signal?.removeEventListener('abort', onExternalAbort);
			mcpServer?.clearTurnContext(toolContext);
		}
	}

	private deduplicateContext(
		refs: ContextReference[],
	): ContextReference[] {
		const seen = new Set<string>();
		const result: ContextReference[] = [];

		for (const ref of refs) {
			// The editor selection is its own reference, not a duplicate of the note.
			const kind = ref.reason === 'Selection' ? '#selection' : '';
			const key = `${ref.path}#${ref.heading ?? ''}${kind}`;
			if (!seen.has(key)) {
				seen.add(key);
				result.push(ref);
			}
		}

		return result;
	}
}
