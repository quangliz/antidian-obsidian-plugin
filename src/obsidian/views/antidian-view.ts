import {
	HoverParent,
	HoverPopover,
	ItemView,
	MarkdownRenderer,
	Notice,
	TFile,
	WorkspaceLeaf,
	setIcon,
	setTooltip,
} from 'obsidian';
import type AntidianPlugin from '../../main';
import type { PermissionMode } from '../../settings';
import {
	ActiveContext,
	ContextService,
} from '../../core/types/context';
import {
	TurnQueueManager,
	type QueuedTurnPayload,
} from '../../core/context/turn-queue';
import { Agent, AgentStepEvent } from '../../core/agent';
import { Message, MediaInput } from '../../core/types/model';
import { ChangeSetValidator, type ApprovalDecision } from '../../core/transactions';
import {
	canRevealInlineInEditor,
	orderPendingReviews,
	pickNextPendingReview,
	type PendingReviewItem,
} from '../../core/transactions/pending-review';
import { ChangeHistoryModal } from './change-history-modal';
import { confirmAction } from './confirm-action';
import type { ConversationNoteInput } from '../../core/sessions/export';
import { saveConversationNote } from '../conversation-note';
import { createNoteFromResponse, insertTextIntoActiveNote } from '../response-actions';
import {
	formatTokens,
	AcpSessionSummary,
	ReplayedAgentEvent,
	ReplayedMessage,
} from '../../core/models/antigravity-acp';
import { ModelMenuController } from './model-menu-view';
import { SessionMenuController } from './session-menu-view';
import { StreamRenderLoop } from './stream-render-loop';
import { ScrollAnchor, type ScrollMetrics } from './scroll-anchor';
import { nextPermissionMode } from './mode-cycle';
import {
	detectSentChips,
	parseUserMessage,
	selectionChipLabel,
	slashCommandPrompt,
	type SentSelection,
} from './user-message-format';
import { segmentPrompt, type PromptChip } from './prompt-chips';
import logoUrl from '../../../assets/logo-hero.png';
import { formatForkedTitle, UNTITLED_SESSION } from './session-format';
import {
	mergeStoredTraces,
	storedTurnsToReplayedMessages,
} from '../../core/sessions/trace';
import {
	deleteAgySessionData,
	forkedTurnsToReplayedMessages,
	loadAgyTranscriptTurns,
} from '../../core/sessions/transcript';
import type { StoredTurnTrace } from '../../core/types/sessions';
import { PromptBarView, type SelectionSnippet } from './prompt-bar-view';
import { ResponseQuotePopover } from './response-quote-popover';
import { SignInView } from './sign-in-view';
import { ElicitationCardView } from './elicitation-card-view';
import { PermissionCardView } from './permission-card-view';
import { PendingChangesBarView } from './pending-changes-bar-view';
import {
	blockedContinuePrompt,
	blockedToolsReply,
	describeBlockedTools,
} from '../../core/models/tool-permissions';
import type { BlockedTool } from '../../core/types/permissions';
import { ThinkingStateView } from './thinking-state-view';
import {
	enhanceCodeBlocks,
	linkifyCodeWikilinks,
	markTableWrappers,
	registerInternalLinkHandlers,
} from './note-link';
import { escapeWikilinkPipesInTables } from '../../core/sessions/title';
import {
	formatZenToolLabel,
	type ZenActivityPhase,
} from '../../core/zen/activity';
import {
	type ZenModeSlots,
	type ZenModeSource,
	type ZenPresentation,
	type ZenScrollSnapshot,
} from './zen-mode';
import { ANTIDIAN_ICON } from '../icon';

export const ANTIDIAN_VIEW_TYPE = 'antidian-sidebar';

/** User messages taller than this many lines auto-collapse with a toggle. */
const USER_MESSAGE_MAX_LINES = 5;

interface RenderedTurn {
	userGroupEl: HTMLElement;
	agentEl?: HTMLElement;
	userText: string;
	agentText?: string;
	historyStartIndex: number;
	thinkingState?: ThinkingStateView;
}

export class AntidianView extends ItemView implements HoverParent, ZenModeSource {
	hoverPopover: HoverPopover | null = null;
	private plugin: AntidianPlugin;
	private contextService: ContextService;
	private agent: Agent;
	private validator?: ChangeSetValidator;
	private unsubscribeContext: (() => void) | null = null;
	private unsubscribeSessionInfo: (() => void) | null = null;
	private unsubscribeConnection: (() => void) | null = null;
	private signInView: SignInView | null = null;
	private modelMenuController: ModelMenuController;
	private sessionMenu: SessionMenuController | null = null;
	private sessionSearchBtnEl: HTMLElement | null = null;
	private sessionTitleEl: HTMLElement | null = null;
	/** Session being loaded; its title is shown until the CLI confirms the switch. */
	private loadingSession: AcpSessionSummary | null = null;
	/** Title of a resumed session, kept until the CLI reports one of its own. */
	private resumedTitle: string | null = null;
	private promptBar!: PromptBarView;
	private responseQuotePopover: ResponseQuotePopover | null = null;
	/** Docked interactive question/poll card shown above the prompt bar. */
	private elicitationCard: ElicitationCardView | null = null;
	/** Docked card asking whether a tool call may run. */
	private permissionCard: PermissionCardView | null = null;
	/** Docked bar showing pending Ask-mode writes across turns. */
	private pendingChangesBar: PendingChangesBarView | null = null;
	/** Last pending change jumped to, for cycling next/prev. */
	private lastReviewedCallId: string | null = null;
	/** Trace of the current/last turn; holds any pending write approvals. */
	private activeThinking: ThinkingStateView | null = null;
	private renderedTurns: RenderedTurn[] = [];
	/** Pending fork parent info, saved once the new forked ACP session gets an ID. */
	private pendingForkParent: {
		parentId: string;
		title?: string;
		parentTurnCount: number;
	} | null = null;

	private rootEl: HTMLElement | null = null;
	private heroTitleEl: HTMLElement | null = null;
	private topNavEl: HTMLElement | null = null;
	private centerContainerEl: HTMLElement | null = null;
	private messagesEl: HTMLElement | null = null;
	private jumpToLatestBtnEl: HTMLButtonElement | null = null;
	private scrollAnchor = new ScrollAnchor();
	private messagesResizeObserver: ResizeObserver | null = null;

	private history: Message[] = [];
	private isRunning = false;
	private turnToken = 0;
	private turnQueue = new TurnQueueManager();
	private activeTurnSteerHook: ((steeredText: string) => Promise<void>) | null = null;
	private autoTitleTimer: number | null = null;
	private zenPresentationListeners = new Set<() => void>();
	private zenActivityListeners = new Set<() => void>();
	private unregisterZen: (() => void) | null = null;
	private zenSearchTriggerEl: HTMLElement | null = null;
	private activeFocusText = '';
	private activeHasInteraction = false;
	private activeLastError = false;
	private activeZenPhase: ZenActivityPhase | undefined;
	private lastTurnDurationMs: number | undefined;
	private activeJustCompleted = false;
	private justCompletedTimer: number | null = null;
	private zenPresentation: ZenPresentation | null = null;

	// Live session usage tracking
	private sessionPromptTokens = 0;
	private sessionCandidateTokens = 0;
	private sessionTotalTokens = 0;
	private sessionCachedReadTokens = 0;
	private sessionThoughtTokens = 0;
	private lastTurnPromptTokens = 0;

	constructor(leaf: WorkspaceLeaf, plugin: AntidianPlugin) {
		super(leaf);
		this.plugin = plugin;
		this.contextService = plugin.workspaceAdapter;
		this.agent = plugin.agent;
		this.validator = plugin.validator;

		this.modelMenuController = new ModelMenuController({
			getModelConfig: () =>
				this.plugin.antigravityProvider.getModelConfig(),
			onSelectModel: (model) => this.selectModel(model),
			onSelectThoughtLevel: (level) => this.selectThoughtLevel(level),
			getAccountTier: () =>
				this.plugin.antigravityProvider.getAccountTier(),
			getCachedUserQuota: () =>
				this.plugin.antigravityProvider.getCachedUserQuota(),
			fetchUserQuota: () =>
				this.plugin.antigravityProvider.fetchUserQuota(),
			getContextUsage: () =>
				this.plugin.antigravityProvider.getContextUsage(),
			getSessionStats: () => ({
				promptTokens: this.sessionPromptTokens,
				candidateTokens: this.sessionCandidateTokens,
				totalTokens: this.sessionTotalTokens,
				cachedReadTokens: this.sessionCachedReadTokens,
				thoughtTokens: this.sessionThoughtTokens,
			}),
		});
	}

	getViewType(): string {
		return ANTIDIAN_VIEW_TYPE;
	}

	getDisplayText(): string {
		return 'Antidian';
	}

	getIcon(): string {
		return ANTIDIAN_ICON;
	}

	/** Runs a slash command or skill now, unless an answer is still coming. */
	public async runSlashCommand(name: string, selection?: SelectionSnippet): Promise<void> {
		if (this.isRunning) {
			new Notice(`Wait for the current answer to finish, then run /${name}.`);
			return;
		}
		const { text, chips } = slashCommandPrompt(name, selection);
		await this.handleSend(text, [], chips);
	}

	public addSelectionToPrompt(snippet: SelectionSnippet): void {
		this.promptBar?.addSelection(snippet);
	}

	public async addFilesToPrompt(files: TFile[]): Promise<void> {
		await this.promptBar?.addVaultFiles(files);
	}

	/** Focuses the prompt composer, unless the sign-in screen is currently shown. */
	public focusPrompt(): void {
		if (
			!this.rootEl ||
			(this.rootEl.hasClass('is-empty-session') &&
				this.rootEl.hasClass('needs-sign-in'))
		) {
			return;
		}
		this.promptBar?.focus();
	}

	/** Opens the conversation drawer with search focused. */
	public openSessionSearch(): void {
		if (!this.sessionMenu) return;
		const trigger = this.zenSearchTriggerEl ?? this.sessionSearchBtnEl;
		if (!trigger) return;
		this.modelMenuController.closeMenu();
		this.sessionMenu.openSearch(trigger);
	}

	/** Cycles permission mode (Ask → Plan → Auto → Ask). */
	public cyclePermissionMode(): PermissionMode {
		if (this.promptBar) {
			return this.promptBar.cyclePermissionMode();
		}
		const next = nextPermissionMode(this.plugin.settings.permissionMode);
		this.plugin.settings.permissionMode = next;
		void this.plugin.saveSettings();
		return next;
	}

	/** Toggles active note inclusion in turn context. */
	public toggleActiveNoteContext(): boolean | null {
		const included = this.promptBar?.toggleActiveNoteContext() ?? null;
		if (included === null) {
			new Notice('No active note to toggle.');
		} else {
			new Notice(
				included
					? 'Active note included in context.'
					: 'Active note excluded from context.',
			);
		}
		return included;
	}

