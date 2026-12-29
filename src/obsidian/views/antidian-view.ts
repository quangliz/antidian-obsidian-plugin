import {
	Component,
	HoverParent,
	HoverPopover,
	ItemView,
	Notice,
	Scope,
	TFile,
	ViewStateResult,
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
import { Agent, AgentStepEvent } from '../../core/agent';
import {
	sentFilesFromMedia,
	TurnSentRecorder,
	type TurnSentRecord,
} from '../../core/sessions/sent-to-model';
import {
	findSavedTurn,
	findTranscriptTurn,
	recordFromTimeline,
	savedTurnFromRecord,
} from '../../core/sessions/turn-trace';
import type { SavedTurn } from '../../core/types/sessions';
import { TurnTraceModal } from './trace-modal';
import { createButton, createCallout } from './ui';
import type { ConversationRuntime } from '../../core/conversation-runtime';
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
import { onNextFrame } from './next-frame';
import { StreamRenderLoop } from './stream-render-loop';
import { TypewriterPacer, findStableMarkdownBoundary, hideOpenChartBlock } from './stream-pacing';
import { ScrollAnchor, type ScrollMetrics } from './scroll-anchor';
import { nextPermissionMode } from './mode-cycle';
import {
	detectSentChips,
	isClearCommand,
	parseUserMessage,
	selectionChipLabel,
	slashCommandPrompt,
	type SentSelection,
} from './user-message-format';
import { mentionsOf, segmentPrompt, type PromptChip } from './prompt-chips';
import logoUrl from '../../../assets/logo-hero.png';
import { formatForkedTitle, UNTITLED_SESSION } from './session-format';
import { attachmentLabel } from './attachments';
import { FindBar } from './find-bar-view';
import { renderTabMark } from './tab-mark';
import { describeTab, savedConversation, type TabActivity } from './tab-state';
import { notifyAway } from '../desktop-notification';
import { rewindConversationIndex } from '../../core/sessions/conversation-index';
import { chooseRewind } from './rewind-modal';
import { summarizeHistoryEntry } from './rewind-format';
import {
	historyEntriesForTurns,
	toolNameOfCall,
	writePathsOfCall,
	type ChangeHistoryEntry,
	type ReplayedTurnWrites,
} from '../../core/transactions';
import {
	mergeStoredTraces,
	sumReplayedUsage,
	nativeForkDividerIndex,
	storedTurnsToReplayedMessages,
} from '../../core/sessions/trace';
import {
	deleteAgySessionData,
	forkedTurnsToReplayedMessages,
	loadAgyTranscriptTurns,
} from '../../core/sessions/transcript';
import type { StoredTurnTrace } from '../../core/types/sessions';
import { PromptBarView, type MentionableConversation, type SelectionSnippet } from './prompt-bar-view';
import { parseMentionedConversations } from '../../core/context/compiler';
import { TurnQueueManager, type QueuedTurnPayload } from '../../core/context/turn-queue';
import { resolveVisibleSelections, type VisibleSelectionContext } from '../../core/context/selection';
import { ResponseQuotePopover } from './response-quote-popover';
import { SignInView } from './sign-in-view';
import { ElicitationCardView } from './elicitation-card-view';
import { PermissionCardView } from './permission-card-view';
import { SideChatCardView } from './side-chat-card-view';
import { forgetSideThreads, parseSideThreadIndex, recordSideThread, removeSideThread } from '../../core/side-chat/threads';
import { resolveAuxAppDataDir } from '../../core/models/app-data-dir';
import { PendingChangesBarView } from './pending-changes-bar-view';
import {
	blockedContinuePrompt,
	blockedToolsReply,
	describeBlockedTools,
	isVaultMcpServer,
} from '../../core/models/tool-permissions';
import type { BlockedTool } from '../../core/types/permissions';
import { ThinkingStateView } from './thinking-state-view';
import { linkifyCodeWikilinks, markTableWrappers, registerInternalLinkHandlers } from './note-link';
import { renderUntrustedMarkdown } from './untrusted-markdown';
import { ANTIDIAN_ICON } from '../icon';

export const ANTIDIAN_VIEW_TYPE = 'antidian-sidebar';

/** User messages taller than this many lines auto-collapse with a toggle. */
const USER_MESSAGE_MAX_LINES = 5;
/** Least time between two renders of a streamed answer. */
const STREAM_RENDER_INTERVAL_MS = 33;
/** Longest stretch of work when reopening a conversation before Obsidian gets a turn. */
const REPLAY_SLICE_MS = 12;

interface RenderedTurn {
	userGroupEl: HTMLElement;
	agentEl?: HTMLElement;
	userText: string;
	/** Ranges of `userText` that name a note, source, command, or conversation (not known once reopened). */
	chips?: PromptChip[];
	agentText?: string;
	historyStartIndex: number;
	thinkingState?: ThinkingStateView;
	/** agy's id of the turn's last message: the CLI can fork right after this turn. */
	messageId?: string;
	/** When the message was sent (ms); for a reopened turn, when agy logged it. */
	startedAt?: number;
	/** A reopened turn's times and writes, to find its changes in the history (its rows hold no change IDs). */
	replayed?: { sentAt?: number; endedAt?: number; paths: string[] };
}

/** A fork waiting to be recorded in `sessionForks` once its session has an ID. */
interface PendingFork {
	parentId: string;
	title?: string;
	parentTurnCount: number;
	native?: boolean;
	/** Set while `session/fork` runs: the child's ID arrives before we know it was native. */
	forking?: boolean;
}

export class AntidianView extends ItemView implements HoverParent {
	hoverPopover: HoverPopover | null = null;
	private plugin: AntidianPlugin;
	private contextService: ContextService;
	private agent: Agent;
	/** This tab's own `agy` process, MCP server, and staged changes. */
	private readonly runtime: ConversationRuntime;
	private tabStripEl: HTMLElement | null = null;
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
	/** Settles once `loadingSession` is open (true), or failed or was left (false). */
	private sessionLoad: Promise<boolean> | null = null;
	/** The conversation Obsidian saved for this tab, until the tab is shown and the backend ready. */
	private savedSession: AcpSessionSummary | null = null;
	/** What this tab last asked Obsidian to save (see getState). */
	private savedState = '';
	/** Title of a resumed session, kept until the CLI reports one of its own. */
	private resumedTitle: string | null = null;
	private promptBar!: PromptBarView;
	private responseQuotePopover: ResponseQuotePopover | null = null;
	/** The same selection actions over side question answers. */
	private sideQuotePopover: ResponseQuotePopover | null = null;
	/** Docked interactive question/poll card shown above the prompt bar. */
	private elicitationCard: ElicitationCardView | null = null;
	/** Docked card asking whether a tool call may run. */
	private permissionCard: PermissionCardView | null = null;
	private sideChatCard: SideChatCardView | null = null;
	/** Docked bar showing pending Ask-mode writes across turns. */
	private pendingChangesBar: PendingChangesBarView | null = null;
	/** Last pending change jumped to, for cycling next/prev. */
	private lastReviewedCallId: string | null = null;
	/** Trace of the current/last turn; holds any pending write approvals. */
	private activeThinking: ThinkingStateView | null = null;
	private renderedTurns: RenderedTurn[] = [];
	/** Saved turn timings of the conversation opened from history. */
	private replaySavedTurns: SavedTurn[] = [];
	/** This vault's conversations for `@`, most recent first (refreshed as the menu opens). */
	private mentionableConversations: MentionableConversation[] = [];
	private conversationsLoading: Promise<boolean> | null = null;
	/** Conversations a reopened conversation mentioned, to show its `@` chips again. */
	private replayedMentions: Array<{ title: string; id: string }> = [];
	/** A message submitted while a turn runs; sent when that turn ends. */
	private readonly turnQueue = new TurnQueueManager();
	/** Pending fork parent info, saved once the new forked ACP session gets an ID. */
	private pendingForkParent: PendingFork | null = null;

	private rootEl: HTMLElement | null = null;
	private heroTitleEl: HTMLElement | null = null;
	private topNavEl: HTMLElement | null = null;
	private centerContainerEl: HTMLElement | null = null;
	private messagesEl: HTMLElement | null = null;
	private jumpToLatestBtnEl: HTMLButtonElement | null = null;
	private scrollAnchor = new ScrollAnchor();
	private findBar: FindBar | null = null;
	private messagesResizeObserver: ResizeObserver | null = null;

	private history: Message[] = [];
	private running = false;

	/** Whether an answer is coming in this tab; other tabs show it in their tab list. */
	private get isRunning(): boolean {
		return this.running;
	}

	private set isRunning(value: boolean) {
		if (this.running === value) return;
		this.running = value;
		if (!value) {
			if (!this.isOnScreen()) this.unseen = true;
			this.notifyAway();
		}
		this.saveState();
		this.plugin.notifyTabsChanged();
	}
	/** An answer ended while this tab was out of sight. */
	private unseen = false;
	/** Questions and permission requests open in this tab. */
	private asking = 0;
	/** A tab is being opened for a conversation chosen here. */
	private openingTab = false;
	/** Edits waiting for review, as the tab lists last showed it. */
	private shownPendingEdits = 0;
	private turnToken = 0;
	/** Counts sent messages: a message sent into a running turn (steer) takes the turn over. */
	private turnSeq = 0;
	/** Set once this tab has asked the backend to start (see whenShown). */
	private connectRequested = false;
	/**
	 * Owns what the messages on screen render and register (Markdown children,
	 * traces, their timers). Replaced when the messages are cleared, so a tab
	 * kept open across many conversations does not keep the old ones alive.
	 */
	private conversationComponent: Component | null = null;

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
		this.runtime = plugin.claimRuntime(this);
		this.agent = this.runtime.agent;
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
				this.provider.getContextUsage(),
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
		return this.runtime ? this.currentTitle() : 'Antidian';
	}

	/** This tab's conversation backend (its session, title, and context use). */
	private get provider() {
		return this.runtime.provider;
	}

	/** The conversation open in this tab, or opening; null for a new one that has not started. */
	public getSessionId(): string | null {
		return this.openingSession()?.sessionId ?? this.provider.getSessionId();
	}

	private openingSession(): AcpSessionSummary | null {
		return this.loadingSession ?? this.savedSession;
	}

	/**
	 * Obsidian keeps this with the tab, so the conversation is open again after
	 * a restart, "Undo close tab", or a change of workspace layout.
	 */
	getState(): Record<string, unknown> {
		const state = super.getState();
		if (!this.runtime) return state;
		// A session nobody has written in is not worth coming back to.
		const written = this.openingSession() !== null || this.renderedTurns.length > 0;
		const sessionId = written ? this.getSessionId() : null;
		return sessionId ? { ...state, sessionId, title: this.currentTitle() } : state;
	}

	async setState(state: unknown, result: ViewStateResult): Promise<void> {
		await super.setState(state, result);
		const saved = savedConversation(state);
		if (!saved || saved.sessionId === this.getSessionId() || this.isBusy()) return;
		if (this.plugin.conversations.data.deletedSessions?.includes(saved.sessionId)) return;
		// A copy of a tab ("Split right") starts empty: a conversation is open once.
		if (this.plugin.findViewWithSession(saved.sessionId, this)) return;
		this.savedSession = saved;
		this.updateSessionTitle();
		this.whenShown();
	}

	/** Opens the conversation Obsidian saved for this tab, once it can be loaded and seen. */
	private openSavedSession(): void {
		if (!this.savedSession || !this.isOnScreen()) return;
		if (this.plugin.antigravityProvider.getConnection().status !== 'ready') return;
		void this.switchSession(this.savedSession);
	}

	/** Has Obsidian save the tab when the conversation in it, or its title, changed. */
	private saveState(): void {
		const { sessionId, title } = this.getState();
		const state = JSON.stringify([sessionId, title]);
		if (state === this.savedState) return;
		this.savedState = state;
		this.app.workspace.requestSaveLayout();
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

	/** Whether an answer is still coming. */
	public isAnswering(): boolean {
		return this.isRunning;
	}

	/** Stops the answer that is coming, as the Stop button does. */
	public stopAnswer(): void {
		this.handleCancel();
	}

	/**
	 * Sends a prompt from outside the prompt bar (the API, prompt buttons) and
	 * resolves with the answer once the turn ends. Refuses while an answer is
	 * still coming, rather than queue behind it.
	 */
	public async sendExternalPrompt(
		text: string,
		options: { newConversation?: boolean } = {},
	): Promise<{ answer: string }> {
		if (this.isRunning) {
			throw new Error('Antidian is still answering. Try again when it finishes.');
		}
		if (options.newConversation) this.startNewSession();
		else if (!(await this.sessionOpened())) throw new Error('The conversation could not be opened.');
		const before = this.renderedTurns.length;
		await this.handleSend(text, []);
		const turn = this.renderedTurns.length > before ? this.renderedTurns[before] : undefined;
		return { answer: turn?.agentText ?? '' };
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

	/** Finds text in this conversation. Obsidian's **Search current file** (Ctrl/Cmd+F) calls it on the active view. */
	public showSearch(): void {
		if (this.renderedTurns.length > 0) this.findBar?.open();
	}

	private scrollToMatch(match: Range): void {
		const el = this.messagesEl;
		if (!el) return;
		// A long message of the user's shows only its first lines.
		const message = match.startContainer.parentElement?.closest('.antidian-message-user-text.is-clamped');
		message?.parentElement?.querySelector<HTMLElement>('.antidian-user-expand-btn')?.click();
		// Stay here while an answer streams in below.
		this.scrollAnchor.detach();
		const at = match.getBoundingClientRect();
		const view = el.getBoundingClientRect();
		if (at.top < view.top || at.bottom > view.bottom) el.scrollTop += at.top - view.top - view.height / 3;
		this.updateJumpToLatestVisibility();
	}

	/** Opens the conversation list with search focused. */
	public openSessionSearch(): void {
		if (!this.sessionMenu || !this.sessionSearchBtnEl) return;
		this.modelMenuController.closeMenu();
		this.sessionMenu.openSearch(this.sessionSearchBtnEl);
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
			// Says why when the open note is an ignored one.
			if (!this.plugin.ignoreFile.refuses(this.contextService.getActiveContext().ignoredFile)) {
				new Notice('No active note to toggle.');
			}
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

		// Obsidian binds Mod+Enter (open link in new tab) app-wide, before the
		// prompt bar's own key handler: claim it here while typing a message.
		this.scope = new Scope(this.app.scope);
		this.scope.register(['Mod'], 'Enter', (evt) =>
			this.promptBar?.handleModEnter(evt) === true ? false : undefined,
		);

		this.unsubscribeSessionInfo =
			this.provider.onSessionInfoChange(() => {
				this.recordPendingForkIfReady();
				this.plugin.notifyTabsChanged();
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

		this.registerDomEvent(this.contentEl.ownerDocument, 'click', (evt: MouseEvent) => {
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

		// Obsidian restores tabs out of sight too; those connect once shown.
		this.registerEvent(this.app.workspace.on('layout-change', () => this.whenShown()));
		this.registerEvent(this.app.workspace.on('active-leaf-change', () => this.whenShown()));
		this.whenShown();
		window.requestAnimationFrame(() => this.whenShown());
	}

	onResize(): void {
		this.whenShown();
	}

	private isOnScreen(): boolean {
		const el = this.containerEl;
		return el.isConnected && el.isShown() && el.clientWidth > 0 && el.clientHeight > 0;
	}

	/**
	 * Runs whenever this tab may have come into sight or changed size. The first
	 * time it is on screen, it starts the backend: the `agy` process holds a few
	 * hundred MB, so it does not start for a tab nobody looks at.
	 */
	private whenShown(): void {
		if (!this.rootEl || !this.isOnScreen()) return;
		if (this.unseen) {
			this.unseen = false;
			this.plugin.notifyTabsChanged();
		}
		this.updateSessionColumn();
		this.openSavedSession();
		if (this.connectRequested) return;
		this.connectRequested = true;
		void this.connect();
	}

	/** Checks the backend again, for a tab that already did: another CLI was chosen. */
	public reconnect(): void {
		if (this.connectRequested) void this.connect();
	}

	/** Fits the conversation column to this tab's width and the user's choice. */
	public updateSessionColumn(): void {
		this.sessionMenu?.updateColumn();
	}

	async onClose(): Promise<void> {
		// Cancel any active run and pending write approvals so nothing hangs after close.
		this.turnToken++;
		this.elicitationCard?.cancel();
		this.permissionCard?.cancel();
		if (this.sideChatCard?.isOpen()) this.sideChatCard.close();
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
		this.sessionMenu?.removeColumn();
		this.sessionSearchBtnEl = null;
		this.messagesResizeObserver?.disconnect();
		this.messagesResizeObserver = null;
		this.findBar?.close();
		this.findBar = null;
		this.scrollAnchor.reset();
		this.jumpToLatestBtnEl = null;
		this.responseQuotePopover?.destroy();
		this.responseQuotePopover = null;
		this.sideQuotePopover?.destroy();
		this.sideQuotePopover = null;
		this.promptBar?.destroy();
		this.modelMenuController.closeMenu();
		this.contentEl.empty();
		this.tabStripEl = null;
		this.plugin.releaseRuntime(this, this.runtime);
	}

	private renderTopNav(): void {
		if (!this.rootEl) return;
		this.topNavEl = this.rootEl.createDiv({ cls: 'antidian-top-nav' });

		const vaultName = this.app.vault.getName() || 'Antidian';
		this.sessionMenu = new SessionMenuController(this.rootEl, {
			getVaultName: () => vaultName,
			listSessions: async () => {
				const deleted = new Set(this.plugin.conversations.data.deletedSessions ?? []);
				// The same list from any backend: ask the one already running, not this tab's own.
				const sessions = await this.plugin.antigravityProvider.listSessions();
				return deleted.size > 0
					? sessions.filter((s) => !deleted.has(s.sessionId))
					: sessions;
			},
			getCurrentSessionId: () => this.getSessionId(),
			getSessionForks: () => this.plugin.conversations.data.sessionForks ?? {},
			getSessionTitles: () => this.plugin.conversations.data.sessionTitles ?? {},
			getSideThreads: () => parseSideThreadIndex(this.plugin.conversations.data.sideThreads),
			onSelectSideThread: (session, threadId) => void this.openSideThread(session, threadId),
			onDeleteSideThread: (sessionId, threadId) => this.deleteSideThread(sessionId, threadId),
			loadDrawerWidth: () => {
				const width = this.plugin.settings.sessionDrawerWidth;
				return typeof width === 'number' && Number.isFinite(width) ? width : null;
			},
			saveDrawerWidth: (width) => {
				this.plugin.settings.sessionDrawerWidth = width ?? undefined;
				void this.plugin.saveSettings();
			},
			getDeletedSessions: () => this.plugin.conversations.data.deletedSessions ?? [],
			getPinnedSessions: () => this.plugin.conversations.data.pinnedSessions ?? [],
			setPinnedSessions: (ids) => {
				this.plugin.conversations.data.pinnedSessions = ids.length > 0 ? ids : undefined;
				this.plugin.conversations.saveSoon();
				this.plugin.notifyTabsChanged();
			},
			getOpenTabs: () => {
				const open = new Map<string, { title: string; activity: TabActivity }>();
				for (const view of this.plugin.listViews()) {
					const id = view.getSessionId();
					if (id) open.set(id, { title: view.tabTitle(), activity: view.activity() });
				}
				return open;
			},
			isColumnOn: () =>
				this.plugin.settings.sessionColumn === true &&
				// Listing conversations would install the CLI; once shown, the column stays.
				(this.plugin.antigravityProvider.getConnection().status === 'ready' ||
					this.rootEl?.hasClass('has-session-column') === true),
			setColumnOn: (on) => this.plugin.setSessionColumn(on),
			onColumnShown: (shown) => {
				listBtn.toggleClass('is-active', shown);
				listBtn.setAttribute('aria-expanded', String(shown));
			},
			focusPrompt: () => this.focusPrompt(),
			onSelectSession: (session) => void this.showSession(session),
			onNewSession: () => {
				if (this.isBusy()) void this.plugin.openConversationTab(this);
				else this.startNewSession();
			},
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
		const listBtn = addDrawerButton('panel-left', `Conversations in ${vaultName}`, false);
		this.sessionSearchBtnEl = addDrawerButton(
			'search',
			'Search conversations',
			true,
		);

		this.sessionTitleEl = this.topNavEl.createSpan({ cls: 'antidian-nav-title' });
		// With several tabs open, their list takes the title's place in this row.
		this.tabStripEl = this.topNavEl.createDiv({
			cls: 'antidian-tab-strip',
			attr: { role: 'tablist', 'aria-label': 'Conversation tabs' },
		});
		this.updateSessionTitle();

		// Right after the last tab (or the title, with one tab), as in a tab bar.
		const newTabBtn = this.topNavEl.createEl('button', { cls: 'antidian-nav-btn antidian-new-tab-btn' });
		setIcon(newTabBtn, 'square-plus');
		setTooltip(newTabBtn, 'New conversation tab');
		newTabBtn.onclick = () => {
			this.sessionMenu?.close();
			void this.plugin.openConversationTab(this);
		};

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
		const provider = this.provider;
		const sessionId = provider.getSessionId() ?? undefined;
		const title =
			(sessionId ? this.plugin.conversations.data.sessionTitles?.[sessionId]?.trim() : undefined) ||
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

	/** The title shown for this conversation in the nav bar and the tab list. */
	private currentTitle(): string {
		const provider = this.provider;
		const opening = this.openingSession();
		const currentId = this.getSessionId();
		const customTitle = currentId
			? this.plugin.conversations.data.sessionTitles?.[currentId]?.trim()
			: undefined;
		return opening
			? (customTitle || opening.title || UNTITLED_SESSION)
			: (customTitle ||
				provider.getSessionTitle() ||
				this.resumedTitle ||
				(currentId && this.history.length > 0
					? UNTITLED_SESSION
					: 'New chat'));
	}

	private updateSessionTitle(): void {
		if (!this.sessionTitleEl) return;
		const title = this.currentTitle();
		this.sessionTitleEl.setText(title);
		this.sessionTitleEl.setAttribute('title', title);
		this.sessionTitleEl.toggleClass('is-loading', !!this.loadingSession);
		// Obsidian's tab header and tooltip read getDisplayText(); it has no public refresh.
		(this.leaf as unknown as { updateHeader?: () => void }).updateHeader?.();
		this.saveState();
		this.plugin.notifyTabsChanged();
	}

	/** Shows changes in any open tab: in the tab list, and in the conversation column. */
	public refreshTabs(): void {
		this.refreshTabStrip();
		this.sessionMenu?.conversationsChanged();
	}

	/** What this tab needs from the user; the other tabs show it. */
	public activity(): TabActivity {
		return {
			asking: this.asking > 0,
			pendingEdits: this.pendingApprovalCount(),
			answering: this.isRunning,
			unseen: this.unseen,
		};
	}

	/** Whether leaving this conversation would stop an answer or reject edits still to review. */
	private isBusy(): boolean {
		return this.isRunning || this.pendingApprovalCount() > 0;
	}

	/** Marks this tab as waiting for the user while `ask` is open. */
	private async whileAsking<T>(ask: () => Promise<T>): Promise<T> {
		this.asking++;
		this.notifyAway();
		this.plugin.notifyTabsChanged();
		try {
			return await ask();
		} finally {
			this.asking--;
			this.plugin.notifyTabsChanged();
		}
	}

	/** Tells a user who is in another app what this tab needs. */
	private notifyAway(): void {
		if (this.plugin.settings.desktopNotifications === false) return;
		// Afterwards: a queued message may start the next answer in the same moment.
		window.setTimeout(() => {
			const mark = describeTab({ ...this.activity(), unseen: true });
			if (!mark || mark.state === 'answering' || !this.containerEl.isConnected) return;
			notifyAway(this.currentTitle(), mark.label, `antidian-${this.getSessionId() ?? ''}`, () => {
				this.containerEl.win.focus();
				void this.plugin.revealView(this);
			});
		}, 0);
	}

	/** Closes this tab, asking first when that would reject edits the user has not decided on. */
	private async closeTab(): Promise<void> {
		const count = this.pendingApprovalCount();
		if (
			count > 0 &&
			!(await confirmAction(this.app, {
				title: 'Close this conversation tab?',
				message: `${count === 1 ? '1 edit still waits' : `${count} edits still wait`} for your review in "${this.tabTitle()}". Closing the tab rejects ${count === 1 ? 'it' : 'them'}.`,
				cta: 'Close and reject',
			}))
		) {
			return;
		}
		this.leaf.detach();
	}

	/**
	 * Lists the open conversation tabs under the nav bar when there is more
	 * than one: their titles, what each one needs, and a way to close them.
	 */
	private refreshTabStrip(): void {
		const strip = this.tabStripEl;
		if (!strip) return;
		const views = this.plugin.listViews();
		const several = views.length > 1;
		strip.empty();
		strip.toggle(several);
		this.sessionTitleEl?.toggle(!several);
		strip.parentElement?.toggleClass('has-tabs', several);
		if (!several) return;
		views.forEach((view, index) => {
			const isSelf = view === this;
			const title = view.tabTitle();
			const tab = strip.createDiv({
				cls: 'antidian-tab' + (isSelf ? ' is-active' : ''),
				attr: {
					role: 'tab',
					'aria-selected': String(isSelf),
					tabindex: isSelf ? '-1' : '0',
				},
			});
			if (view.loadingSession) tab.addClass('is-loading');
			renderTabMark(tab, view.activity());
			tab.createSpan({ cls: 'antidian-tab-title', text: title });
			setTooltip(tab, isSelf ? title : `${title} (middle-click to close)`);
			if (!isSelf) {
				const open = () => void this.plugin.revealView(view);
				tab.addEventListener('click', open);
				tab.addEventListener('keydown', (evt) => {
					if (evt.key === 'Enter' || evt.key === ' ') {
						evt.preventDefault();
						open();
					}
				});
			}
			// Middle-click closes any tab; only the active one shows a close button.
			tab.addEventListener('auxclick', (evt) => {
				if (evt.button !== 1) return;
				evt.preventDefault();
				void view.closeTab();
			});
			if (!isSelf) return;
			const close = tab.createEl('button', {
				cls: 'clickable-icon antidian-tab-close',
				attr: { 'aria-label': `Close ${title}` },
			});
			setIcon(close, 'x');
			close.addEventListener('click', (evt) => {
				evt.stopPropagation();
				void view.closeTab();
			});
		});
	}

	/** Short title for the tab list. */
	public tabTitle(): string {
		return this.currentTitle();
	}

	private renameSession(sessionId: string, newTitle: string): void {
		const trimmed = newTitle.trim();
		if (!trimmed) return;
		const titles = { ...(this.plugin.conversations.data.sessionTitles ?? {}) };
		titles[sessionId] = trimmed;
		this.plugin.conversations.data.sessionTitles = titles;
		this.plugin.conversations.saveSoon();

		if (this.provider.getSessionId() === sessionId) {
			this.resumedTitle = trimmed;
			this.updateSessionTitle();
		}
		this.plugin.notifyTabsChanged();
	}

	/** Opens conversation `session` (or the tab that has it), then its side thread. */
	private async openSideThread(session: AcpSessionSummary, threadId: string): Promise<void> {
		const view = await this.showSession(session);
		await view?.reopenSideThread(threadId);
	}

	public async reopenSideThread(threadId: string): Promise<void> {
		await this.sideChatCard?.reopen(threadId);
	}

	/** Forgets a side thread and deletes its `agy` data; closes it if shown. */
	private async deleteSideThread(mainId: string, threadId: string): Promise<void> {
		this.plugin.conversations.data.sideThreads = removeSideThread(
			parseSideThreadIndex(this.plugin.conversations.data.sideThreads), mainId, threadId,
		);
		await this.plugin.conversations.save();
		for (const view of this.plugin.listViews()) {
			if (view.sideChatCard?.shownThreadId() === threadId) view.sideChatCard.close();
		}
		this.plugin.notifyTabsChanged();
		void deleteAgySessionData(threadId, resolveAuxAppDataDir());
	}

	/** Remembers a side thread of conversation `mainId` so it can be reopened. */
	private recordSideThread(mainId: string, threadId: string, question: string): void {
		const { index, dropped } = recordSideThread(
			parseSideThreadIndex(this.plugin.conversations.data.sideThreads), mainId, threadId, question,
		);
		this.plugin.conversations.data.sideThreads = index;
		this.plugin.conversations.saveSoon();
		for (const id of dropped) void deleteAgySessionData(id, resolveAuxAppDataDir());
		this.plugin.notifyTabsChanged();
	}

	private async deleteSession(sessionId: string): Promise<void> {
		const deleted = new Set(this.plugin.conversations.data.deletedSessions ?? []);
		deleted.add(sessionId);
		this.plugin.conversations.data.deletedSessions = [...deleted];

		if (this.plugin.conversations.data.sessionTitles?.[sessionId]) {
			const titles = { ...this.plugin.conversations.data.sessionTitles };
			delete titles[sessionId];
			this.plugin.conversations.data.sessionTitles = titles;
		}
		if (this.plugin.conversations.data.pinnedSessions?.includes(sessionId)) {
			const pinned = this.plugin.conversations.data.pinnedSessions.filter((id) => id !== sessionId);
			this.plugin.conversations.data.pinnedSessions = pinned.length > 0 ? pinned : undefined;
		}
		if (this.plugin.conversations.data.sessionForks?.[sessionId]) {
			const forks = { ...this.plugin.conversations.data.sessionForks };
			delete forks[sessionId];
			this.plugin.conversations.data.sessionForks = forks;
		}

		// Its side threads go with it.
		const sides = forgetSideThreads(parseSideThreadIndex(this.plugin.conversations.data.sideThreads), sessionId);
		this.plugin.conversations.data.sideThreads = sides.index;

		await this.plugin.conversations.save();
		void deleteAgySessionData(sessionId);
		void this.plugin.savedTurns.remove(sessionId);
		for (const id of sides.dropped) void deleteAgySessionData(id, resolveAuxAppDataDir());

		for (const view of this.plugin.listViews()) {
			if (view.getSessionId() === sessionId) view.startNewSession();
		}
		this.plugin.notifyTabsChanged();
		new Notice('Conversation deleted.');
	}

	/**
	 * Shows a stored conversation: in the tab that has it, in this one, or in a
	 * new one while leaving this conversation would stop its answer or reject
	 * edits. Returns the tab that shows it, or null when it could not be opened.
	 */
	private async showSession(session: AcpSessionSummary): Promise<AntidianView | null> {
		const { sessionId } = session;
		if (sessionId === this.getSessionId()) return this;
		// Two `agy` processes must not continue one session: show the tab that has it.
		const openIn = this.plugin.findViewWithSession(sessionId, this);
		if (openIn) {
			this.sessionMenu?.close();
			await this.plugin.revealView(openIn);
			return openIn;
		}
		// A double click must not open it in two tabs.
		if (this.openingTab) return null;
		if (!this.isBusy()) return (await this.switchSession(session)) ? this : null;
		this.openingTab = true;
		const view = await this.plugin.openConversationTab(this).finally(() => (this.openingTab = false));
		return (await view?.switchSession(session)) ? view : null;
	}

	/** Loads a stored conversation into this tab; resolves whether it is open now. */
	private switchSession(session: AcpSessionSummary): Promise<boolean> {
		this.savedSession = null;
		const load = this.loadStoredSession(session).finally(() => {
			if (this.sessionLoad === load) this.sessionLoad = null;
		});
		this.sessionLoad = load;
		return load;
	}

	private async loadStoredSession(session: AcpSessionSummary): Promise<boolean> {
		const myToken = ++this.turnToken;
		this.clearQueuedPrompt();
		this.promptBar?.resetPromptHistory();
		this.elicitationCard?.cancel();
		this.permissionCard?.cancel();
		this.rejectAllPendingApprovals();
		this.activeThinking = null;
		this.loadingSession = session;
		if (this.sideChatCard?.isOpen()) this.sideChatCard.close();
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
			const [replayed, stored, timings] = await Promise.all([
				this.agent.loadSession(session.sessionId),
				loadAgyTranscriptTurns(session.sessionId).catch(() => []),
				this.plugin.savedTurns.load(session.sessionId),
			]);
			if (myToken !== this.turnToken) return false;
			this.replaySavedTurns = timings;
			this.replayedMentions = stored.flatMap((t) => parseMentionedConversations(t.timeline?.contextText));
			this.agent.rememberMentionedConversations(this.replayedMentions);
			const childMessages = mergeStoredTraces(replayed, stored);
			const prefixMessages = await this.resolveForkPrefixMessages(
				session.sessionId,
				stored,
			);
			if (myToken !== this.turnToken) return false;
			loadingEl?.remove();
			this.history = [];
			this.resetSessionStats();
			const usage = sumReplayedUsage(childMessages);
			this.sessionPromptTokens = usage.total.promptTokens;
			this.sessionCandidateTokens = usage.total.candidatesTokens;
			this.sessionTotalTokens = usage.total.totalTokens;
			this.sessionCachedReadTokens = usage.total.cachedReadTokens;
			this.sessionThoughtTokens = usage.total.thoughtTokens;
			this.lastTurnPromptTokens = usage.last?.promptTokens ?? 0;
			const fork = this.plugin.conversations.data.sessionForks?.[session.sessionId];
			const customTitle =
				this.plugin.conversations.data.sessionTitles?.[session.sessionId];
			this.resumedTitle =
				customTitle?.trim() ||
				(fork ? formatForkedTitle(session, fork) : (session.title ?? null));
			await this.renderReplayedHistory([...prefixMessages, ...childMessages], {
				forkDividerAt:
					prefixMessages.length > 0
						? prefixMessages.length
						: fork?.native
							? nativeForkDividerIndex(childMessages, fork.parentTurnCount)
							: undefined,
			});
			return myToken === this.turnToken;
		} catch (err) {
			if (myToken !== this.turnToken) return false;
			loadingEl?.remove();
			this.resetEmptyState();
			new Notice(
				`Could not open session: ${err instanceof Error ? err.message : String(err)}`,
			);
			return false;
		} finally {
			if (myToken === this.turnToken) {
				this.loadingSession = null;
				this.updateSessionTitle();
				this.focusPrompt();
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

		const fork = this.plugin.conversations.data.sessionForks?.[sessionId];
		// The CLI's own history of a native fork already starts with the parent's turns.
		if (fork?.native) return [];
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
		// A long conversation renders in slices, so opening it never freezes
		// Obsidian; opening another one (or a new chat) meanwhile stops it.
		const myToken = this.turnToken;
		let sliceStart = performance.now();
		for (let i = 0; i < messages.length; i++) {
			if (performance.now() - sliceStart > REPLAY_SLICE_MS) {
				this.scrollToBottom({ force: true });
				await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
				if (myToken !== this.turnToken || !this.messagesEl) return;
				sliceStart = performance.now();
			}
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
					...(message.timestamp && Number.isFinite(Date.parse(message.timestamp))
						? { startedAt: Date.parse(message.timestamp) }
						: {}),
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
				if (lastTurn && message.messageId) lastTurn.messageId = message.messageId;
				if (message.events && message.events.length > 0) {
					const trace = this.renderReplayedTrace(agentMsg, message.events, message.durationMs);
					if (lastTurn && !lastTurn.thinkingState) lastTurn.thinkingState = trace;
				}
				const timeline = message.timeline;
				const userMessage = messages
					.slice(0, i)
					.reverse()
					.find((m) => m.role === 'user');
				// agy logged the user's message at this time; Antidian saved the turn just before.
				const loggedAt = timeline?.startedAt ?? (message.timestamp ? Date.parse(message.timestamp) : undefined);
				const saved = findSavedTurn(this.replaySavedTurns, Number.isFinite(loggedAt) ? loggedAt : undefined);
				if (lastTurn) {
					// A saved turn stands for one turn only: a neighbor without one must not borrow it.
					const isTaken = this.renderedTurns.some((t) => t !== lastTurn && t.replayed?.sentAt === saved?.startedAt);
					const own = isTaken ? undefined : saved;
					const loggedEnd =
						lastTurn.startedAt !== undefined && message.durationMs !== undefined
							? lastTurn.startedAt + message.durationMs
							: undefined;
					lastTurn.replayed = {
						sentAt: own?.startedAt ?? lastTurn.replayed?.sentAt,
						endedAt: own?.endedAt ?? loggedEnd ?? lastTurn.replayed?.endedAt,
						paths: [...(lastTurn.replayed?.paths ?? []), ...this.writePathsOfReplayedEvents(message.events ?? [])],
					};
				}
				const isLastAnswer = !messages.slice(i + 1).some((m) => m.role === 'agent');
				const answerEl = agentMsg.createDiv({ cls: 'antidian-answer-body' });
				await renderUntrustedMarkdown(this.app, message.text, answerEl, '', this.messagesComponent());
				linkifyCodeWikilinks(this.app, answerEl, '');
				markTableWrappers(answerEl);
				if (saved?.stopped) {
					answerEl.createEl('p', { text: 'Stopped', cls: 'antidian-stopped-text' });
				}
				if (saved?.blocked?.length) {
					this.renderBlockedNotice(agentMsg, saved.blocked, { withContinue: isLastAnswer });
				}
				this.renderAgentFooterRow(agentMsg, {
					copyText: message.text,
					promptText: lastTurn?.userText,
					timestamp: message.timestamp,
					usage: message.usage,
					onFork: lastTurn ? () => void this.forkFromTurn(lastTurn) : undefined,
					onInspect: timeline
						? () =>
								new TurnTraceModal(
									this.app,
									recordFromTimeline(
										{
											userText: userMessage?.text ?? lastTurn?.userText ?? '',
											media: sentFilesFromMedia(userMessage?.media ?? []),
										},
										timeline,
										{ timing: saved },
									),
								).open()
						: undefined,
				});
			}
		}
		this.scrollToBottom({ force: true });
	}

	/**
	 * Opens a finished turn's trace. agy's transcript adds the real model calls
	 * and their tokens; without it (not written yet, or unreadable) the trace
	 * estimates them from this run's record.
	 */
	private async openLiveTrace(live: TurnSentRecord, sessionId: string | null): Promise<void> {
		let record = live;
		if (sessionId) {
			const turns = await loadAgyTranscriptTurns(sessionId).catch(() => []);
			const turn = findTranscriptTurn(turns, live.startedAt, live.userText);
			if (turn?.timeline) record = recordFromTimeline({ userText: live.userText }, turn.timeline, { live });
		}
		new TurnTraceModal(this.app, record).open();
	}

	/** Rebuilds a stored turn's reasoning and tool trace with the live trace view. */
	private renderReplayedTrace(
		agentMsg: HTMLElement,
		events: ReplayedAgentEvent[],
		durationMs?: number,
	): ThinkingStateView {
		const trace = new ThinkingStateView(agentMsg, this.app, this.messagesComponent(), {
			hoverParent: this,
			getShowRawToolData: () => this.plugin.settings.showRawToolData ?? false,
		});
		// One render for the whole turn instead of one per replayed event.
		trace.batchUpdates(() => {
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
		});
		return trace;
	}

	/** The component for what the messages on screen render (see conversationComponent). */
	private messagesComponent(): Component {
		this.conversationComponent ??= this.addChild(new Component());
		return this.conversationComponent;
	}

	private clearMessages(): void {
		if (this.conversationComponent) {
			this.removeChild(this.conversationComponent);
			this.conversationComponent = null;
		}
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
		this.findBar = new FindBar(this.messagesEl, {
			reveal: (match) => this.scrollToMatch(match),
			onLeave: () => this.focusPrompt(),
		});
		// Wikilinks in rendered answers and thoughts open notes like in the editor.
		registerInternalLinkHandlers(this, this.app, this.messagesEl, () => '', this);
		this.responseQuotePopover = new ResponseQuotePopover(
			this.rootEl.doc.body,
			this.messagesEl,
			(text) => this.promptBar?.addQuote(text),
			(text) => {
				insertTextIntoActiveNote(this.app, text);
			},
			(text) => this.sideChatCard?.askAbout(text),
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
			getCustomPath: () => this.plugin.settings.cliPath?.trim() ?? '',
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
		const sideChatSlotEl = this.centerContainerEl.createDiv({
			cls: 'antidian-elicitation-slot',
		});
		this.sideChatCard = new SideChatCardView(sideChatSlotEl, {
			app: this.app,
			component: this,
			ask: async (question, callbacks, selection) => {
				const mainId = this.provider.getSessionId();
				const result = await this.runtime.sideChat.ask(
					question,
					this.renderedTurns.map((t) => ({ userText: t.userText, agentText: t.agentText ?? '' })),
					callbacks,
					selection,
				);
				if (mainId && 'answer' in result && result.threadId) {
					this.recordSideThread(mainId, result.threadId, question);
				}
				return result;
			},
			cancel: () => this.runtime.sideChat.cancel(),
			endThread: () => void this.runtime.sideChat.close(),
			listThreads: () => {
				const mainId = this.provider.getSessionId();
				return mainId ? parseSideThreadIndex(this.plugin.conversations.data.sideThreads)?.[mainId] ?? [] : [];
			},
			resume: (threadId) => this.runtime.sideChat.resume(threadId),
			relativeTime: (iso) => this.formatRelativeTimestamp(iso),
			insertIntoNote: (text) => insertTextIntoActiveNote(this.app, text),
		});
		// Side answers work like main ones: links open notes, and a selection
		// can be quoted into the chat, asked about, or inserted into the note.
		registerInternalLinkHandlers(this, this.app, sideChatSlotEl, () => '', this);
		this.sideQuotePopover = new ResponseQuotePopover(
			this.rootEl.doc.body,
			sideChatSlotEl,
			(text) => this.promptBar?.addQuote(text),
			(text) => insertTextIntoActiveNote(this.app, text),
			(text) => this.sideChatCard?.askAbout(text),
			'.antidian-side-chat-answer-body',
		);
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
				onSideQuestion: (question) => this.sideChatCard?.ask(question),
				onQueue: (item) => this.queuePrompt(item),
				onSteerQueued: () => this.steerQueuedPrompt(),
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
				ignored: this.plugin.ignoreFile,
				getConversations: () => {
					const current = this.provider.getSessionId();
					return this.mentionableConversations.filter((c) => c.id !== current);
				},
				refreshConversations: () => this.refreshMentionableConversations(),
				getPromptHistory: () =>
					this.renderedTurns.map((t) => t.userText).filter((t) => t.trim().length > 0),
				onStartNewSession: () => this.startNewSession(),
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
		// The model is a setting for every tab: update their pickers too.
		void this.plugin.saveSettings().then(() => {
			for (const view of this.plugin.listViews()) view.updateModelChoice();
		});
		this.promptBar?.playRainbowSweep();
	}

	public updateModelChoice(): void {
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
		if (items.length !== this.shownPendingEdits) {
			this.shownPendingEdits = items.length;
			this.plugin.notifyTabsChanged();
		}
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

	private queuePrompt(item: QueuedTurnPayload): void {
		this.promptBar?.setQueuedPrompt(this.turnQueue.enqueue({ ...item, visibleSelections: this.promptBar.getVisibleSelections() }));
	}

	private clearQueuedPrompt(): void {
		this.turnQueue.clear();
		this.promptBar?.setQueuedPrompt(null);
	}

	/**
	 * Sends the queued message into the running turn: the agent reads it at its
	 * next step instead of after its answer. The running answer ends there, and
	 * the turn goes on under the new message.
	 */
	private steerQueuedPrompt(): void {
		if (!this.turnQueue.hasPending()) return;
		if (!this.isRunning) return;
		if (!this.agent.canSteer()) {
			new Notice('The message cannot join the response right now: answer the agent\'s question or permission request first. Otherwise it is sent when the response finishes.');
			return;
		}
		const next = this.turnQueue.take();
		this.promptBar?.setQueuedPrompt(null);
		if (next) {
			void this.handleSend(next.text, next.media, next.chips, next.visibleSelections ?? {}, { steer: true });
		}
	}

	private restoreQueuedToComposer(): void {
		const queued = this.turnQueue.take();
		this.promptBar?.setQueuedPrompt(null);
		if (queued) this.promptBar?.restoreDraft(queued);
	}

	private handleCancel(): void {
		this.elicitationCard?.cancel();
		this.permissionCard?.cancel();
		// Stopping a response doesn't send what was queued behind it.
		this.restoreQueuedToComposer();
		if (!this.isRunning) return;
		this.activeThinking?.cancelPendingApprovals();
		this.agent.cancel();
	}

	public startNewSession(): void {
		this.sessionMenu?.close();
		this.findBar?.close();
		this.modelMenuController.closeMenu();
		// A side thread is about the conversation being left.
		if (this.sideChatCard?.isOpen()) this.sideChatCard.close();
		this.turnToken++;
		this.clearQueuedPrompt();
		if (this.isRunning) {
			this.handleCancel();
			this.isRunning = false;
			this.promptBar?.setRunning(false);
		}
		this.rejectAllPendingApprovals();
		this.history = [];
		this.loadingSession = null;
		this.savedSession = null;
		this.resumedTitle = null;
		this.pendingForkParent = null;
		this.replayedMentions = [];
		this.resetSessionStats();
		void this.agent.resetSession();
		this.updateSessionTitle();
		this.promptBar?.clearStagedMedia();
		this.promptBar?.setText('');
		this.promptBar?.resetPromptHistory();
		this.resetEmptyState();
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
		this.updateSessionColumn();
		this.openSavedSession();
	}

	/** Reloads the conversations `@` offers; resolves whether the list changed. */
	private refreshMentionableConversations(): Promise<boolean> {
		if (this.conversationsLoading) return this.conversationsLoading;
		const load = (async () => {
			const data = this.plugin.conversations.data;
			const deleted = new Set(data.deletedSessions ?? []);
			const titles = data.sessionTitles ?? {};
			const forks = data.sessionForks ?? {};
			const sessions = await this.agent.listSessions();
			const next = sessions
				.filter((s) => !deleted.has(s.sessionId))
				.map((s) => {
					const fork = forks[s.sessionId];
					const title =
						titles[s.sessionId]?.trim() ||
						(fork ? formatForkedTitle(s, fork) : s.title?.trim()) ||
						UNTITLED_SESSION;
					return { id: s.sessionId, title: title.replace(/\s+/g, ' '), ...(s.updatedAt ? { updatedAt: s.updatedAt } : {}) };
				})
				.sort((a, b) => (Date.parse(b.updatedAt ?? '') || 0) - (Date.parse(a.updatedAt ?? '') || 0));
			const changed = JSON.stringify(next) !== JSON.stringify(this.mentionableConversations);
			this.mentionableConversations = next;
			return changed;
		})();
		this.conversationsLoading = load;
		return load.catch(() => false).finally(() => {
			this.conversationsLoading = null;
		});
	}

	/** Opens a conversation a message mentioned, if it still exists. */
	private async openMentionedConversation(id: string, title: string): Promise<void> {
		if (id === this.provider.getSessionId()) return;
		if ((this.plugin.conversations.data.deletedSessions ?? []).includes(id)) {
			new Notice('That conversation was deleted.');
			return;
		}
		const session = (await this.agent.listSessions().catch(() => [])).find((s) => s.sessionId === id);
		if (!session) {
			new Notice(`"${title}" no longer exists.`);
			return;
		}
		await this.showSession(session);
	}

	private buildTurnActiveContext(queuedSelections?: VisibleSelectionContext): ActiveContext {
		const raw = this.contextService.getActiveContext();
		const includeNote = this.promptBar?.isContextIncluded() ?? true;
		let selections = resolveVisibleSelections(raw, this.promptBar?.getVisibleSelections() ?? {});
		if (queuedSelections) {
			selections = resolveVisibleSelections({
				activeFile: raw.activeFile,
				selection: selections.selection,
				canvasSelection: selections.canvasSelection,
				excalidrawSelection: selections.excalidrawSelection,
			}, queuedSelections);
		}
		return {
			...(includeNote ? { activeFile: raw.activeFile, cursor: raw.cursor, openFiles: raw.openFiles } : {}),
			...selections,
		};
	}

	/** Waits for the conversation this tab is opening, if any; resolves false when it did not open. */
	private async sessionOpened(): Promise<boolean> {
		if (this.savedSession) void this.switchSession(this.savedSession);
		return (await this.sessionLoad) ?? true;
	}

	private async handleSend(
		text: string,
		mediaToSend: MediaInput[],
		chips: PromptChip[] = [],
		queuedSelections?: VisibleSelectionContext,
		options: { steer?: boolean } = {},
	): Promise<void> {
		// A message sent while the conversation loads goes after the ones it holds.
		if (this.openingSession() && (!(await this.sessionOpened()) || this.isRunning)) {
			this.promptBar.restoreDraft({ text, rawDraft: text, media: mediaToSend, chips, selections: [] });
			return;
		}
		// A steer joins the running turn (see steerQueuedPrompt); otherwise one turn at a time.
		const steer = options.steer === true && this.isRunning;
		if (!this.messagesEl || (this.isRunning && !steer)) {
			return;
		}
		if (!text && mediaToSend.length === 0) {
			return;
		}
		// `/clear` from the API or a prompt button: never a message to the model.
		if (isClearCommand(text) && mediaToSend.length === 0) {
			this.startNewSession();
			return;
		}

		// A steer keeps the token: the turn it joins still finishes rendering.
		const myToken = steer ? this.turnToken : ++this.turnToken;
		const mySeq = ++this.turnSeq;
		this.isRunning = true;
		this.promptBar.setRunning(true);
		/** Whether the turn ended normally, so a queued message may follow it. */
		let turnCompleted = false;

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
			chips,
			historyStartIndex: this.history.length,
			startedAt: Date.parse(sentAtIso),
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

		const { plugin } = this;
		const turnMode = plugin.settings.permissionMode ?? 'ask';
		const sentRecorder = new TurnSentRecorder(text, mediaToSend, {
			mode: turnMode,
			// agy's wrapper around a vault tool call: the vault tool has its own row.
			hideTool: (name, args) => name === 'call_mcp_tool' && isVaultMcpServer(args),
		});
		const thinkingState = new ThinkingStateView(agentMsg, this.app, this.messagesComponent(), {
			hoverParent: this,
			getShowRawToolData: () => this.plugin.settings.showRawToolData ?? false,
			undoChange: (changeSetId) => this.rollbackChangeSet(changeSetId),
			onPendingApprovalsChange: () => this.refreshPendingChangesBar(),
		});
		turnRecord.thinkingState = thinkingState;
		this.activeThinking = thinkingState;
		const answerEl = agentMsg.createDiv({ cls: 'antidian-answer-body' });
		let receivedMarkdown = '';
		let streamedMarkdown = '';
		let cancelStreamFrame: (() => void) | null = null;
		let streamSourceEnded = false;
		let resolveStreamComplete: (() => void) | null = null;
		let answerWaitingForThought = false;
		let streamingFinished = false;
		let renderSourcePath = '';
		const pacer = new TypewriterPacer();

		const moveStreamCaret = () => {
			answerEl.querySelectorAll('.antidian-stream-caret').forEach((caret) => caret.remove());
			const target = (answerEl.lastElementChild ?? answerEl) as HTMLElement;
			target.createSpan({
				cls: 'antidian-stream-caret',
				attr: { 'aria-hidden': 'true' },
			});
		};
		// The answer is rendered block by block: blocks that more text cannot
		// change (see findStableMarkdownBoundary) once, and only the last block on
		// every pass. Rendering the whole answer each pass made a long answer cost
		// thousands of full renders. The finished answer is rendered whole again.
		// Shows the latest finished render even if the text has grown since, so slow
		// renders (MathJax for `$…$`) don't freeze the stream until it ends.
		// Each rendered piece has its own child component, unloaded once the piece
		// is replaced or the answer is done, so passes don't pile up Markdown
		// children on the long-lived view.
		interface StreamPiece { nodes: Node[]; component: Component }
		let stableEnd = 0;
		let stableComponents: Component[] = [];
		let tail: StreamPiece | null = null;
		const releaseStreamComponent = (component: Component | null | undefined) => {
			if (component) this.removeChild(component);
		};
		const releaseStreamPieces = () => {
			for (const component of stableComponents) releaseStreamComponent(component);
			stableComponents = [];
			releaseStreamComponent(tail?.component);
			tail = null;
			stableEnd = 0;
		};
		const renderStreamPiece = async (markdown: string): Promise<StreamPiece> => {
			const rendered = answerEl.createDiv();
			rendered.detach();
			const component = this.addChild(new Component());
			try {
				await renderUntrustedMarkdown(this.app, markdown, rendered, renderSourcePath, component);
			} catch (err) {
				releaseStreamComponent(component);
				throw err;
			}
			linkifyCodeWikilinks(this.app, rendered, renderSourcePath);
			markTableWrappers(rendered);
			return { nodes: Array.from(rendered.childNodes), component };
		};
		const streamRenderLoop = new StreamRenderLoop<{ stable?: StreamPiece & { end: number }; tail: StreamPiece }>({
			getText: () => hideOpenChartBlock(streamedMarkdown),
			// About 30 renders a second is smooth for text and leaves the frames between free.
			schedule: (fn) => answerEl.win.setTimeout(() => onNextFrame(answerEl.win, () => fn()), STREAM_RENDER_INTERVAL_MS),
			render: async (markdown) => {
				const start = stableEnd;
				const end = start + findStableMarkdownBoundary(markdown.slice(start));
				const stable = end > start ? await renderStreamPiece(markdown.slice(start, end)) : undefined;
				try {
					return { stable: stable && { ...stable, end }, tail: await renderStreamPiece(markdown.slice(end)) };
				} catch (err) {
					releaseStreamComponent(stable?.component);
					throw err;
				}
			},
			show: (result) => {
				if (streamingFinished) {
					releaseStreamComponent(result.stable?.component);
					releaseStreamComponent(result.tail.component);
					return;
				}
				for (const node of tail?.nodes ?? []) node.parentNode?.removeChild(node);
				releaseStreamComponent(tail?.component);
				if (result.stable) {
					answerEl.append(...result.stable.nodes);
					stableComponents.push(result.stable.component);
					stableEnd = result.stable.end;
				}
				answerEl.append(...result.tail.nodes);
				tail = result.tail;
				moveStreamCaret();
				this.scrollToBottom();
			},
			discard: (result) => {
				releaseStreamComponent(result.stable?.component);
				releaseStreamComponent(result.tail.component);
			},
		});
		const renderStreamedMarkdown = () => streamRenderLoop.request();
		const startTextStream = () => {
			if (cancelStreamFrame) return;
			const advance = (drawing: boolean) => {
				// Out of sight there is no typing to watch, so all of it is shown at once.
				streamedMarkdown = drawing
					? receivedMarkdown.slice(
							0,
							pacer.next(streamedMarkdown.length, receivedMarkdown.length, streamSourceEnded),
						)
					: receivedMarkdown;
				renderStreamedMarkdown();

				if (streamedMarkdown.length < receivedMarkdown.length) {
					cancelStreamFrame = onNextFrame(answerEl.win, advance);
				} else {
					cancelStreamFrame = null;
					if (streamSourceEnded) {
						resolveStreamComplete?.();
						resolveStreamComplete = null;
					}
				}
			};
			cancelStreamFrame = onNextFrame(answerEl.win, advance);
		};
		const stopTextStream = () => {
			cancelStreamFrame?.();
			cancelStreamFrame = null;
		};
		const waitForTextStream = (): Promise<void> => {
			if (streamedMarkdown.length >= receivedMarkdown.length) {
				return Promise.resolve();
			}
			return new Promise((resolve) => {
				resolveStreamComplete = resolve;
			});
		};

		try {
			// The context follows the ignore rules as they are now.
			await this.plugin.ignoreFile.refresh();
			if (myToken !== this.turnToken) return;
			const activeCtx = this.buildTurnActiveContext(queuedSelections);
			const conversations = mentionsOf(text, chips, 'conversation');
			if (conversations.length > 0) {
				activeCtx.mentionedConversations = conversations.map(({ label, ref }) => ({ id: ref, title: label }));
			}
			// A note may have been renamed or hidden since it was picked.
			const notes = mentionsOf(text, chips, 'file').filter(
				({ ref }) => this.app.vault.getAbstractFileByPath(ref) !== null && !this.plugin.ignoreFile.ignores(ref),
			);
			if (notes.length > 0) activeCtx.mentionedNotes = notes.map(({ label, ref }) => ({ name: label, path: ref }));
			renderSourcePath = activeCtx.activeFile ?? '';
			const historyAtStart = this.history;
			const result = await this.agent.run(
				text,
				activeCtx,
				historyAtStart,
				(step: AgentStepEvent) => {
					sentRecorder.record(step);
					// These two only feed the trace.
					if (step.type === 'context_sent' || step.type === 'tool_result_sent') return;
					if (step.type === 'answer_start') {
						stopTextStream();
						receivedMarkdown = '';
						streamedMarkdown = '';
						streamSourceEnded = false;
						pacer.reset();
						streamRenderLoop.reset();
						streamingFinished = false;
						releaseStreamPieces();
						answerEl.empty();
						moveStreamCaret();
					} else if (step.type === 'answer_delta') {
						receivedMarkdown += step.text;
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
						thinkingState.handleStep(step);
						if (step.type !== 'thought_delta') {
							this.scrollToBottom();
						}
					}
				},
				mediaToSend.length > 0 ? mediaToSend : undefined,
				async () => {
					await thinkingState.waitForThoughtStream();
					// The first frame draws the text, the second starts once it is on screen.
					await new Promise<void>((resolve) =>
						onNextFrame(answerEl.win, (drawing) => {
							if (drawing) onNextFrame(answerEl.win, () => resolve());
							else resolve();
						}),
					);
				},
				turnMode,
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
					}
				},
				undefined,
				async (request) => {
					if (myToken !== this.turnToken || !this.elicitationCard) {
						return { action: 'cancel' };
					}
					this.scrollToBottom();
					const card = this.elicitationCard;
					return await this.whileAsking(() => card.show(request));
				},
				async (request) => {
					if (myToken !== this.turnToken || !this.permissionCard) {
						return 'cancel';
					}
					this.scrollToBottom();
					const askedAt = Date.now();
					const card = this.permissionCard;
					try {
						return await this.whileAsking(() => card.show(request));
					} finally {
						sentRecorder.addWaiting(`Permission: ${request.toolName}`, askedAt);
					}
				},
				{
					// The user can switch these while the answer is written.
					getPermissionMode: () => plugin.settings.permissionMode ?? 'ask',
					get confirmRiskyInAuto() {
						return plugin.settings.confirmRiskyInAuto !== false;
					},
					// The same time the turn is saved under, so the two match exactly later.
					startedAt: sentRecorder.snapshot().startedAt,
				},
			);

			if (myToken !== this.turnToken) {
				stopTextStream();
				return;
			}

			sentRecorder.finish();
			const traceSessionId = this.provider.getSessionId();
			const savedTurn = savedTurnFromRecord(sentRecorder.snapshot(), {
				mode: turnMode,
				stopped: result.cancelled,
				blocked: result.cancelled ? undefined : result.blockedTools,
			});
			if (traceSessionId && savedTurn) void this.plugin.savedTurns.append(traceSessionId, savedTurn);
			if (result.messageId) turnRecord.messageId = result.messageId;
			// Appended, not replaced: a turn steered into this one may have ended meanwhile.
			turnRecord.historyStartIndex = this.history.length;
			this.history = [...this.history, ...result.updatedHistory.slice(historyAtStart.length)];
			this.updateSessionTitle();
			turnCompleted = !result.cancelled;

			if (result.cancelled) {
				thinkingState.settle({ cancelled: true });
				streamingFinished = true;
				stopTextStream();
				streamRenderLoop.reset();

				const partialAnswer = result.answer || streamedMarkdown.trim();
				if (!partialAnswer) {
					answerEl.empty();
				} else {
					await renderUntrustedMarkdown(
						this.app,
						partialAnswer,
						answerEl,
						activeCtx.activeFile ?? '',
						this.messagesComponent(),
					);
					linkifyCodeWikilinks(this.app, answerEl, activeCtx.activeFile ?? '');
					markTableWrappers(answerEl);
				}
				answerEl.createEl('p', {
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

				await renderUntrustedMarkdown(
					this.app,
					result.answer,
					answerEl,
					activeCtx.activeFile ?? '',
					this.messagesComponent(),
				);
				linkifyCodeWikilinks(this.app, answerEl, activeCtx.activeFile ?? '');
				markTableWrappers(answerEl);
				if (result.blockedTools?.length) {
					this.renderBlockedNotice(agentMsg, result.blockedTools);
				}
				if (result.steered) {
					answerEl.createEl('p', {
						text: 'Redirected by your next message',
						cls: 'antidian-stopped-text',
					});
				}
			}

			if (result.contextUsed && result.contextUsed.length > 0) {
				thinkingState.setAmbientContext(result.contextUsed);
			}

			const finalAnswerText = result.cancelled
				? result.answer || streamedMarkdown.trim()
				: result.answer || blockedToolsReply(result.blockedTools) || '';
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
				onInspect: () =>
					void this.openLiveTrace(
						{ ...sentRecorder.snapshot(), ...(result.cancelled ? { stopped: true } : {}) },
						traceSessionId,
					),
			});
		} catch (err) {
			turnCompleted = false;
			if (myToken !== this.turnToken) return;
			thinkingState.settle();
			streamingFinished = true;
			stopTextStream();
			streamRenderLoop.reset();
			answerEl.empty();
			answerEl.createEl('p', {
				text: `Error: ${err instanceof Error ? err.message : String(err)}`,
				cls: 'antidian-error-text',
			});
		} finally {
			// The streamed preview is gone once the turn ends (final render, stop,
			// error, or a newer turn); drop its Markdown children with it.
			streamRenderLoop.reset();
			releaseStreamPieces();
			// A turn steered into by a newer message leaves the running state to that one.
			if (myToken === this.turnToken && mySeq === this.turnSeq) {
				// agy may end the turn while a permission question is still open.
				this.permissionCard?.cancel();
				this.isRunning = false;
				this.promptBar.setRunning(false);
				this.scrollToBottom();
				if (turnCompleted) {
					const next = this.turnQueue.take();
					this.promptBar.setQueuedPrompt(null);
					if (next) void this.handleSend(next.text, next.media, next.chips, next.visibleSelections ?? {});
				} else {
					// After a stop or an error, hand the queued message back instead of sending it.
					this.restoreQueuedToComposer();
				}
			}
		}
	}

	/**
	 * Says which tool calls were refused (agy ends the turn on a refusal), with a
	 * button that sends a prompt to carry on without them.
	 */
	private renderBlockedNotice(
		parent: HTMLElement,
		blocked: BlockedTool[],
		options: { withContinue?: boolean } = {},
	): void {
		const text = describeBlockedTools(blocked);
		if (!text) return;
		const { body } = createCallout(parent, { icon: 'shield-alert', tone: 'warning', cls: 'antidian-blocked-notice' });
		const textEl = body.createDiv({ cls: 'antidian-blocked-notice-text' });
		void renderUntrustedMarkdown(this.app, text, textEl, '', this.messagesComponent());
		// A reopened conversation offers Continue on its last answer only.
		if (options.withContinue === false) return;
		const continueBtn = createButton(body, {
			text: 'Continue',
			icon: 'play',
			label: 'Ask the agent to carry on without the refused tools',
			onClick: () => {
				if (this.isRunning) {
					new Notice('Wait for the current response to finish.');
					return;
				}
				continueBtn.remove();
				void this.handleSend(blockedContinuePrompt(blocked), []);
			},
		});
	}

	private recordPendingForkIfReady(): void {
		const pending = this.pendingForkParent;
		if (!pending || pending.forking) return;
		const childId = this.provider.getSessionId();
		if (!childId || childId === pending.parentId) return;
		this.pendingForkParent = null;
		const forks = { ...(this.plugin.conversations.data.sessionForks ?? {}) };
		forks[childId] = {
			parentId: pending.parentId,
			title: pending.title,
			parentTurnCount: pending.parentTurnCount,
			...(pending.native ? { native: true } : {}),
		};
		this.plugin.conversations.data.sessionForks = forks;
		this.plugin.conversations.saveSoon();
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
					conversations: this.replayedMentions,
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
			} else if (segment.chip.kind === 'conversation' && segment.chip.ref) {
				const id = segment.chip.ref;
				const title = segment.text.slice(1);
				chipEl.addClass('is-link');
				setTooltip(chipEl, 'Open this conversation');
				chipEl.addEventListener('click', () => void this.openMentionedConversation(id, title));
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
		if (media.length === 0) return;
		const row = userMsg.createDiv({ cls: 'antidian-user-media-row' });
		for (const item of media) {
			if (item.type !== 'image') {
				const { text, icon } = attachmentLabel(item);
				const file = row.createDiv({ cls: 'antidian-user-media-file' });
				setIcon(file.createSpan(), icon);
				file.createSpan({ cls: 'antidian-user-media-file-name', text });
			} else if (item.data) {
				row.createEl('img', {
					cls: 'antidian-user-media-img',
					attr: { src: item.data, alt: 'Attached image' },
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
			attr: { type: 'button', 'aria-label': 'Rewind to before this message' },
		});
		setIcon(undoBtn, 'undo-2');
		setTooltip(undoBtn, 'Rewind to before this message');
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
			/** Opens the context inspector for this turn (live turns only). */
			onInspect?: () => void;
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
		if (opts.onInspect) {
			const onInspect = opts.onInspect;
			const inspectBtn = left.createEl('button', {
				cls: 'antidian-msg-action-btn',
				attr: { type: 'button', 'aria-label': 'Trace: steps, timing, and what was sent to the model' },
			});
			setIcon(inspectBtn, 'scan-eye');
			setTooltip(inspectBtn, 'Trace: steps, timing, and what was sent to the model');
			inspectBtn.addEventListener('click', (e) => {
				e.stopPropagation();
				onInspect();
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
	/** With `whole`, `keptTurns` are the entire conversation and the CLI may fork it as is. */
	/**
	 * Continues the conversation in a new session that keeps `keptTurns`. The
	 * CLI forks it with their full history when it can (the whole conversation,
	 * or up to the last kept turn's `messageId`); otherwise a fresh session is
	 * seeded with their text. With `rewind`, a CLI fork replaces this
	 * conversation in place (see replaceRewoundSession); a seeded session is a
	 * fork either way, so the original stays.
	 */
	private async continueInForkedSession(
		keptTurns: RenderedTurn[],
		options: { whole?: boolean; rewind?: boolean } = {},
	): Promise<void> {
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

		const parentSessionId = this.provider.getSessionId();
		const parentTitle = this.provider.getSessionTitle() ?? this.resumedTitle;
		const displayedTitle = parentSessionId ? this.currentTitle() : undefined;
		const forkTitle = parentTitle
			? /\(fork\)$/i.test(parentTitle)
				? parentTitle
				: `${parentTitle} (fork)`
			: undefined;
		const pending: PendingFork | null = parentSessionId
			? {
					parentId: parentSessionId,
					title: forkTitle,
					parentTurnCount: keptTurns.length,
					forking: true,
				}
			: null;
		this.pendingForkParent = pending;
		this.resetSessionStats();
		this.resumedTitle = forkTitle ?? null;

		const afterMessageId = options.whole ? undefined : keptTurns[keptTurns.length - 1]?.messageId;
		let native = false;
		try {
			native = await this.agent.forkSession(forkedHistory, { whole: options.whole, afterMessageId });
		} finally {
			if (pending) pending.forking = false;
		}
		if (native && options.rewind && parentSessionId && this.pendingForkParent === pending) {
			this.pendingForkParent = null;
			await this.replaceRewoundSession(parentSessionId, displayedTitle);
			return;
		}
		if (native && pending && this.pendingForkParent === pending) {
			pending.native = true;
			// The CLI named the fork already: record it now, not after the next prompt.
			this.recordPendingForkIfReady();
		}
	}

	/**
	 * After a rewind forked this conversation up to an earlier turn, the fork
	 * takes its place: its title, pin, fork record, side threads, and saved
	 * turn timings move over, and the original is hidden and its `agy` data
	 * deleted (kept on disk while a seeded fork still reads its turns).
	 */
	private async replaceRewoundSession(oldId: string, title: string | undefined): Promise<void> {
		const newId = this.provider.getSessionId();
		if (!newId || newId === oldId) return;
		const keepTitle = title && title !== UNTITLED_SESSION && title !== 'New chat' ? title : undefined;
		const { index, keepOldData } = rewindConversationIndex(this.plugin.conversations.data, oldId, newId, keepTitle);
		this.plugin.conversations.data = index;
		this.resumedTitle = keepTitle ?? null;
		await this.plugin.conversations.save();

		// Timings of the kept turns are matched by time, so all of them can move.
		const saved = await this.plugin.savedTurns.load(oldId).catch(() => []);
		for (const turn of saved) await this.plugin.savedTurns.append(newId, turn);
		if (!keepOldData) {
			void deleteAgySessionData(oldId);
			void this.plugin.savedTurns.remove(oldId);
		}
	}

	/**
	 * Forks a brand-new conversation starting right after `target`'s response,
	 * preserving turns `0..idx` as context while leaving the parent session intact.
	 */
	private async forkFromTurn(target: RenderedTurn): Promise<void> {
		const idx = this.renderedTurns.indexOf(target);
		if (idx === -1) return;

		this.turnToken++;
		// A stopped turn may be half-recorded by the CLI: fork it by text instead.
		const wasRunning = this.isRunning;
		if (this.isRunning) {
			this.handleCancel();
			this.isRunning = false;
			this.promptBar?.setRunning(false);
		}
		this.rejectAllPendingApprovals();

		const whole = !wasRunning && idx === this.renderedTurns.length - 1;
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

		await this.continueInForkedSession(keptTurns, { whole });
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
	 * Undoes one applied change set, asking first when a file changed after the
	 * agent edited it. Throws when that is declined or the undo fails.
	 */
	private async rollbackChangeSet(changeSetId: string): Promise<void> {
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
	}

	/**
	 * The applied changes the given turns made, oldest first: from their tool
	 * rows, and for turns of a reopened conversation from the change history
	 * (see `historyEntriesForTurns`).
	 */
	private appliedChangesOfTurns(turns: RenderedTurn[]): ChangeHistoryEntry[] {
		const history = this.plugin.applicator.history;
		const ids = new Set(turns.flatMap((turn) => turn.thinkingState?.appliedChangeSetIds() ?? []));
		const replayed: ReplayedTurnWrites[] = [];
		for (const turn of turns) {
			if (!turn.replayed || turn.startedAt === undefined) continue;
			replayed.push({ loggedAt: turn.startedAt, ...turn.replayed });
		}
		for (const entry of historyEntriesForTurns(history.list(), replayed)) ids.add(entry.changeSetId);
		return [...ids]
			.map((id) => history.get(id))
			.filter((entry): entry is ChangeHistoryEntry => entry?.status === 'applied' && entry.snapshot !== undefined)
			.sort((a, b) => a.appliedAt - b.appliedAt);
	}

	/** Notes a reopened turn's vault write calls named. */
	private writePathsOfReplayedEvents(events: ReplayedAgentEvent[]): string[] {
		const registry = this.agent.getRegistry();
		const paths: string[] = [];
		for (const event of events) {
			if (event.type !== 'tool') continue;
			const args = event.toolArgs ?? {};
			if (event.toolName === 'call_mcp_tool' && !isVaultMcpServer(args)) continue;
			if (!registry.get(toolNameOfCall(event.toolName, args))?.mutates) continue;
			paths.push(...writePathsOfCall(args));
		}
		return paths;
	}

	/** Waits (briefly) for a stopped response to finish ending. */
	private async waitUntilIdle(timeoutMs = 5000): Promise<void> {
		const end = Date.now() + timeoutMs;
		while (this.isRunning && Date.now() < end) {
			await new Promise<void>((resolve) => window.setTimeout(resolve, 50));
		}
	}

	/**
	 * Rewinds the conversation to just before `target` and puts its prompt back
	 * in the input box. When the rewound turns changed notes, the user chooses
	 * whether those changes are undone too. The CLI forks the conversation up to
	 * the previous turn, and the fork replaces it (see continueInForkedSession).
	 */
	private async undoFromTurn(target: RenderedTurn): Promise<void> {
		const idx = this.renderedTurns.indexOf(target);
		if (idx === -1) return;

		if (this.isRunning) {
			this.handleCancel();
			// Its last changes are in before the list below is made.
			await this.waitUntilIdle();
		}

		const affected = this.renderedTurns.slice(idx);
		if (!affected.every((turn) => this.renderedTurns.includes(turn))) return;
		// The notes go back only if the user says so: they may want to keep the edits.
		const changes = this.appliedChangesOfTurns(affected);
		let revertFiles = false;
		if (changes.length > 0) {
			const pendingCount = affected.reduce(
				(sum, turn) => sum + (turn.thinkingState?.pendingApprovalCount() ?? 0),
				0,
			);
			const choice = await chooseRewind(this.app, { changes: changes.map(summarizeHistoryEntry), pendingCount });
			if (!choice) return;
			revertFiles = choice === 'all';
		}

		let revertedCount = 0;
		if (revertFiles) {
			const reverted = new Set<string>();
			let failure: string | null = null;
			for (const entry of [...changes].reverse()) {
				try {
					await this.rollbackChangeSet(entry.changeSetId);
					reverted.add(entry.changeSetId);
				} catch (err) {
					failure = err instanceof Error ? err.message : String(err);
					break;
				}
			}
			revertedCount = reverted.size;
			for (const turn of affected) turn.thinkingState?.markUndone(reverted);
			// A failed or declined undo (the note changed since) stops the rewind.
			if (failure !== null) {
				new Notice(
					revertedCount > 0
						? `Reverted ${revertedCount} change${revertedCount === 1 ? '' : 's'}, then stopped: ${failure} The conversation was not rewound.`
						: `The conversation was not rewound: ${failure}`,
				);
				return;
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
			// The CLI can fork only once the stopped turn has ended.
			await this.waitUntilIdle();
			await this.continueInForkedSession(this.renderedTurns, { rewind: true });
			this.updateSessionTitle();
		} else {
			void this.agent.resetSession();
		}
		if (target.userText) {
			this.promptBar.setText(target.userText, target.chips);
			this.promptBar.focus();
		}
		if (revertedCount > 0) {
			new Notice(
				`Rewound the conversation and reverted ${revertedCount} change${revertedCount === 1 ? '' : 's'}.`,
			);
		} else if (changes.length > 0) {
			new Notice('Rewound the conversation. Your notes are unchanged.');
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
