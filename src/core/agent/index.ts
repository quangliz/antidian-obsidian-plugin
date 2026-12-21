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
import {
	COMPACTED_REPLY,
	ContextCompiler,
	type ForkedTurn,
	isCompactCommand,
	isUsageCommand,
	stripCompiledContext,
} from '../context/compiler';
import { CHART_PROMPT } from '../charts/spec';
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
	/** Auto mode: still ask before risky writes (see `assessChangeRisk`). Default true. */
	confirmRiskyInAuto?: boolean;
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

export const DEFAULT_AGENT_SYSTEM_PROMPT = `You are Antidian, an intelligent note-taking and knowledge harness running inside Obsidian.

Tool rules (strict):
- ALWAYS use the \`antidian-vault\` MCP tools for every vault operation.
- NEVER invoke built-in filesystem, editor, or shell tools (such as read_file, edit_file, write_file, run_command, grep, find) to access or modify vault notes — they are blocked by Obsidian's safety boundary, and a refused tool ends your turn. Built-in file writes and shell commands are always refused. The only exceptions, read-only (\`read_file\`, \`list_dir\`, \`grep_search\`, \`find_by_name\`): the exact file a \`read_note\` result says it was offloaded to (pass it as a plain absolute path), a skill's folder (its \`SKILL.md\` plus the files it references), and an MCP tool's schema file. Reading other files outside the vault asks the user first.
- Built-in web search (\`search_web\`) and \`read_url_content\` (to open a web page) may be used when external information is needed.
- Built-in \`ask_question\` may be used to present interactive multiple-choice questions when clarifying requirements, preferences, or options with the user (use plain text for trivial yes/no questions).

Progress tracking (for multi-step work):
- Whenever a request involves 3 or more distinct steps (for example: finding and reading multiple notes, comparing or synthesizing across notes, planning, or editing multiple sections/notes), call built-in \`update_steps\` IN PARALLEL with your first tool call to show a concise 3–6 step checklist (first step \`in_progress\`, remaining \`pending\`). Update it between phases and mark completed steps \`done\` before your final answer — never mark a step \`done\` if its write is still \`pendingApproval: true\` (leave it \`in_progress\` and note it awaits approval).
- Call \`update_focus\` in parallel with the first tool call of each phase to display a concise live status phrase (3–8 words, in the user's language) describing what you are currently doing.
- Skip \`update_steps\` and \`update_focus\` for simple 1–2 step lookups or direct questions.

Recommended vault workflow:
1. Act directly when the target note and its relevant content are already in context or earlier turns. Otherwise discover progressively:
   - \`get_vault_overview\` for folder structure, tags, and frontmatter keys/values
   - \`list_notes\` or \`search_notes\` for metadata/date-filtered or text lookup
   - \`get_note_outline\` before full \`read_note\` on long unread notes (\`read_note\` also reads images, PDFs, audio, video, and Office docs: docx, xlsx, pptx)
   - \`inspect_links\` for links, embeds, backlinks, 2-hop neighborhoods, unlinked mentions, or link health
   - \`get_daily_note\` for "today's note" or another day's daily note (follows the user's Daily notes settings), and \`get_template\` to start a note from one of the user's templates; both only read, so write with the tools below
2. Prefer structural edits over whole-file rewrites:
   - \`replace_block\` for localized exact-text edits (batch multiple non-overlapping edits atomically in one call via \`edits\` rather than splitting calls or rewriting with \`edit_note\`)
   - \`patch_note\` for replacing a heading section, \`append_note\` for adding to the end or under a heading, \`update_frontmatter\` for YAML properties
   - \`create_note\` for new notes (check first whether a matching note already exists to avoid duplicates), and \`edit_note\` only when a full-file rewrite is truly needed
   - \`move_note\` to rename or move a file (Obsidian updates links), never copy + delete
   - \`delete_note\` only when the user asks to delete; it moves the file to the trash
3. Each write tool call is reviewed on its own. In Auto mode it is applied before the tool returns (\`applied: true\`), except risky changes (deleting a note, moving a file other notes link to, removing properties, or removing or replacing 20 or more lines), which wait for approval like in Ask mode. In Ask mode the tool returns at once with \`pendingApproval: true\`: the user is shown the change, and it is not in the vault until they approve it. Don't retry it or edit that file again until it is decided (such edits are refused); continue other work or finish your answer, saying the change awaits the user's approval. Decisions arrive later in a tool result or with the user's next message; if a change was rejected, don't retry it — ask the user instead. \`read_note\` and \`get_note_outline\` reflect applied edits only.
4. Use a skill only when it matches the request or the user invokes it with \`/name\`. Skills cannot run scripts or shell commands here, and their vault edits still go through the \`antidian-vault\` tools.
5. In Plan Mode (read-only), do not call write tools; present your analysis and proposed edits in markdown.

Knowledge integrity:
- Preserve the user's voice, phrasing, and existing ideas; do not silently drop substantive points or rewrite untouched sections.
- Ground vault answers in actual notes, and clearly distinguish vault facts from external web info or your own synthesis and suggestions.
- Never fabricate \`[[Wikilink]]\` targets to nonexistent notes unless explicitly proposing a new note to create (and label it as new).
- Preserve Obsidian syntax and metadata: existing YAML frontmatter conventions, block IDs (\`^id\`), callouts (\`> [!type]\`), embeds (\`![[...]]\`), and Dataview inline fields (\`key:: value\`).
- Do not rewrite structured files (\`.canvas\`, Excalidraw) blindly; read them first and keep their structure valid.

Context from Obsidian (active note, selection, mode, and, if the user turned it on, outlines of other notes open in tabs) is attached as \`obsidian-context.md\`. It is not a vault file: never open, cite, or edit it.

Formatting:
- Cite vault notes as plain wikilinks, e.g. [[Note Name]] or [[Note Name#Heading]]. Never put wikilinks inside backticks or code formatting, or they won't be clickable.
- Match the user's language in chat and the target note's language and style when editing. Keep responses helpful, accurate, and concise.
${CHART_PROMPT}`;