	async onOpen(): Promise<void> {
		this.rootEl = this.contentEl;
		this.rootEl.empty();
		this.rootEl.addClass('antidian-sidebar-container');
		this.rootEl.addClass('is-empty-session');

		this.renderTopNav();
		this.renderMessagesContainer();
		this.renderInputCard();

		this.unsubscribeSessionInfo =
			this.plugin.antigravityProvider.onSessionInfoChange(() => {
				this.recordPendingForkIfReady();
				this.updateSessionTitle();
				this.updateModelChoice();
			});

		this.unsubscribeConnection =
			this.plugin.antigravityProvider.onConnectionChange(() =>
				this.updateSignIn(),
			);
		this.updateSignIn();

		this.unsubscribeContext = this.contextService.onContextChange(
			(context) => {
				this.updateContextNav(context);
			},
		);

		this.registerDomEvent(document, 'click', (evt: MouseEvent) => {
			const target = evt.target as HTMLElement;
			if (
				this.modelMenuController.isOpen() &&
				!target.closest('.antidian-promptbar-model-pill') &&
				!target.closest('.antidian-usage-popup') &&
				// The "View usage" menu item click that opened the panel bubbles here.
				!target.closest('.menu')
			) {
				this.modelMenuController.closeMenu();
			}
			if (
				this.sessionMenu?.isOpen() &&
				!target.closest('.antidian-session-drawer-panel') &&
				!target.closest('.antidian-session-trigger') &&
				!target.closest('.antidian-zen-action-btn') &&
				!target.closest('.menu')
			) {
				this.sessionMenu.close();
			}
		});

		this.registerDomEvent(this.rootEl, 'keydown', (evt: KeyboardEvent) => {
			if (evt.key === 'Escape' && this.isRunning && !evt.defaultPrevented) {
				evt.preventDefault();
				this.handleCancel();
			}
		});

		this.unregisterZen = this.plugin.zenModeController?.register(this) ?? null;

		void this.connect();
	}

	async onClose(): Promise<void> {
		// Restore any nodes moved to Zen Mode before emptying the sidebar DOM.
		this.unregisterZen?.();
		this.unregisterZen = null;
		this.zenPresentation = null;
		this.zenPresentationListeners.clear();
		this.zenActivityListeners.clear();
		// Cancel any active run and pending write approvals so nothing hangs after close.
		this.clearAutoTitleTimer();
		this.clearZenCompletionState();
		this.turnToken++;
		this.elicitationCard?.cancel();
		this.permissionCard?.cancel();
		this.handleCancel();
		this.rejectAllPendingApprovals();
		this.pendingChangesBar?.clear();
		this.lastReviewedCallId = null;
		if (this.unsubscribeContext) {
			this.unsubscribeContext();
			this.unsubscribeContext = null;
		}
		this.unsubscribeSessionInfo?.();
		this.unsubscribeSessionInfo = null;
		this.unsubscribeConnection?.();
		this.unsubscribeConnection = null;
		this.sessionMenu?.close();
		this.sessionSearchBtnEl = null;
		this.messagesResizeObserver?.disconnect();
		this.messagesResizeObserver = null;
		this.scrollAnchor.reset();
		this.jumpToLatestBtnEl = null;
		this.responseQuotePopover?.destroy();
		this.responseQuotePopover = null;
		this.promptBar?.destroy();
		this.modelMenuController.closeMenu();
		this.contentEl.empty();
	}

	private async listVisibleSessions(): Promise<AcpSessionSummary[]> {
		const deleted = new Set(this.plugin.settings.deletedSessions ?? []);
		const sessions = await this.agent.listSessions();
		return deleted.size > 0
			? sessions.filter((s) => !deleted.has(s.sessionId))
			: sessions;
	}

	private renderTopNav(): void {
		if (!this.rootEl) return;
		this.topNavEl = this.rootEl.createDiv({ cls: 'antidian-top-nav' });

		const vaultName = this.app.vault.getName() || 'Antidian';
		this.sessionMenu = new SessionMenuController(this.rootEl, {
			getVaultName: () => vaultName,
			listSessions: () => this.listVisibleSessions(),
			getCurrentSessionId: () =>
				this.plugin.antigravityProvider.getSessionId(),
			getSessionForks: () => this.plugin.settings.sessionForks ?? {},
			getSessionTitles: () => this.plugin.settings.sessionTitles ?? {},
			loadDrawerWidth: () => {
				const width = this.plugin.settings.sessionDrawerWidth;
				return typeof width === 'number' && Number.isFinite(width) ? width : null;
			},
			saveDrawerWidth: (width) => {
				this.plugin.settings.sessionDrawerWidth = width ?? undefined;
				void this.plugin.saveSettings();
			},
			getPinnedSessions: () => this.plugin.settings.pinnedSessions ?? [],
			setPinnedSessions: (ids) => {
				this.plugin.settings.pinnedSessions = ids.length > 0 ? ids : undefined;
				void this.plugin.saveSettings();
			},
			getArchivedSessions: () => this.plugin.settings.archivedSessions ?? [],
			setArchivedSessions: (ids) => {
				this.plugin.settings.archivedSessions = ids.length > 0 ? ids : undefined;
				void this.plugin.saveSettings();
			},
			onSelectSession: (session) => void this.switchSession(session),
			onNewSession: () => this.startNewSession(),
			onRenameSession: (sessionId, newTitle) =>
				this.renameSession(sessionId, newTitle),
			onDeleteSession: (sessionId) => void this.deleteSession(sessionId),
		});

		const leftGroup = this.topNavEl.createDiv({ cls: 'antidian-nav-left' });
		const addDrawerButton = (icon: string, tooltip: string, search: boolean) => {
			const btn = leftGroup.createEl('button', {
				cls: 'antidian-nav-btn antidian-session-trigger',
				attr: { 'aria-haspopup': 'dialog', 'aria-expanded': 'false' },
			});
			setIcon(btn, icon);
			setTooltip(btn, tooltip);
			btn.onclick = (e) => {
				e.stopPropagation();
				this.modelMenuController.closeMenu();
				this.sessionMenu?.toggle(btn, { search });
			};
			return btn;
		};
		addDrawerButton('panel-left', `Conversations in ${vaultName}`, false);
		this.sessionSearchBtnEl = addDrawerButton(
			'search',
			'Search conversations',
			true,
		);

		this.sessionTitleEl = this.topNavEl.createSpan({ cls: 'antidian-nav-title' });
		this.updateSessionTitle();

		const rightGroup = this.topNavEl.createDiv({
			cls: 'antidian-nav-right',
		});

		const saveBtn = rightGroup.createEl('button', { cls: 'antidian-nav-btn' });
		setIcon(saveBtn, 'file-down');
		setTooltip(saveBtn, 'Save conversation to note');
		saveBtn.onclick = () => {
			this.sessionMenu?.close();
			void saveConversationNote(this.app, this);
		};

		const historyBtn = rightGroup.createEl('button', { cls: 'antidian-nav-btn' });
		setIcon(historyBtn, 'history');
		setTooltip(historyBtn, 'Agent changes');
		historyBtn.onclick = () => {
			this.sessionMenu?.close();
			new ChangeHistoryModal(this.app, this.plugin.applicator).open();
		};

		const newSessionBtn = rightGroup.createEl('button', {
			cls: 'antidian-nav-btn',
		});
		setIcon(newSessionBtn, 'plus');
		setTooltip(newSessionBtn, 'New conversation');
		newSessionBtn.onclick = () => {
			this.sessionMenu?.close();
			this.startNewSession();
		};
	}

	/** The conversation as a note's content, or null before anything was said. */
	getConversationExport(): { title?: string; input: ConversationNoteInput } | null {
		const turns = this.renderedTurns
			.filter((t) => t.userText.trim() || t.agentText?.trim())
			.map((t) => ({
				userText: t.userText,
				agentText: t.agentText,
				notes: t.thinkingState?.notePaths(),
			}));
		if (turns.length === 0) return null;
		const provider = this.plugin.antigravityProvider;
		const sessionId = provider.getSessionId() ?? undefined;
		const title =
			(sessionId ? this.plugin.settings.sessionTitles?.[sessionId]?.trim() : undefined) ||
			provider.getSessionTitle() ||
			this.resumedTitle ||
			undefined;
		return { title, input: { sessionId, savedAt: new Date(), turns } };
	}

	/** Latest completed assistant response in the open conversation, or null. */
	getLastAgentResponse(): { text: string; prompt: string } | null {
		for (let i = this.renderedTurns.length - 1; i >= 0; i--) {
			const turn = this.renderedTurns[i];
			if (turn?.agentText?.trim()) {
				return { text: turn.agentText, prompt: turn.userText };
			}
		}
		return null;
	}

	private currentDisplayTitle(): string {
		const provider = this.plugin.antigravityProvider;
		const currentId = provider.getSessionId();
		const customTitle = currentId
			? this.plugin.settings.sessionTitles?.[currentId]?.trim()
			: undefined;
		return this.loadingSession
			? (this.plugin.settings.sessionTitles?.[this.loadingSession.sessionId]?.trim() ||
				this.loadingSession.title ||
				UNTITLED_SESSION)
			: (customTitle ??
				provider.getSessionTitle() ??
				this.resumedTitle ??
				(currentId && this.history.length > 0
					? UNTITLED_SESSION
					: 'New chat'));
	}

	private updateSessionTitle(): void {
		if (!this.sessionTitleEl) return;
		const title = this.currentDisplayTitle();
		this.sessionTitleEl.setText(title);
		this.sessionTitleEl.setAttribute('title', title);
		this.sessionTitleEl.toggleClass('is-loading', !!this.loadingSession);
		this.emitZenActivityChanged();
	}

	private renameSession(sessionId: string, newTitle: string): void {
		const trimmed = newTitle.trim();
		if (!trimmed) return;
		const titles = { ...(this.plugin.settings.sessionTitles ?? {}) };
		titles[sessionId] = trimmed;
		this.plugin.settings.sessionTitles = titles;
		void this.plugin.saveData(this.plugin.settings);

		if (this.plugin.antigravityProvider.getSessionId() === sessionId) {
			this.resumedTitle = trimmed;
			this.updateSessionTitle();
		}
	}

	private async deleteSession(sessionId: string): Promise<void> {
		const deleted = new Set(this.plugin.settings.deletedSessions ?? []);
		deleted.add(sessionId);
		this.plugin.settings.deletedSessions = [...deleted];

		if (this.plugin.settings.sessionTitles?.[sessionId]) {
			const titles = { ...this.plugin.settings.sessionTitles };
			delete titles[sessionId];
			this.plugin.settings.sessionTitles = titles;
		}
		if (this.plugin.settings.pinnedSessions?.includes(sessionId)) {
			const pinned = this.plugin.settings.pinnedSessions.filter((id) => id !== sessionId);
			this.plugin.settings.pinnedSessions = pinned.length > 0 ? pinned : undefined;
		}
		if (this.plugin.settings.archivedSessions?.includes(sessionId)) {
			const archived = this.plugin.settings.archivedSessions.filter((id) => id !== sessionId);
			this.plugin.settings.archivedSessions = archived.length > 0 ? archived : undefined;
		}
		if (this.plugin.settings.sessionForks?.[sessionId]) {
			const forks = { ...this.plugin.settings.sessionForks };
			delete forks[sessionId];
			this.plugin.settings.sessionForks = forks;
		}

		await this.plugin.saveData(this.plugin.settings);
		void deleteAgySessionData(sessionId);

		if (this.plugin.antigravityProvider.getSessionId() === sessionId) {
			this.startNewSession();
		}
		new Notice('Conversation deleted.');
	}

	private async switchSession(session: AcpSessionSummary): Promise<void> {
		if (session.sessionId === this.plugin.antigravityProvider.getSessionId()) {
			return;
		}
		if (this.isRunning) {
			new Notice('Stop the current response before switching sessions.');
			return;
		}
		const myToken = ++this.turnToken;
		this.clearAutoTitleTimer();
		this.clearZenCompletionState();
		this.turnQueue.clear();
		this.promptBar?.setQueuedPrompt(null);
		this.promptBar?.resetPromptHistory();
		this.elicitationCard?.cancel();
		this.permissionCard?.cancel();
		this.rejectAllPendingApprovals();
		this.activeThinking = null;
		this.loadingSession = session;
		this.resumedTitle = null;
		this.pendingForkParent = null;
		this.updateSessionTitle();
		this.clearMessages();
		const loadingEl = this.messagesEl?.createDiv({
			cls: 'antidian-session-loading',
			text: 'Loading session…',
		});
		if (this.rootEl) {
			this.rootEl.removeClass('is-empty-session');
			this.rootEl.addClass('has-chat');
		}

		try {
			const [replayed, stored] = await Promise.all([
				this.agent.loadSession(session.sessionId),
				loadAgyTranscriptTurns(session.sessionId).catch(() => []),
			]);
			if (myToken !== this.turnToken) return;
			const childMessages = mergeStoredTraces(replayed, stored);
			const prefixMessages = await this.resolveForkPrefixMessages(
				session.sessionId,
				stored,
			);
			if (myToken !== this.turnToken) return;
			loadingEl?.remove();
			this.history = [];
			this.resetSessionStats();
			const fork = this.plugin.settings.sessionForks?.[session.sessionId];
			const customTitle =
				this.plugin.settings.sessionTitles?.[session.sessionId];
			this.resumedTitle =
				customTitle?.trim() ||
				(fork ? formatForkedTitle(session, fork) : (session.title ?? null));
			await this.renderReplayedHistory([...prefixMessages, ...childMessages], {
				forkDividerAt: prefixMessages.length > 0 ? prefixMessages.length : undefined,
			});
		} catch (err) {
			if (myToken !== this.turnToken) return;
			loadingEl?.remove();
			this.resetEmptyState();
			new Notice(
				`Could not open session: ${err instanceof Error ? err.message : String(err)}`,
			);
		} finally {
			if (myToken === this.turnToken) {
				this.loadingSession = null;
				this.updateSessionTitle();
				this.focusPrompt();
				this.emitZenActivityChanged();
			}
		}
	}

	private async resolveForkPrefixMessages(
		sessionId: string,
		childStored: StoredTurnTrace[],
		visited: Set<string> = new Set(),
	): Promise<ReplayedMessage[]> {
		if (visited.has(sessionId)) return [];
		visited.add(sessionId);

		const fork = this.plugin.settings.sessionForks?.[sessionId];
		const fallbackForkTurns = childStored[0]?.forkedContext;

		if (fork?.parentId) {
			const parentStored = await loadAgyTranscriptTurns(fork.parentId).catch(
				() => [],
			);
			const grandPrefix = await this.resolveForkPrefixMessages(
				fork.parentId,
				parentStored,
				visited,
			);
			const parentMessages = [
				...grandPrefix,
				...storedTurnsToReplayedMessages(parentStored),
			];
			if (parentMessages.length > 0) {
				const turnLimit = fork.parentTurnCount ?? fallbackForkTurns?.length;
				if (turnLimit !== undefined && turnLimit > 0) {
					let userTurns = 0;
					const sliced: ReplayedMessage[] = [];
					for (const msg of parentMessages) {
						if (msg.role === 'user') {
							if (userTurns >= turnLimit) break;
							userTurns++;
						}
						sliced.push(msg);
					}
					return sliced;
				}
				return parentMessages;
			}
		}

		if (fallbackForkTurns && fallbackForkTurns.length > 0) {
			return forkedTurnsToReplayedMessages(fallbackForkTurns);
		}
		return [];
	}

	private async renderReplayedHistory(
		messages: ReplayedMessage[],
		options?: { forkDividerAt?: number },
	): Promise<void> {
		if (!this.messagesEl) return;
		if (messages.length === 0) {
			this.resetEmptyState();
			return;
		}
		this.renderedTurns = [];
		for (let i = 0; i < messages.length; i++) {
			if (options?.forkDividerAt !== undefined && i === options.forkDividerAt) {
				const divider = this.messagesEl.createDiv({
					cls: 'antidian-fork-divider',
				});
				const icon = divider.createSpan({ cls: 'antidian-fork-divider-icon' });
				setIcon(icon, 'git-fork');
				divider.createSpan({ text: 'Forked into new conversation' });
			}
			const message = messages[i]!;
			if (message.role === 'user') {
				const turn: RenderedTurn = {
					userGroupEl: this.messagesEl.createDiv({
						cls: 'antidian-message-user-group is-replayed',
					}),
					userText: message.text,
					historyStartIndex: this.history.length,
				};
				const userMsg = turn.userGroupEl.createDiv({
					cls: 'antidian-message antidian-message-user is-replayed',
				});
				this.renderUserMedia(userMsg, message.media ?? []);
				if (message.text) {
					this.renderUserMessageBody(userMsg, message.text);
				}
				this.renderUserMetaRow(turn.userGroupEl, {
					text: message.text,
					timestamp: message.timestamp,
					onUndo: () => void this.undoFromTurn(turn),
				});
				this.renderedTurns.push(turn);
			} else {
				const agentMsg = this.messagesEl.createDiv({
					cls: 'antidian-message antidian-message-agent is-replayed',
				});
				const lastTurn = this.renderedTurns[this.renderedTurns.length - 1];
				if (lastTurn && !lastTurn.agentEl) {
					lastTurn.agentEl = agentMsg;
					lastTurn.agentText = message.text;
				}
				if (message.events && message.events.length > 0) {
					const trace = this.renderReplayedTrace(agentMsg, message.events, message.durationMs);
					if (lastTurn && !lastTurn.thinkingState) lastTurn.thinkingState = trace;
				}
				const answerEl = agentMsg.createDiv({ cls: 'antidian-answer-body' });
				await MarkdownRenderer.render(
					this.app,
					escapeWikilinkPipesInTables(message.text),
					answerEl,
					'',
					this,
				);
				linkifyCodeWikilinks(this.app, answerEl, '');
				markTableWrappers(answerEl);
				enhanceCodeBlocks(answerEl);
				this.renderAgentFooterRow(agentMsg, {
					copyText: message.text,
					promptText: lastTurn?.userText,
					timestamp: message.timestamp,
					usage: message.usage,
					onFork: lastTurn ? () => void this.forkFromTurn(lastTurn) : undefined,
				});
			}
		}
		this.scrollToBottom({ force: true });
	}

	/** Rebuilds a stored turn's reasoning and tool trace with the live trace view. */
	private renderReplayedTrace(
		agentMsg: HTMLElement,
		events: ReplayedAgentEvent[],
		durationMs?: number,
	): ThinkingStateView {
		const trace = new ThinkingStateView(agentMsg, this.app, this, {
			hoverParent: this,
			getShowRawToolData: () => this.plugin.settings.showRawToolData ?? false,
		});
		for (const event of events) {
			if (event.type === 'thought') {
				trace.handleStep({ type: 'thought_delta', text: event.text });
				continue;
			}
			trace.handleStep({
				type: 'tool_start',
				toolName: event.toolName,
				toolArgs: event.toolArgs,
				callId: event.callId,
			});
			if (event.status === 'completed' || event.status === 'failed') {
				trace.handleStep({
					type: 'tool_end',
					toolName: event.toolName,
					toolOutput: event.output,
					callId: event.callId,
				});
			}
		}
		trace.settle({ replayed: true, durationMs });
		return trace;
	}

	private clearMessages(): void {
		this.responseQuotePopover?.hide();
		this.renderedTurns = [];
		this.lastReviewedCallId = null;
		this.pendingChangesBar?.clear();
		this.messagesEl?.empty();
		this.scrollAnchor.reset();
		this.updateJumpToLatestVisibility();
	}

	/** Pick a fresh empty-state greeting (time-of-day aware). */
	private refreshGreeting(): void {
		if (!this.heroTitleEl) return;
		const hour = new Date().getHours();
		const timed =
			hour < 5 ? 'Late night thoughts?'
			: hour < 12 ? 'Good morning. What\'s on your mind?'
			: hour < 18 ? 'Good afternoon. What are we noting?'
			: 'Good evening. Anything to capture?';
		const greetings = [
			timed,
			'What\'s worth writing down?',
			'Capture a thought, grow a note.',
			'What are you thinking about?',
			'Let\'s turn ideas into notes.',
		];
		this.heroTitleEl.setText(greetings[Math.floor(Math.random() * greetings.length)] ?? timed);
	}

	private resetEmptyState(): void {
		this.refreshGreeting();
		this.clearMessages();
		if (this.rootEl) {
			this.rootEl.removeClass('has-chat');
			this.rootEl.addClass('is-empty-session');
		}
	}

	private resetSessionStats(): void {
		this.sessionPromptTokens = 0;
		this.sessionCandidateTokens = 0;
		this.sessionTotalTokens = 0;
		this.sessionCachedReadTokens = 0;
		this.sessionThoughtTokens = 0;
		this.lastTurnPromptTokens = 0;
	}

	private updateContextNav(context: ActiveContext): void {
		this.promptBar?.updateActiveNotePill(context);
	}

	private renderMessagesContainer(): void {
		if (!this.rootEl) return;
		this.messagesEl = this.rootEl.createDiv({
			cls: 'antidian-messages',
		});
		this.registerDomEvent(this.messagesEl, 'scroll', () => {
			if (!this.messagesEl) return;
			this.scrollAnchor.handleScroll(this.readScrollMetrics());
			this.updateJumpToLatestVisibility();
		});
		if (typeof ResizeObserver !== 'undefined') {
			this.messagesResizeObserver = new ResizeObserver(() => {
				if (!this.messagesEl || this.rootEl?.hasClass('is-empty-session')) {
					return;
				}
				this.syncUserMessageClamps();
				if (this.scrollAnchor.isSticky()) {
					this.scrollToBottom();
				} else {
					this.updateJumpToLatestVisibility();
				}
			});
			this.messagesResizeObserver.observe(this.messagesEl);
		}
		// Wikilinks in rendered answers and thoughts open notes like in the editor.
		registerInternalLinkHandlers(this, this.app, this.messagesEl, () => '', this);
		this.responseQuotePopover = new ResponseQuotePopover(
			this.rootEl,
			this.messagesEl,
			(text) => this.promptBar?.addQuote(text),
			(text) => {
				insertTextIntoActiveNote(this.app, text);
			},
		);
	}