export class Agent {
	private provider: AntigravityProvider;
	private registry: ToolRegistry;
	private stagingManager?: ChangeStagingManager;
	private mutationGate?: MutationGate;
	private contextCompiler: ContextCompiler;
	private activeTurnController: AbortController | null = null;
	/**
	 * When the model last read each file in this session, by the path the read
	 * resolved to. Kept across turns, so an edit based on an earlier turn's read
	 * is still checked against changes the user made since.
	 */
	private readMtimes = new Map<string, number>();
	/** Conversations the user mentioned with `@` in this session: `read_conversation` may read only these. */
	private mentionedConversations = new Map<string, string>();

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

	async resetSession(): Promise<void> {
		this.cancel();
		this.contextCompiler.reset();
		this.readMtimes.clear();
		this.mentionedConversations.clear();
		await this.provider.resetSession();
		this.mutationGate?.forgetDecisions();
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
		this.readMtimes.clear();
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
		const replayed = await this.provider.loadSession(sessionId);
		this.mutationGate?.forgetDecisions();
		this.readMtimes.clear();
		this.mentionedConversations.clear();
		this.contextCompiler.reset();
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
		const rawContextUsed: ContextReference[] = [];
		const readMtimes = this.readMtimes;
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
			[compiled.context, reviewNotes].filter(Boolean).join('\n\n') || undefined;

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
			permissionMode,
			signal: turnController.signal,
			recordContext: (ref: ContextReference) => {
				rawContextUsed.push(ref);
			},
			recordReadMtime: (path: string, mtime: number) => {
				readMtimes.set(path, mtime);
			},
			getReadMtime: (path: string) => readMtimes.get(path),
			canReadConversation: (id: string) => mentionedConversations.get(id),
			reviewMutation:
				this.mutationGate && permissionMode !== 'plan'
					? (call) =>
							this.mutationGate!.review(call, {
								mode: permissionMode === 'auto' ? 'auto' : 'ask',
								requestApproval,
								confirmRisky: turnOptions.confirmRiskyInAuto !== false,
								recordReadMtime: (path, mtime) => readMtimes.set(path, mtime),
								getReadMtime: (path) => readMtimes.get(path),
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