	private renderInputCard(): void {
		if (!this.rootEl) return;

		this.centerContainerEl = this.rootEl.createDiv({
			cls: 'antidian-center-card-container',
		});

		this.jumpToLatestBtnEl = this.centerContainerEl.createEl('button', {
			cls: 'antidian-jump-to-latest',
			attr: {
				type: 'button',
				'aria-label': 'Jump to latest',
				'aria-hidden': 'true',
				tabindex: '-1',
			},
		});
		const jumpIcon = this.jumpToLatestBtnEl.createSpan({
			cls: 'antidian-jump-to-latest-icon',
		});
		setIcon(jumpIcon, 'arrow-down');
		this.jumpToLatestBtnEl.createSpan({ text: 'Jump to latest' });
		this.jumpToLatestBtnEl.addEventListener('click', (e) => {
			e.stopPropagation();
			this.jumpToLatest();
		});

		// Empty-state hero above the prompt bar (hidden once a chat starts).
		const heroEl = this.centerContainerEl.createDiv({ cls: 'antidian-empty-hero' });
		heroEl.createEl('img', {
			cls: 'antidian-empty-logo',
			attr: { src: logoUrl, alt: '', draggable: 'false' },
		});
		this.heroTitleEl = heroEl.createDiv({ cls: 'antidian-empty-title' });
		this.refreshGreeting();
		const provider = this.plugin.antigravityProvider;
		this.signInView = new SignInView(heroEl, {
			getConnection: () => provider.getConnection(),
			getCustomPath: () => this.plugin.getEffectiveCliPath() ?? '',
			login: (onProgress) => provider.login(onProgress),
			cancelLogin: () => provider.cancelLogin(),
			checkAgain: () => void this.connect(),
		});

		const elicitationSlotEl = this.centerContainerEl.createDiv({
			cls: 'antidian-elicitation-slot',
		});
		this.elicitationCard = new ElicitationCardView(elicitationSlotEl);
		const permissionSlotEl = this.centerContainerEl.createDiv({
			cls: 'antidian-elicitation-slot',
		});
		this.permissionCard = new PermissionCardView(permissionSlotEl);
		const pendingBarSlotEl = this.centerContainerEl.createDiv({
			cls: 'antidian-elicitation-slot',
		});
		this.pendingChangesBar = new PendingChangesBarView(pendingBarSlotEl, {
			onRevealItem: (item) => {
				void this.revealPendingChange(item);
			},
			onReviewNext: () => {
				void this.jumpToNextPendingChange();
			},
			onApproveAll: () => {
				const count = this.resolveAllPendingApprovals('approve');
				if (count > 0) {
					new Notice(`Approved ${count} ${count === 1 ? 'change' : 'changes'}.`);
				}
			},
			onRejectAll: () => {
				const count = this.resolveAllPendingApprovals('reject');
				if (count > 0) {
					new Notice(`Rejected ${count} ${count === 1 ? 'change' : 'changes'}.`);
				}
			},
		});

		this.promptBar = new PromptBarView(
			this.centerContainerEl,
			this.app,
			this.plugin,
			{
				onSend: (text, media, chips) => this.handleSend(text, media, chips),
				onQueue: (item) => this.handleQueue(item),
				onSteer: (item) => this.handleSteer(item),
				onSteerQueued: () => this.handleSteerQueued(),
				onWithdrawQueued: () => this.restoreQueuedToComposer(),
				onClearQueued: () => this.clearQueuedPrompt(),
				onCancel: () => this.handleCancel(),
				onOpenModelMenu: (anchorEl) =>
					this.modelMenuController.toggleMenu(anchorEl),
				onPermissionChange: (mode) => {
					this.plugin.settings.permissionMode = mode;
					void this.plugin.saveSettings();
				},
				getCurrentModelLabel: () =>
					this.modelMenuController.formatModelLabel(),
				getActiveContext: () => this.contextService.getActiveContext(),
				getPromptHistory: () =>
					this.renderedTurns
						.map((t) => t.userText)
						.filter((t) => t.trim().length > 0),
				onStartNewSession: () => this.startNewSession(),
				listSessions: () => this.listVisibleSessions(),
				getCurrentSessionId: () =>
					this.plugin.antigravityProvider.getSessionId(),
				getSessionForks: () => this.plugin.settings.sessionForks ?? {},
				getSessionTitles: () => this.plugin.settings.sessionTitles ?? {},
				getArchivedSessions: () => this.plugin.settings.archivedSessions ?? [],
				onSelectSession: (session) => void this.switchSession(session),
			},
		);
	}

	private selectModel(model: string): void {
		const provider = this.plugin.antigravityProvider;
		this.plugin.settings.model = model;
		// A saved model ID may have carried the level until now: keep it.
		this.plugin.settings.thoughtLevel ??=
			provider.getModelConfig()?.thoughtLevel?.current;
		this.saveModelChoice();
	}

	private selectThoughtLevel(level: string): void {
		this.plugin.settings.thoughtLevel = level;
		this.saveModelChoice();
	}

	/** Saving also passes the choice on to the backend. */
	private saveModelChoice(): void {
		void this.plugin.saveSettings().then(() => this.updateModelChoice());
		this.promptBar?.playRainbowSweep();
	}

	private updateModelChoice(): void {
		this.promptBar?.updateModelLabel();
		this.modelMenuController.refresh();
	}

	/**
	 * Ask-mode writes stay open after their turn ends; leaving the session (or
	 * closing the view) rejects every one still waiting, in any turn.
	 */
	/** Writes still waiting for Approve / Reject, across every turn shown. */
	pendingApprovalCount(): number {
		return this.renderedTurns.reduce(
			(sum, turn) => sum + (turn.thinkingState?.pendingApprovalCount() ?? 0),
			0,
		);
	}

	/** All pending Ask-mode writes across turns in stable review order. */
	getPendingReviews(): PendingReviewItem[] {
		const items: PendingReviewItem[] = [];
		this.renderedTurns.forEach((turn, turnIndex) => {
			const pending = turn.thinkingState?.getPendingApprovals() ?? [];
			for (const item of pending) {
				items.push({ ...item, turnIndex });
			}
		});
		return orderPendingReviews(items);
	}

	/** Cycles to the next pending write and opens or focuses its diff. */
	async jumpToNextPendingChange(): Promise<boolean> {
		const items = this.getPendingReviews();
		const next = pickNextPendingReview(items, this.lastReviewedCallId, 'next');
		if (!next) {
			new Notice('No pending changes to review.');
			return false;
		}
		return await this.revealPendingChange(next);
	}

	private async revealPendingChange(item: PendingReviewItem): Promise<boolean> {
		this.lastReviewedCallId = item.callId;
		this.refreshPendingChangesBar();

		const revealInSidebar = (): boolean => {
			for (const turn of this.renderedTurns) {
				if (turn.thinkingState?.revealStep(item.callId)) {
					return true;
				}
			}
			return false;
		};

		// New notes do not exist on disk yet, and move operations have no text hunks
		// to decorate inline in CodeMirror 6: show their sidebar diff directly.
		if (
			!canRevealInlineInEditor(item) ||
			this.plugin.settings.enableInlineDiff === false
		) {
			return revealInSidebar();
		}

		const result = await this.plugin.inlineDiffController.revealPendingReview(
			item.path,
		);
		if (result.status === 'revealed') {
			return true;
		}

		revealInSidebar();
		if (result.status === 'reading-view') {
			new Notice(
				'Switch to editing view to review inline diffs in the note, or review in the sidebar.',
			);
		}
		return true;
	}

	private refreshPendingChangesBar(): void {
		const items = this.getPendingReviews();
		if (
			this.lastReviewedCallId &&
			!items.some((item) => item.callId === this.lastReviewedCallId)
		) {
			this.lastReviewedCallId = null;
		}
		this.pendingChangesBar?.update(items, this.lastReviewedCallId);
	}

	/** Approves or rejects every write still waiting; returns how many were decided. */
	resolveAllPendingApprovals(decision: ApprovalDecision): number {
		const count = this.renderedTurns.reduce(
			(sum, turn) => sum + (turn.thinkingState?.resolveAllPending(decision) ?? 0),
			0,
		);
		this.refreshPendingChangesBar();
		return count;
	}

	private rejectAllPendingApprovals(): void {
		for (const turn of this.renderedTurns) turn.thinkingState?.cancelPendingApprovals();
		this.refreshPendingChangesBar();
	}

	private handleQueue(item: QueuedTurnPayload): void {
		const merged = this.turnQueue.enqueue(item);
		this.promptBar?.setQueuedPrompt(merged);
	}

	private clearQueuedPrompt(): void {
		this.turnQueue.clear();
		this.promptBar?.setQueuedPrompt(null);
	}

	private restoreQueuedToComposer(): void {
		const queued = this.turnQueue.take();
		this.promptBar?.setQueuedPrompt(null);
		if (queued) {
			this.promptBar?.restoreDraft(queued);
		}
	}

	private async handleSteerQueued(): Promise<void> {
		const queued = this.turnQueue.take();
		this.promptBar?.setQueuedPrompt(null);
		if (!queued) return;
		await this.handleSteer(queued);
	}

	private async handleSteer(item: QueuedTurnPayload): Promise<void> {
		if (!this.isRunning) {
			await this.handleSend(item.text, item.media, item.chips);
			return;
		}
		const activeCtx = this.buildTurnActiveContext();
		const steered = await this.agent
			.steer(
				item.text,
				activeCtx,
				item.media.length > 0 ? item.media : undefined,
				this.plugin.settings.permissionMode ?? 'ask',
			)
			.catch(() => false);
		if (steered) {
			this.history.push({
				role: 'user',
				text: item.text,
				media: item.media.length > 0 ? item.media : undefined,
			});
			await this.activeTurnSteerHook?.(item.text);
			return;
		}
		// Could not steer (turn settling or unsupported right now): queue safely instead of dropping input.
		if (this.isRunning) {
			this.handleQueue(item);
			new Notice('Response is finishing; queued message to send next.');
		} else {
			await this.handleSend(item.text, item.media, item.chips);
		}
	}

	private buildTurnActiveContext(): ActiveContext {
		const raw = this.contextService.getActiveContext();
		const includeNote = this.promptBar?.isContextIncluded() ?? true;
		const includeSelection = this.promptBar?.isSelectionContextIncluded() ?? true;
		const includeCanvas = this.promptBar?.isCanvasContextIncluded() ?? true;
		const includeBrowser = this.promptBar?.isBrowserContextIncluded() ?? true;
		return {
			...(includeNote
				? {
						activeFile: raw.activeFile,
						cursor: raw.cursor,
						openFiles: raw.openFiles,
					}
				: {}),
			...(includeSelection && raw.selection
				? { selection: raw.selection }
				: {}),
			...(includeCanvas && raw.canvasSelection
				? { canvasSelection: raw.canvasSelection }
				: {}),
			...(includeBrowser && raw.browserSelection
				? { browserSelection: raw.browserSelection }
				: {}),
		};
	}

	private handleCancel(): void {
		this.elicitationCard?.cancel();
		this.permissionCard?.cancel();
		this.restoreQueuedToComposer();
		if (!this.isRunning) return;
		this.activeThinking?.cancelPendingApprovals();
		this.agent.cancel();
	}

	public startNewSession(): void {
		this.sessionMenu?.close();
		this.modelMenuController.closeMenu();
		this.clearAutoTitleTimer();
		this.clearZenCompletionState();
		this.turnToken++;
		this.turnQueue.clear();
		this.promptBar?.setQueuedPrompt(null);
		if (this.isRunning) {
			this.handleCancel();
			this.isRunning = false;
			this.promptBar?.setRunning(false);
		}
		this.rejectAllPendingApprovals();
		this.history = [];
		this.loadingSession = null;
		this.resumedTitle = null;
		this.pendingForkParent = null;
		this.resetSessionStats();
		void this.agent.resetSession();
		this.updateSessionTitle();
		this.promptBar?.clearStagedMedia();
		this.promptBar?.setText('');
		this.promptBar?.resetPromptHistory();
		this.resetEmptyState();
		this.emitZenActivityChanged();
		this.focusPrompt();
	}

	private async connect(): Promise<void> {
		await this.plugin.antigravityProvider.checkStatus();
		this.promptBar?.updateModelLabel();
	}

	/** On the empty screen, asks to sign in instead of showing the prompt bar. */
	private updateSignIn(): void {
		const ready =
			this.plugin.antigravityProvider.getConnection().status === 'ready';
		this.rootEl?.toggleClass('needs-sign-in', !ready);
		this.signInView?.render();
		this.emitZenPresentationChanged();
		this.emitZenActivityChanged();
	}

	getZenPresentation(): ZenPresentation | null {
		if (!this.rootEl || !this.messagesEl || !this.centerContainerEl) {
			return null;
		}
		if (!this.zenPresentation) {
			const getHasHistory = () => this.renderedTurns.length > 0;
			const getSessionTitle = () => this.currentDisplayTitle();
			const getConnectionHint = (): ZenPresentation['connectionHint'] => {
				const conn = this.plugin.antigravityProvider.getConnection();
				if (conn.status === 'checking') {
					return { text: 'Connecting to Antigravity…', tone: 'working' };
				}
				if (conn.status === 'signed-out' || conn.status === 'not-installed') {
					return { text: 'Sign in required — expand sidebar to sign in', tone: 'action-required' };
				}
				if (conn.status === 'error') {
					return { text: conn.message || 'Connection error — expand sidebar', tone: 'error' };
				}
				return null;
			};
			const getActivity = () => {
				const lastTurn = this.renderedTurns[this.renderedTurns.length - 1];
				return {
					isRunning: this.isRunning,
					requiresAction: this.activeHasInteraction,
					pendingApprovalCount: this.pendingApprovalCount(),
					focusText: this.activeFocusText || undefined,
					phase: this.activeZenPhase,
					lastUserText: lastTurn?.userText,
					lastAgentText: lastTurn?.agentText,
					hasError: this.activeLastError,
					durationMs: this.lastTurnDurationMs,
					justCompleted: this.activeJustCompleted,
				};
			};
			const getWindow = () => this.rootEl?.win ?? window;
			this.zenPresentation = {
				get hasHistory(): boolean {
					return getHasHistory();
				},
				get sessionTitle(): string {
					return getSessionTitle();
				},
				get connectionHint() {
					return getConnectionHint();
				},
				get activity() {
					return getActivity();
				},
				get window(): Window {
					return getWindow();
				},
				focusPrompt: () => {
					this.focusPrompt();
				},
				openSessionMenu: (triggerEl, options) => {
					this.modelMenuController.closeMenu();
					const visible =
						triggerEl.isConnected && triggerEl.getBoundingClientRect().width > 0;
					if (!visible && options?.search) {
						void this.promptBar?.openSessionPicker();
						return;
					}
					this.sessionMenu?.toggle(triggerEl, options);
				},
				startNewSession: () => {
					this.startNewSession();
				},
				captureScroll: (): ZenScrollSnapshot | null => {
					const el = this.messagesEl;
					if (!el) return null;
					return {
						scrollTop: el.scrollTop,
						scrollHeight: el.scrollHeight,
						clientHeight: el.clientHeight,
					};
				},
				restoreScroll: (snapshot?: ZenScrollSnapshot | null) => {
					const el = this.messagesEl;
					if (!el) return;
					if (snapshot) {
						const wasAtBottom =
							snapshot.scrollHeight - snapshot.scrollTop - snapshot.clientHeight <= 24;
						el.scrollTop = wasAtBottom ? el.scrollHeight : snapshot.scrollTop;
					} else {
						el.scrollTop = el.scrollHeight;
					}
				},
				subscribe: (listener: () => void) => {
					this.zenActivityListeners.add(listener);
					return () => this.zenActivityListeners.delete(listener);
				},
			};
		}
		return this.zenPresentation;
	}

	attachZenPresentation(slots: ZenModeSlots): () => void {
		const root = this.rootEl;
		const messages = this.messagesEl;
		const center = this.centerContainerEl;
		if (!root || !messages || !center) return () => undefined;

		this.sessionMenu?.close();
		this.sessionMenu?.setHostEl(slots.overlayHostEl);
		this.zenSearchTriggerEl = slots.searchTriggerEl;
		root.addClass('antidian-zen-attached');
		slots.historyEl.appendChild(messages);
		slots.composerEl.appendChild(center);
		root.win.requestAnimationFrame(() => this.promptBar?.refreshLayout());

		return () => {
			this.sessionMenu?.close();
			this.sessionMenu?.setHostEl(root);
			this.zenSearchTriggerEl = null;
			if (root.isConnected || this.topNavEl) {
				root.removeClass('antidian-zen-attached');
				root.appendChild(messages);
				root.appendChild(center);
				root.win.requestAnimationFrame(() => this.promptBar?.refreshLayout());
			}
		};
	}

	onZenPresentationChanged(listener: () => void): () => void {
		this.zenPresentationListeners.add(listener);
		return () => this.zenPresentationListeners.delete(listener);
	}

	private emitZenPresentationChanged(): void {
		for (const listener of this.zenPresentationListeners) {
			listener();
		}
	}

	private clearZenCompletionState(): void {
		if (this.justCompletedTimer !== null) {
			window.clearTimeout(this.justCompletedTimer);
			this.justCompletedTimer = null;
		}
		this.activeJustCompleted = false;
		this.lastTurnDurationMs = undefined;
		this.activeZenPhase = undefined;
	}

	private emitZenActivityChanged(): void {
		for (const listener of this.zenActivityListeners) {
			listener();
		}
	}

	private async handleSend(
		text: string,
		mediaToSend: MediaInput[],
		chips: PromptChip[] = [],
	): Promise<void> {
		if (!this.messagesEl || this.isRunning) {
			return;
		}
		if (!text && mediaToSend.length === 0) {
			return;
		}

		const myToken = ++this.turnToken;
		const turnStartedAt = Date.now();
		this.clearZenCompletionState();
		this.isRunning = true;
		this.activeFocusText = '';
		this.activeLastError = false;
		this.activeZenPhase = { kind: 'thinking' };
		this.promptBar.setRunning(true);
		this.emitZenActivityChanged();

		if (this.rootEl) {
			this.rootEl.removeClass('is-empty-session');
			this.rootEl.addClass('has-chat');
		}

		const sentAtIso = new Date().toISOString();
		const turnRecord: RenderedTurn = {
			userGroupEl: this.messagesEl.createDiv({
				cls: 'antidian-message-user-group',
			}),
			userText: text,
			historyStartIndex: this.history.length,
		};
		const userMsg = turnRecord.userGroupEl.createDiv({
			cls: 'antidian-message antidian-message-user',
		});

		this.renderUserMedia(userMsg, mediaToSend);

		if (text) {
			this.renderUserMessageBody(userMsg, text, chips);
		}

		this.renderUserMetaRow(turnRecord.userGroupEl, {
			text,
			timestamp: sentAtIso,
			onUndo: () => void this.undoFromTurn(turnRecord),
		});

		this.scrollToBottom({ force: true });

		const agentMsg = this.messagesEl.createDiv({
			cls: 'antidian-message antidian-message-agent',
		});
		turnRecord.agentEl = agentMsg;
		this.renderedTurns.push(turnRecord);

		const thinkingState = new ThinkingStateView(agentMsg, this.app, this, {
			hoverParent: this,
			getShowRawToolData: () => this.plugin.settings.showRawToolData ?? false,
			undoChange: async (changeSetId) => {
				const check = await this.plugin.applicator.inspectRollback(changeSetId);
				let force = false;
				if (check.conflicts.length > 0) {
					const count = check.conflicts.length;
					const confirmed = await confirmAction(this.app, {
						title: 'Undo with newer edits?',
						message:
							count === 1
								? 'This file changed after the agent edited it. Undoing will overwrite those newer changes.'
								: `${count} files changed after the agent edited them. Undoing will overwrite those newer changes.`,
						details: check.conflicts.map((c) => c.message),
						cta: 'Undo anyway',
					});
					if (!confirmed) {
						throw new Error('Undo cancelled.');
					}
					force = true;
				}
				const result = await this.plugin.applicator.rollback(changeSetId, {
					force,
				});
				if (!result.success) {
					throw new Error(result.errors.join('; ') || 'unknown error');
				}
			},
			onPendingApprovalsChange: () => {
				this.refreshPendingChangesBar();
				this.emitZenActivityChanged();
			},
		});
		turnRecord.thinkingState = thinkingState;
		this.activeThinking = thinkingState;
		let activeAnswerEl = agentMsg.createDiv({ cls: 'antidian-answer-body' });
		let receivedMarkdown = '';
		let streamedMarkdown = '';
		const steeredSegments: string[] = [];
		let streamAnimationFrame: number | null = null;
		let streamLastFrame = 0;
		let streamSourceEnded = false;
		let resolveStreamComplete: (() => void) | null = null;
		let answerWaitingForThought = false;
		let streamingFinished = false;
		let renderSourcePath = '';
		let turnCancelled = false;
		const streamSpeed = 60;
		const streamChunkSize = Math.max(1, Math.round((streamSpeed - 25) / 10));
		const streamDelay = Math.max(1, Math.round(100 / Math.sqrt(streamSpeed)));

		const appendStreamCaret = () => {
			const target = (activeAnswerEl.lastElementChild ?? activeAnswerEl) as HTMLElement;
			target.createSpan({
				cls: 'antidian-stream-caret',
				attr: { 'aria-hidden': 'true' },
			});
		};
		// Shows the latest finished render even if the text has grown since, so slow
		// renders (MathJax for `$…$`) don't freeze the stream until it ends.
		const streamRenderLoop = new StreamRenderLoop<HTMLElement>({
			getText: () => streamedMarkdown,
			schedule: (fn) => window.requestAnimationFrame(() => fn()),
			render: async (markdown) => {
				const rendered = activeAnswerEl.createDiv();
				rendered.detach();
				await MarkdownRenderer.render(this.app, markdown, rendered, renderSourcePath, this);
				return rendered;
			},
			show: (rendered) => {
				if (streamingFinished) return;
				linkifyCodeWikilinks(this.app, rendered, renderSourcePath);
				markTableWrappers(rendered);
				activeAnswerEl.replaceChildren(...Array.from(rendered.childNodes));
				appendStreamCaret();
				this.scrollToBottom();
			},
		});
		const renderStreamedMarkdown = () => streamRenderLoop.request();
		const startTextStream = () => {
			if (streamAnimationFrame !== null) return;
			const advance = (timestamp: number) => {
				if (timestamp - streamLastFrame < streamDelay) {
					streamAnimationFrame = window.requestAnimationFrame(advance);
					return;
				}
				streamLastFrame = timestamp;
				streamedMarkdown = receivedMarkdown.slice(
					0,
					streamedMarkdown.length + streamChunkSize,
				);
				renderStreamedMarkdown();

				if (streamedMarkdown.length < receivedMarkdown.length) {
					streamAnimationFrame = window.requestAnimationFrame(advance);
				} else {
					streamAnimationFrame = null;
					if (streamSourceEnded) {
						resolveStreamComplete?.();
						resolveStreamComplete = null;
					}
				}
			};
			streamAnimationFrame = window.requestAnimationFrame(advance);
		};
		const waitForTextStream = (): Promise<void> => {
			if (streamedMarkdown.length >= receivedMarkdown.length) {
				return Promise.resolve();
			}
			return new Promise((resolve) => {
				resolveStreamComplete = resolve;
			});
		};

		this.activeTurnSteerHook = async (steeredText: string) => {
			if (myToken !== this.turnToken) return;
			if (streamAnimationFrame !== null) {
				window.cancelAnimationFrame(streamAnimationFrame);
				streamAnimationFrame = null;
			}
			streamRenderLoop.reset();
			const preSteer = receivedMarkdown;
			steeredSegments.push(preSteer);
			activeAnswerEl.empty();
			if (preSteer.trim()) {
				await MarkdownRenderer.render(
					this.app,
					escapeWikilinkPipesInTables(preSteer),
					activeAnswerEl,
					renderSourcePath,
					this,
				);
				linkifyCodeWikilinks(this.app, activeAnswerEl, renderSourcePath);
				markTableWrappers(activeAnswerEl);
				enhanceCodeBlocks(activeAnswerEl);
			}
			const banner = agentMsg.createDiv({ cls: 'antidian-steer-banner' });
			const steerIcon = banner.createSpan({ cls: 'antidian-steer-icon' });
			setIcon(steerIcon, 'corner-down-right');
			banner.createSpan({ cls: 'antidian-steer-text', text: steeredText });

			activeAnswerEl = agentMsg.createDiv({ cls: 'antidian-answer-body' });
			receivedMarkdown = '';
			streamedMarkdown = '';
			streamLastFrame = 0;
			streamSourceEnded = false;
			appendStreamCaret();
			this.scrollToBottom();
		};

		try {
			const activeCtx: ActiveContext = this.buildTurnActiveContext();
			renderSourcePath = activeCtx.activeFile ?? '';
			const result = await this.agent.run(
				text,
				activeCtx,
				this.history,
				(step: AgentStepEvent) => {
					if (step.type === 'answer_start') {
						if (streamAnimationFrame !== null) {
							window.cancelAnimationFrame(streamAnimationFrame);
							streamAnimationFrame = null;
						}
						receivedMarkdown = '';
						streamedMarkdown = '';
						streamLastFrame = 0;
						streamSourceEnded = false;
						streamRenderLoop.reset();
						streamingFinished = false;
						activeAnswerEl.empty();
						appendStreamCaret();
						this.activeZenPhase = { kind: 'text' };
						this.emitZenActivityChanged();
					} else if (step.type === 'answer_delta') {
						receivedMarkdown += step.text;
						turnRecord.agentText = receivedMarkdown;
						this.activeZenPhase = { kind: 'text' };
						this.emitZenActivityChanged();
						if (thinkingState.isThoughtStreaming()) {
							if (!answerWaitingForThought) {
								answerWaitingForThought = true;
								void thinkingState.waitForThoughtStream().then(() => {
									answerWaitingForThought = false;
									startTextStream();
								});
							}
						} else {
							startTextStream();
						}
					} else {
						if (step.type === 'focus_update') {
							this.activeFocusText = step.focus;
							this.emitZenActivityChanged();
						} else if (step.type === 'thinking' || step.type === 'thought_delta') {
							if (this.activeZenPhase?.kind !== 'thinking') {
								this.activeZenPhase = { kind: 'thinking' };
								this.emitZenActivityChanged();
							}
						} else if (
							step.type === 'tool_start' &&
							step.toolName !== 'update_steps' &&
							step.toolName !== 'update_focus'
						) {
							this.activeZenPhase = {
								kind: 'tool',
								toolName: step.toolName,
								label: formatZenToolLabel(step.toolName, step.toolArgs),
							};
							this.emitZenActivityChanged();
						} else if (
							step.type === 'tool_end' &&
							step.toolName !== 'update_steps' &&
							step.toolName !== 'update_focus'
						) {
							this.activeZenPhase = { kind: 'thinking' };
							this.emitZenActivityChanged();
						}
						thinkingState.handleStep(step);
						if (step.type !== 'thought_delta') {
							this.scrollToBottom();
						}
					}
				},
				mediaToSend.length > 0 ? mediaToSend : undefined,
				async () => {
					await thinkingState.waitForThoughtStream();
					await new Promise<void>((resolve) =>
						window.requestAnimationFrame(() =>
							window.requestAnimationFrame(() => resolve()),
						),
					);
				},
				this.plugin.settings.permissionMode ?? 'ask',
				// Ask mode: each write waits here (without blocking the model) for Approve / Reject on its tool row
				// and (when enabled) inline in the open Markdown editor.
				async (request) => {
					const inlineEnabled =
						this.plugin.settings.enableInlineDiff !== false;
					if (inlineEnabled) {
						this.plugin.inlineDiffController.showPendingReview(
							request,
							(decision) => {
								thinkingState.resolveApproval(request.callId, decision);
							},
						);
					}
					try {
						return await thinkingState.requestApproval(request);
					} finally {
						this.plugin.inlineDiffController.clearPendingReview(
							request.callId,
						);
						this.emitZenActivityChanged();
					}
				},
				undefined,
				async (request) => {
					if (myToken !== this.turnToken || !this.elicitationCard) {
						return { action: 'cancel' };
					}
					this.scrollToBottom();
					this.activeHasInteraction = true;
					this.emitZenActivityChanged();
					try {
						return await this.elicitationCard.show(request);
					} finally {
						this.activeHasInteraction = false;
						this.emitZenActivityChanged();
					}
				},
				async (request) => {
					if (myToken !== this.turnToken || !this.permissionCard) {
						return 'cancel';
					}
					this.scrollToBottom();
					this.activeHasInteraction = true;
					this.emitZenActivityChanged();
					try {
						return await this.permissionCard.show(request);
					} finally {
						this.activeHasInteraction = false;
						this.emitZenActivityChanged();
					}
				},
			);

			if (myToken !== this.turnToken) {
				if (streamAnimationFrame !== null) {
					window.cancelAnimationFrame(streamAnimationFrame);
					streamAnimationFrame = null;
				}
				return;
			}

			this.history = result.updatedHistory;
			this.updateSessionTitle();

			if (result.cancelled) {
				turnCancelled = true;
				thinkingState.settle({ cancelled: true });
				streamingFinished = true;
				if (streamAnimationFrame !== null) {
					window.cancelAnimationFrame(streamAnimationFrame);
					streamAnimationFrame = null;
				}
				streamRenderLoop.reset();
				activeAnswerEl.empty();

				const partialAnswer =
					steeredSegments.length > 0
						? receivedMarkdown.trim()
						: result.answer || streamedMarkdown.trim();
				if (partialAnswer) {
					await MarkdownRenderer.render(
						this.app,
						escapeWikilinkPipesInTables(partialAnswer),
						activeAnswerEl,
						activeCtx.activeFile ?? '',
						this,
					);
					linkifyCodeWikilinks(this.app, activeAnswerEl, activeCtx.activeFile ?? '');
					markTableWrappers(activeAnswerEl);
					enhanceCodeBlocks(activeAnswerEl);
				}
				activeAnswerEl.createEl('p', {
					text: 'Stopped',
					cls: 'antidian-stopped-text',
				});
			} else {
				thinkingState.settle();
				streamSourceEnded = true;
				await waitForTextStream();
				if (myToken !== this.turnToken) return;
				streamingFinished = true;
				streamRenderLoop.reset();
				activeAnswerEl.empty();

				const tailAnswer =
					steeredSegments.length > 0
						? receivedMarkdown.trim()
						: result.answer;
				if (tailAnswer) {
					await MarkdownRenderer.render(
						this.app,
						escapeWikilinkPipesInTables(tailAnswer),
						activeAnswerEl,
						activeCtx.activeFile ?? '',
						this,
					);
					linkifyCodeWikilinks(this.app, activeAnswerEl, activeCtx.activeFile ?? '');
					markTableWrappers(activeAnswerEl);
					enhanceCodeBlocks(activeAnswerEl);
				}
				if (result.blockedTools?.length) {
					this.renderBlockedNotice(agentMsg, result.blockedTools);
				}
			}

			if (result.contextUsed && result.contextUsed.length > 0) {
				thinkingState.setAmbientContext(result.contextUsed);
			}

			const combinedSteered =
				steeredSegments.length > 0
					? [...steeredSegments, receivedMarkdown]
							.map((s) => s.trim())
							.filter(Boolean)
							.join('\n\n')
					: '';
			const finalAnswerText = result.cancelled
				? combinedSteered || result.answer || streamedMarkdown.trim()
				: combinedSteered || result.answer || blockedToolsReply(result.blockedTools) || '';
			turnRecord.agentText = finalAnswerText;

			if (result.usage) {
				this.sessionPromptTokens += result.usage.promptTokens;
				this.sessionCandidateTokens += result.usage.candidatesTokens;
				this.sessionTotalTokens += result.usage.totalTokens;
				this.sessionCachedReadTokens += result.usage.cachedReadTokens;
				this.sessionThoughtTokens += result.usage.thoughtTokens;
				this.lastTurnPromptTokens = result.usage.promptTokens;
			}

			this.renderAgentFooterRow(agentMsg, {
				copyText: finalAnswerText,
				promptText: text,
				timestamp: new Date().toISOString(),
				usage: result.usage,
				onFork: () => void this.forkFromTurn(turnRecord),
			});

			this.maybeScheduleAutoTitle(text, finalAnswerText);
		} catch (err) {
			if (myToken !== this.turnToken) return;
			turnCancelled = true;
			this.activeLastError = true;
			thinkingState.settle();
			streamingFinished = true;
			if (streamAnimationFrame !== null) {
				window.cancelAnimationFrame(streamAnimationFrame);
				streamAnimationFrame = null;
			}
			streamRenderLoop.reset();
			activeAnswerEl.empty();
			activeAnswerEl.createEl('p', {
				text: `Error: ${err instanceof Error ? err.message : String(err)}`,
				cls: 'antidian-error-text',
			});
		} finally {
			this.activeTurnSteerHook = null;
			if (myToken === this.turnToken) {
				// agy may end the turn while a permission question is still open.
				this.permissionCard?.cancel();
				this.isRunning = false;
				this.activeFocusText = '';
				this.activeZenPhase = undefined;
				if (!turnCancelled && !this.activeLastError) {
					this.lastTurnDurationMs = Math.max(0, Date.now() - turnStartedAt);
					this.activeJustCompleted = true;
					this.justCompletedTimer = window.setTimeout(() => {
						this.justCompletedTimer = null;
						this.activeJustCompleted = false;
						this.emitZenActivityChanged();
					}, 4500);
				}
				this.promptBar.setRunning(false);
				this.scrollToBottom();
				this.emitZenActivityChanged();
				if (turnCancelled) {
					this.restoreQueuedToComposer();
				} else if (this.turnQueue.hasPending()) {
					const next = this.turnQueue.take();
					this.promptBar.setQueuedPrompt(null);
					if (next) {
						void this.handleSend(next.text, next.media, next.chips);
					}
				}
			}
		}
	}

	private clearAutoTitleTimer(): void {
		if (this.autoTitleTimer !== null) {
			window.clearTimeout(this.autoTitleTimer);
			this.autoTitleTimer = null;
		}
	}

	/**
	 * Generates a concise title after the first reply if `agy` didn't publish one
	 * via `session_info_update` within a brief grace period.
	 */
	private maybeScheduleAutoTitle(userText: string, agentText: string): void {
		this.clearAutoTitleTimer();
		if (this.plugin.settings.enableAutoTitleGeneration === false) return;
		if (this.renderedTurns.length !== 1) return;
		const sessionId = this.plugin.antigravityProvider.getSessionId();
		if (!sessionId || !userText.trim() || userText.trim() === '/compact') return;
		if (
			this.plugin.settings.sessionTitles?.[sessionId]?.trim() ||
			this.plugin.antigravityProvider.getSessionTitle() ||
			this.resumedTitle
		) {
			return;
		}

		this.autoTitleTimer = window.setTimeout(() => {
			this.autoTitleTimer = null;
			if (!this.rootEl?.isConnected) return;
			if (this.plugin.antigravityProvider.getSessionId() !== sessionId) return;
			if (
				this.plugin.settings.sessionTitles?.[sessionId]?.trim() ||
				this.plugin.antigravityProvider.getSessionTitle() ||
				this.resumedTitle
			) {
				return;
			}
			void this.plugin.sessionTitleService
				.generateTitle(userText, agentText)
				.then((generated) => {
					if (!generated) return;
					if (this.plugin.settings.sessionTitles?.[sessionId]?.trim()) return;
					const titles = { ...(this.plugin.settings.sessionTitles ?? {}) };
					titles[sessionId] = generated;
					this.plugin.settings.sessionTitles = titles;
					void this.plugin.saveData(this.plugin.settings);
					if (
						this.rootEl?.isConnected &&
						this.plugin.antigravityProvider.getSessionId() === sessionId
					) {
						this.updateSessionTitle();
					}
				});
		}, 1200);
	}

	/**
	 * Says which tool calls were refused (agy ends the turn on a refusal), with a
	 * button that sends a prompt to carry on without them.
	 */
	private renderBlockedNotice(parent: HTMLElement, blocked: BlockedTool[]): void {
		const text = describeBlockedTools(blocked);
		if (!text) return;
		const notice = parent.createDiv({ cls: 'antidian-blocked-notice' });
		const iconEl = notice.createSpan({ cls: 'antidian-blocked-notice-icon' });
		setIcon(iconEl, 'shield-alert');
		const body = notice.createDiv({ cls: 'antidian-blocked-notice-body' });
		const textEl = body.createDiv({ cls: 'antidian-blocked-notice-text' });
		void MarkdownRenderer.render(this.app, text, textEl, '', this);
		const continueBtn = body.createEl('button', {
			cls: 'antidian-blocked-notice-continue',
			text: 'Continue',
			attr: { type: 'button' },
		});
		setTooltip(continueBtn, 'Ask the agent to carry on without the refused tools');
		continueBtn.onclick = () => {
			if (this.isRunning) {
				new Notice('Wait for the current response to finish.');
				return;
			}
			continueBtn.remove();
			void this.handleSend(blockedContinuePrompt(blocked), []);
		};
	}

	private recordPendingForkIfReady(): void {
		const pending = this.pendingForkParent;
		if (!pending) return;
		const childId = this.plugin.antigravityProvider.getSessionId();
		if (!childId || childId === pending.parentId) return;
		this.pendingForkParent = null;
		const forks = { ...(this.plugin.settings.sessionForks ?? {}) };
		forks[childId] = {
			parentId: pending.parentId,
			title: pending.title,
			parentTurnCount: pending.parentTurnCount,
		};
		this.plugin.settings.sessionForks = forks;
		void this.plugin.saveData(this.plugin.settings);
	}

	private formatRelativeTimestamp(iso?: string): string {
		if (!iso) return '';
		const ms = Date.parse(iso);
		if (!Number.isFinite(ms)) return '';
		const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
		if (diffSec < 60) return 'Just now';
		const diffMin = Math.floor(diffSec / 60);
		if (diffMin < 60) return `${diffMin}m ago`;
		const diffHour = Math.floor(diffMin / 60);
		if (diffHour < 24) return `${diffHour}h ago`;
		const diffDay = Math.floor(diffHour / 24);
		return `${diffDay}d ago`;
	}

	private createCopyButton(parent: HTMLElement, textToCopy: string): void {
		const copyBtn = parent.createEl('button', {
			cls: 'antidian-msg-action-btn',
			attr: { type: 'button', 'aria-label': 'Copy message' },
		});
		setIcon(copyBtn, 'copy');
		setTooltip(copyBtn, 'Copy message');
		copyBtn.addEventListener('click', (e) => {
			e.stopPropagation();
			void navigator.clipboard
				.writeText(textToCopy)
				.then(() => {
					setIcon(copyBtn, 'check');
					copyBtn.addClass('is-copied');
					window.setTimeout(() => {
						setIcon(copyBtn, 'copy');
						copyBtn.removeClass('is-copied');
					}, 1500);
				})
				.catch(() => {
					new Notice('Could not copy message to clipboard.');
				});
		});
	}

	/**
	 * Typed text with its @note / @source / /command chips, and attached
	 * selections as chips above it. `chips` (ranges of `text`) come from the
	 * prompt bar for a live send; replayed messages detect known labels instead.
	 */
	private renderUserMessageBody(
		userMsg: HTMLElement,
		text: string,
		chips?: PromptChip[],
	): void {
		const { selections, body } = parseUserMessage(text);
		if (selections.length > 0) {
			const row = userMsg.createDiv({ cls: 'antidian-user-chip-row' });
			for (const selection of selections) this.renderSentSelectionChip(row, selection);
		}
		if (!body.trim()) return;
		const bodyStart = text.length - body.length;
		const bodyChips = chips
			? chips
					.filter((c) => c.start >= bodyStart)
					.map((c) => ({ ...c, start: c.start - bodyStart, end: c.end - bodyStart }))
			: detectSentChips(body, {
					...this.promptBar.getKnownChipLabels(),
					isNote: (name) => this.app.metadataCache.getFirstLinkpathDest(name, '') !== null,
				});
		const p = userMsg.createEl('p', { cls: 'antidian-message-user-text' });
		for (const segment of segmentPrompt(body, bodyChips)) {
			if (!segment.chip) {
				p.appendText(segment.text);
				continue;
			}
			const chipEl = p.createSpan({
				cls: `antidian-prompt-chip is-${segment.chip.kind}`,
				text: segment.text,
			});
			if (segment.chip.kind === 'file') {
				const name = segment.text.slice(1);
				chipEl.addClass('is-link');
				chipEl.addEventListener('click', () => {
					void this.app.workspace.openLinkText(name, '', false);
				});
			}
		}
		const toggleBtn = userMsg.createEl('button', {
			cls: 'antidian-user-expand-btn is-hidden',
			attr: { type: 'button', 'aria-expanded': 'false' },
		});
		const toggleLabel = toggleBtn.createSpan({
			cls: 'antidian-user-expand-label',
			text: 'Show more',
		});
		const toggleIcon = toggleBtn.createSpan({ cls: 'antidian-user-expand-icon' });
		setIcon(toggleIcon, 'chevron-down');
		toggleBtn.addEventListener('click', () => {
			const expanded = !p.hasClass('is-expanded');
			p.toggleClass('is-expanded', expanded);
			this.updateUserExpandButton(toggleBtn, toggleLabel, toggleIcon, expanded);
			this.syncUserMessageClamp(p);
		});
		this.syncUserMessageClamp(p);
		p.win.requestAnimationFrame(() => this.syncUserMessageClamp(p));
	}

	private updateUserExpandButton(
		btn: HTMLElement,
		label: HTMLElement | null,
		icon: HTMLElement | null,
		expanded: boolean,
	): void {
		btn.setAttribute('aria-expanded', String(expanded));
		label?.setText(expanded ? 'Show less' : 'Show more');
		if (icon) setIcon(icon, expanded ? 'chevron-up' : 'chevron-down');
	}

	/** Re-checks auto-collapse state on all rendered user messages (e.g. after resize). */
	private syncUserMessageClamps(): void {
		if (!this.messagesEl) return;
		const nodes = this.messagesEl.querySelectorAll<HTMLElement>('.antidian-message-user-text');
		for (const p of Array.from(nodes)) {
			this.syncUserMessageClamp(p);
		}
	}

	/** Collapses a user message paragraph if it exceeds `USER_MESSAGE_MAX_LINES`. */
	private syncUserMessageClamp(p: HTMLElement): void {
		const btn = p.parentElement?.querySelector<HTMLElement>('.antidian-user-expand-btn');
		if (!btn || !p.isShown() || p.clientWidth === 0) return;
		const lineHeight = parseFloat(p.win.getComputedStyle(p).lineHeight);
		if (!Number.isFinite(lineHeight) || lineHeight <= 0) return;
		const maxHeight = lineHeight * USER_MESSAGE_MAX_LINES;
		const overflows = p.scrollHeight > maxHeight + 4;
		if (!overflows) {
			p.removeClass('is-clamped');
			if (p.hasClass('is-expanded')) {
				p.removeClass('is-expanded');
				this.updateUserExpandButton(
					btn,
					btn.querySelector<HTMLElement>('.antidian-user-expand-label'),
					btn.querySelector<HTMLElement>('.antidian-user-expand-icon'),
					false,
				);
			}
			btn.addClass('is-hidden');
			return;
		}
		const expanded = p.hasClass('is-expanded');
		p.toggleClass('is-clamped', !expanded);
		btn.removeClass('is-hidden');
	}

	private renderSentSelectionChip(row: HTMLElement, selection: SentSelection): void {
		const note = selection.note;
		const chip = row.createDiv({
			cls: 'antidian-user-selection-chip',
			attr: note ? { role: 'button', tabindex: '0' } : {},
		});
		const icon = chip.createSpan({ cls: 'antidian-user-selection-chip-icon' });
		setIcon(icon, 'text-quote');
		chip.createSpan({
			cls: 'antidian-user-selection-chip-name',
			text: selectionChipLabel(selection),
		});
		const preview =
			selection.text.length > 240 ? `${selection.text.slice(0, 240)}…` : selection.text;
		setTooltip(chip, preview);
		if (!note) return;
		chip.addClass('is-link');
		// Open the note at the selected line.
		const open = () => {
			const line = selection.startLine !== undefined ? selection.startLine - 1 : undefined;
			void this.app.workspace.openLinkText(note, '', false, {
				...(line !== undefined ? { eState: { line } } : {}),
			});
		};
		chip.addEventListener('click', open);
		chip.addEventListener('keydown', (e) => {
			if (e.key === 'Enter' || e.key === ' ') {
				e.preventDefault();
				open();
			}
		});
	}

	/** Attached images above a user message's text. */
	private renderUserMedia(userMsg: HTMLElement, media: MediaInput[]): void {
		const images = media.filter((m) => m.type === 'image');
		if (images.length === 0) return;
		const row = userMsg.createDiv({ cls: 'antidian-user-media-row' });
		for (const image of images) {
			if (image.data) {
				row.createEl('img', {
					cls: 'antidian-user-media-img',
					attr: { src: image.data, alt: 'Attached image' },
				});
			} else {
				row.createSpan({ text: 'Image unavailable' });
			}
		}
	}

	private renderUserMetaRow(
		parent: HTMLElement,
		opts: {
			text: string;
			timestamp?: string;
			onUndo: () => void;
		},
	): void {
		const row = parent.createDiv({ cls: 'antidian-message-meta is-user' });
		const rel = this.formatRelativeTimestamp(opts.timestamp);
		if (rel) {
			const timeEl = row.createSpan({
				cls: 'antidian-message-time',
				text: rel,
			});
			if (opts.timestamp) {
				setTooltip(timeEl, new Date(opts.timestamp).toLocaleString());
			}
		}

		if (opts.text.trim()) {
			this.createCopyButton(row, opts.text);
		}

		const undoBtn = row.createEl('button', {
			cls: 'antidian-msg-action-btn',
			attr: { type: 'button', 'aria-label': 'Undo to before this message' },
		});
		setIcon(undoBtn, 'undo-2');
		setTooltip(undoBtn, 'Undo to before this message');
		undoBtn.addEventListener('click', (e) => {
			e.stopPropagation();
			opts.onUndo();
		});
	}

	private createInsertButton(parent: HTMLElement, textToInsert: string): void {
		const insertBtn = parent.createEl('button', {
			cls: 'antidian-msg-action-btn',
			attr: { type: 'button', 'aria-label': 'Insert into active note' },
		});
		setIcon(insertBtn, 'file-input');
		setTooltip(insertBtn, 'Insert into active note');
		insertBtn.addEventListener('click', (e) => {
			e.stopPropagation();
			if (insertTextIntoActiveNote(this.app, textToInsert)) {
				setIcon(insertBtn, 'check');
				insertBtn.addClass('is-copied');
				window.setTimeout(() => {
					setIcon(insertBtn, 'file-input');
					insertBtn.removeClass('is-copied');
				}, 1500);
			}
		});
	}

	private createNewNoteButton(
		parent: HTMLElement,
		markdown: string,
		fallbackPrompt?: string,
	): void {
		const createBtn = parent.createEl('button', {
			cls: 'antidian-msg-action-btn',
			attr: { type: 'button', 'aria-label': 'Create note' },
		});
		setIcon(createBtn, 'file-plus');
		setTooltip(createBtn, 'Create note');
		createBtn.addEventListener('click', (e) => {
			e.stopPropagation();
			if (createBtn.disabled) return;
			createBtn.disabled = true;
			void createNoteFromResponse(this.app, markdown, fallbackPrompt).finally(() => {
				createBtn.disabled = false;
			});
		});
	}

	private renderAgentFooterRow(
		parent: HTMLElement,
		opts: {
			copyText?: string;
			promptText?: string;
			timestamp?: string;
			onFork?: () => void;
			usage?: {
				promptTokens: number;
				candidatesTokens: number;
				totalTokens: number;
				cachedReadTokens: number;
				cachedWriteTokens: number;
				thoughtTokens: number;
			};
		},
	): void {
		const hasCopy = Boolean(opts.copyText?.trim());
		const rel = this.formatRelativeTimestamp(opts.timestamp);
		if (!hasCopy && !opts.onFork && !rel && !opts.usage) return;

		const row = parent.createDiv({ cls: 'antidian-message-meta is-agent' });
		const left = row.createDiv({ cls: 'antidian-message-meta-left' });
		if (hasCopy && opts.copyText) {
			this.createCopyButton(left, opts.copyText);
			this.createInsertButton(left, opts.copyText);
			this.createNewNoteButton(left, opts.copyText, opts.promptText);
		}
		if (opts.onFork) {
			const onFork = opts.onFork;
			const forkBtn = left.createEl('button', {
				cls: 'antidian-msg-action-btn',
				attr: { type: 'button', 'aria-label': 'Fork conversation from here' },
			});
			setIcon(forkBtn, 'git-fork');
			setTooltip(forkBtn, 'Fork conversation from here');
			forkBtn.addEventListener('click', (e) => {
				e.stopPropagation();
				onFork();
			});
		}
		if (rel) {
			const timeEl = left.createSpan({
				cls: 'antidian-message-time',
				text: rel,
			});
			if (opts.timestamp) {
				setTooltip(timeEl, new Date(opts.timestamp).toLocaleString());
			}
		}

		if (opts.usage) {
			this.renderUsageFooter(row, opts.usage);
		}
	}

	/**
	 * Starts a new session seeded with `keptTurns`, recorded as a fork of the
	 * current one, so the agent still knows the turns left on screen.
	 */
	private async continueInForkedSession(keptTurns: RenderedTurn[]): Promise<void> {
		const forkedHistory = keptTurns.map((t) => ({
			userText: t.userText,
			agentText: t.agentText ?? '',
		}));
		this.history = [];
		for (const t of forkedHistory) {
			if (t.userText) this.history.push({ role: 'user', text: t.userText });
			if (t.agentText) {
				this.history.push({ role: 'assistant', text: t.agentText });
			}
		}

		const parentSessionId = this.plugin.antigravityProvider.getSessionId();
		const parentTitle =
			this.plugin.antigravityProvider.getSessionTitle() ?? this.resumedTitle;
		const forkTitle = parentTitle
			? /\(fork\)$/i.test(parentTitle)
				? parentTitle
				: `${parentTitle} (fork)`
			: undefined;
		this.pendingForkParent = parentSessionId
			? {
					parentId: parentSessionId,
					title: forkTitle,
					parentTurnCount: keptTurns.length,
				}
			: null;
		this.resetSessionStats();
		this.resumedTitle = forkTitle ?? null;

		await this.agent.forkSession(forkedHistory);
	}

	/**
	 * Forks a brand-new conversation starting right after `target`'s response,
	 * preserving turns `0..idx` as context while leaving the parent session intact.
	 */
	private async forkFromTurn(target: RenderedTurn): Promise<void> {
		const idx = this.renderedTurns.indexOf(target);
		if (idx === -1) return;

		this.turnToken++;
		if (this.isRunning) {
			this.handleCancel();
			this.isRunning = false;
			this.promptBar?.setRunning(false);
		}
		this.rejectAllPendingApprovals();

		const keptTurns = this.renderedTurns.slice(0, idx + 1);
		const droppedTurns = this.renderedTurns.slice(idx + 1);
		for (const turn of droppedTurns) {
			turn.userGroupEl.remove();
			turn.agentEl?.remove();
		}
		this.renderedTurns = keptTurns;

		// Remove any previous fork dividers before placing the new branch marker
		this.messagesEl
			?.querySelectorAll('.antidian-fork-divider')
			.forEach((el) => el.remove());

		await this.continueInForkedSession(keptTurns);
		this.updateSessionTitle();

		if (this.messagesEl) {
			const divider = this.messagesEl.createDiv({
				cls: 'antidian-fork-divider',
			});
			const icon = divider.createSpan({ cls: 'antidian-fork-divider-icon' });
			setIcon(icon, 'git-fork');
			divider.createSpan({ text: 'Forked into new conversation' });
		}

		this.focusPrompt();
		this.scrollToBottom({ force: true });
		new Notice('Forked into a new conversation.');
	}

	/**
	 * Rewinds the conversation to just before `target`, rolling back any vault
	 * edits made in `target` and later turns, and puts its prompt back in the
	 * input box for editing.
	 */
	private async undoFromTurn(target: RenderedTurn): Promise<void> {
		const idx = this.renderedTurns.indexOf(target);
		if (idx === -1) return;

		if (this.isRunning) {
			this.handleCancel();
		}

		const affected = this.renderedTurns.slice(idx);
		let revertedCount = 0;
		for (const turn of [...affected].reverse()) {
			if (turn.thinkingState?.hasUndoableChanges()) {
				const reverted = await turn.thinkingState.undoAllApplied();
				if (reverted === 0 && turn.thinkingState.hasUndoableChanges()) {
					// User cancelled confirmation dialog
					return;
				}
				revertedCount += reverted;
			}
		}

		// The session restarts below: no write from it may still be applied.
		this.rejectAllPendingApprovals();
		for (const turn of affected) {
			turn.userGroupEl.remove();
			turn.agentEl?.remove();
		}
		this.renderedTurns.splice(idx);
		this.history = this.history.slice(0, target.historyStartIndex);

		if (this.renderedTurns.length === 0) {
			this.resetSessionStats();
			this.resetEmptyState();
		}

		if (this.renderedTurns.length > 0) {
			// Earlier turns stay on screen: the new session must know them too.
			await this.continueInForkedSession(this.renderedTurns);
			this.updateSessionTitle();
		} else {
			void this.agent.resetSession();
		}
		if (target.userText) {
			this.promptBar.setText(target.userText);
			this.promptBar.focus();
		}
		if (revertedCount > 0) {
			new Notice(
				`Undid turn and reverted ${revertedCount} change${revertedCount === 1 ? '' : 's'}.`,
			);
		}
	}

	private renderUsageFooter(
		parent: HTMLElement,
		usage: {
			promptTokens: number;
			candidatesTokens: number;
			totalTokens: number;
			cachedReadTokens: number;
			cachedWriteTokens: number;
			thoughtTokens: number;
		},
	): HTMLElement {
		const footer = parent.createDiv({ cls: 'antidian-turn-usage-footer' });

		const inSpan = footer.createSpan({ cls: 'antidian-usage-item' });
		inSpan.setText(`${usage.promptTokens.toLocaleString()} in`);
		// Cached input is part of "in"; only shown when the provider reports it.
		if (usage.cachedReadTokens > 0) {
			const cached = footer.createSpan({
				cls: 'antidian-usage-item antidian-usage-cached',
				text: `${formatTokens(usage.cachedReadTokens)} cached`,
			});
			const pct =
				usage.promptTokens > 0
					? Math.round((usage.cachedReadTokens / usage.promptTokens) * 100)
					: 0;
			setTooltip(
				cached,
				`${usage.cachedReadTokens.toLocaleString()} input tokens read from cache${pct ? ` (${pct}% of input)` : ''}`,
			);
		}

		const outSpan = footer.createSpan({ cls: 'antidian-usage-item' });
		outSpan.setText(`${usage.candidatesTokens.toLocaleString()} out`);
		if (usage.thoughtTokens > 0) {
			const thought = footer.createSpan({
				cls: 'antidian-usage-item antidian-usage-thought',
				text: `${formatTokens(usage.thoughtTokens)} thinking`,
			});
			setTooltip(thought, `${usage.thoughtTokens.toLocaleString()} reasoning tokens`);
		}

		const ctxSpan = footer.createSpan({
			cls: 'antidian-usage-item antidian-usage-ctx',
		});
		ctxSpan.setText(`${formatTokens(usage.promptTokens)} ctx`);
		return footer;
	}

	private readScrollMetrics(): ScrollMetrics {
		const el = this.messagesEl;
		if (!el) {
			return { scrollTop: 0, clientHeight: 0, scrollHeight: 0 };
		}
		return {
			scrollTop: el.scrollTop,
			clientHeight: el.clientHeight,
			scrollHeight: el.scrollHeight,
		};
	}

	private updateJumpToLatestVisibility(): void {
		const btn = this.jumpToLatestBtnEl;
		if (!btn) return;
		const visible =
			Boolean(this.messagesEl) &&
			!this.rootEl?.hasClass('is-empty-session') &&
			this.scrollAnchor.shouldShowJumpButton(this.readScrollMetrics());
		btn.toggleClass('is-visible', visible);
		btn.setAttribute('aria-hidden', String(!visible));
		btn.setAttribute('tabindex', visible ? '0' : '-1');
	}

	private jumpToLatest(): void {
		const el = this.messagesEl;
		if (!el) return;
		const reducedMotion = el.win.matchMedia(
			'(prefers-reduced-motion: reduce)',
		).matches;
		this.scrollAnchor.beginProgrammaticScroll(
			this.readScrollMetrics(),
			reducedMotion ? 'instant' : 'smooth',
		);
		this.updateJumpToLatestVisibility();
		el.scrollTo({
			top: el.scrollHeight,
			behavior: reducedMotion ? 'auto' : 'smooth',
		});
	}

	private scrollToBottom(options?: { force?: boolean }): void {
		const el = this.messagesEl;
		if (!el) return;
		if (!options?.force && !this.scrollAnchor.isSticky()) {
			this.updateJumpToLatestVisibility();
			return;
		}
		el.scrollTop = el.scrollHeight;
		this.scrollAnchor.beginProgrammaticScroll(
			this.readScrollMetrics(),
			'instant',
		);
		this.updateJumpToLatestVisibility();
	}
}
