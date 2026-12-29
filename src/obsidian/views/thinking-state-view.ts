import {
	App,
	Component,
	HoverParent,
	Notice,
	TFile,
	setIcon,
	setTooltip,
} from 'obsidian';
import type { ContextReference } from '../../core/types/context';
import type { FileDiff } from '../../core/types/changes';
import type { ApprovalDecision, ApprovalRequest } from '../../core/transactions';
import {
	formatWaitingApprovalBadge,
	type PendingReviewItem,
} from '../../core/transactions/pending-review';
import { bindNoteLink, linkifyCodeWikilinks } from './note-link';
import { renderUntrustedMarkdown } from './untrusted-markdown';
import { onNextFrame } from './next-frame';
import { buildToolDetail } from './tool-detail';
import { renderFileDiff } from './diff-lines';
import { confirmAction } from './confirm-action';
import { createBadge, createButton, createIconButton, renderDiffStat } from './ui';
import { originalTextSize } from '../../core/sessions/trace';
import { loadedSkillName } from '../../core/skills';
import { parseAskQuestionOutcome } from '../../core/models/elicitation';
import {
	formatElapsedSeconds,
	getActivePlanFocus,
	parseFocusText,
	parsePlanSteps,
} from '../../core/models/plan';
import type { PlanStep } from '../../core/types/plan';
import { ANTIDIAN_ICON } from '../icon';
import { AgentStepEvent } from '../../core/agent';

/** One revolution of the thinking logo, in ms. */
const LOGO_SPIN_MS = 1200;

export interface SourceItem {
	title: string;
	subtitle?: string;
	href?: string;
	path?: string;
}

export interface ThinkingStep {
	id: string;
	/** Diff of the change this call staged (mutating tools only). */
	fileDiff?: FileDiff;
	callId?: string;
	toolName: string;
	kind: 'search' | 'code' | 'step';
	query?: string;
	primary: string;
	secondary?: string;
	/** `secondary` names the target file, so the row links to it. */
	isFile?: boolean;
	add?: number;
	del?: number;
	status: 'running' | 'done' | 'error' | 'cancelled';
	sources?: SourceItem[];
	args?: Record<string, unknown>;
	output?: unknown;
	error?: string;
	/** Human-in-the-loop state for a write call. */
	approval?: StepApproval;
	/** Interactive state for an `ask_question` tool call. */
	questionState?: 'waiting' | 'answered' | 'skipped' | 'cancelled';
}

interface StepApproval {
	state: 'pending' | 'applied' | 'rejected' | 'undone';
	/** Resolves the agent's pending tool call (only while pending). */
	resolve?: (decision: ApprovalDecision) => void;
	appliedChangeSetId?: string;
	autoApproved?: boolean;
	busy?: boolean;
	/** Auto mode asked because the change is risky: what makes it so. */
	riskSummary?: string;
}

export interface ThinkingStateOptions {
	hoverParent?: HoverParent;
	getShowRawToolData?: () => boolean;
	/** Roll back one applied write (by its single-op ChangeSet id). */
	undoChange?: (changeSetId: string) => Promise<void>;
	/** Called whenever pending approvals are added, decided, or cancelled. */
	onPendingApprovalsChange?: () => void;
}

/** One contiguous run of model reasoning, shown between tool rows. */
interface ThoughtPhase {
	receivedText: string;
	displayedText: string;
	/** Index of the tool step this phase is rendered before (steps.length = after all). */
	afterStep: number;
	/** No more text will arrive (a tool started, a new phase began, or the turn ended). */
	closed: boolean;
	/** Live element; reused across re-renders so streaming only touches its text. */
	el?: HTMLElement;
	/** Set once the finished phase has been rendered as Markdown. */
	renderedMarkdown?: boolean;
	userExpanded?: boolean;
}

/** Typewriter catches up with the received text within roughly this many frames. */
const THOUGHT_CATCHUP_FRAMES = 20;
const THOUGHT_MIN_CHARS_PER_FRAME = 3;

const basename = (path: unknown): string | undefined =>
	typeof path === 'string'
		? path.replace(/\.md$/, '').split('/').pop() || path
		: undefined;

const isRecord = (v: unknown): v is Record<string, unknown> =>
	typeof v === 'object' && v !== null && !Array.isArray(v);

const quoted = (value: unknown): string | undefined =>
	typeof value === 'string' && value ? `"${value}"` : undefined;

/** Vault tools whose `path` (for a move, `newPath`) names a file the turn used. */
const NOTE_PATH_TOOLS = new Set([
	'read_note',
	'get_note_outline',
	'inspect_links',
	'create_note',
	'edit_note',
	'patch_note',
	'replace_block',
	'append_note',
	'update_frontmatter',
	'move_note',
]);

export class ThinkingStateView {
	private app: App;
	private component: Component;
	private hoverParent?: HoverParent;
	private containerEl: HTMLElement;
	private planCardEl!: HTMLElement;
	private headerBtnEl!: HTMLButtonElement;
	private sparkleIconEl!: HTMLElement;
	/** Infinite logo spin while running; eased to a stop when the turn settles. */
	private logoSpin: Animation | null = null;
	private statusTextEl!: HTMLElement;
	private elapsedEl!: HTMLElement;
	private chevronIconEl!: HTMLElement;
	private traceWrapperEl!: HTMLElement;
	private traceContentEl!: HTMLElement;
	private guideLineEl!: HTMLElement;
	private rowsContainerEl!: HTMLElement;

	private steps: ThinkingStep[] = [];
	private diffCache = new Map<string, { fileDiff: FileDiff; el: HTMLElement; component: Component }>();
	private planSteps: PlanStep[] = [];
	private explicitFocus: string | null = null;
	private fallbackStatus = 'Thinking';
	private elapsedTimerId: number | null = null;
	private wasCancelled = false;
	private isExpanded = false;
	private isSettled = false;
	private startTime = 0;
	private endTime = 0;
	private activeStatus = 'Thinking';
	private thoughtPhases: ThoughtPhase[] = [];
	private cancelThoughtFrame: (() => void) | null = null;
	private thoughtWaiters: (() => void)[] = [];
	/** Context the turn used without a tool call (active note, selection). */
	private ambient: { path: string; selection?: string } | null = null;
	/** Settled header summary; file names and pending badges get distinct styling. */
	private summaryParts: { text: string; file?: boolean; pending?: boolean }[] | null = null;
	private settledDurationSec: number | null = null;
	private settledReplayed = false;
	/** While > 0, `renderSteps()` only marks the trace dirty (see `batchUpdates`). */
	private renderBatchDepth = 0;
	private renderDeferred = false;
	/** Steps whose detail panel is open (errors open automatically). */
	private openStepIds = new Set<string>();
	private stepRowEls = new Map<string, HTMLElement>();
	private getShowRawToolData: () => boolean;
	private undoChange?: (changeSetId: string) => Promise<void>;
	private onPendingApprovalsChange?: () => void;
	private suppressingPendingNotify = false;

	constructor(
		containerEl: HTMLElement,
		app: App,
		component: Component,
		options: ThinkingStateOptions = {},
	) {
		this.hoverParent = options.hoverParent;
		this.getShowRawToolData = options.getShowRawToolData ?? (() => false);
		this.undoChange = options.undoChange;
		this.onPendingApprovalsChange = options.onPendingApprovalsChange;
		this.app = app;
		this.component = component;
		this.containerEl = containerEl.createDiv({
			cls: 'antidian-thinking-state',
		});
		this.startTime = performance.now();
		this.component.register(() => this.stopElapsedTimer());
		this.render();
		this.startElapsedTimer();
	}

	public handleStep(step: AgentStepEvent): void {
		if (step.type === 'plan_update') {
			if (step.steps.length > 0) {
				this.planSteps = step.steps;
				this.renderPlanCard();
				this.refreshLiveStatus();
			}
			return;
		}
		if (step.type === 'focus_update') {
			if (step.focus.trim()) {
				this.explicitFocus = step.focus.trim();
				this.refreshLiveStatus();
			}
			return;
		}
		if (step.type === 'thinking') {
			this.fallbackStatus = 'Thinking';
			this.isExpanded = true;
			this.refreshLiveStatus();
		} else if (step.type === 'thought_delta') {
			const isNewPhase = this.ensureOpenPhase();
			const phase = this.thoughtPhases[this.thoughtPhases.length - 1];
			if (phase) phase.receivedText += step.text;
			if (!this.isExpanded || isNewPhase) {
				this.isExpanded = true;
				this.updateHeader();
				this.renderSteps();
			}
			this.startThoughtStream();
		} else if (step.type === 'tool_start') {
			// Replayed sessions emit `update_steps` / `update_focus` as tool events.
			if (step.toolName === 'update_steps') {
				const parsed = parsePlanSteps(step.toolArgs);
				if (parsed.length > 0) {
					this.planSteps = parsed;
					this.renderPlanCard();
					this.refreshLiveStatus();
				}
				return;
			}
			if (step.toolName === 'update_focus') {
				const focus = parseFocusText(step.toolArgs);
				if (focus) {
					this.explicitFocus = focus;
					this.refreshLiveStatus();
				}
				return;
			}
			// Reasoning that arrives after this tool belongs below it.
			this.closeOpenPhase();
			const isSearch = step.toolName === 'search_notes' || step.toolName === 'web_search';
			const formatted = this.formatToolStep(step.toolName, step.toolArgs);
			const newStep: ThinkingStep = {
				id: `step_${this.steps.length + 1}`,
				callId: step.callId,
				toolName: step.toolName,
				kind: isSearch ? 'search' : 'code',
				query: typeof step.toolArgs.query === 'string' ? step.toolArgs.query : undefined,
				primary: formatted.primary,
				secondary: formatted.secondary,
				isFile: formatted.isFile,
				status: 'running',
				args: step.toolArgs,
				sources: [],
				questionState: step.toolName === 'ask_question' ? 'waiting' : undefined,
			};
			this.steps.push(newStep);
			this.fallbackStatus =
				step.toolName === 'ask_question'
					? 'Waiting for answer'
					: isSearch
						? step.toolName === 'web_search'
							? 'Searching the web'
							: 'Searching notes'
						: `Running ${formatted.primary.toLowerCase()}`;

			this.isExpanded = true;
			this.refreshLiveStatus();
			this.renderSteps();
		} else if (step.type === 'tool_end') {
			if (step.toolName === 'update_steps' || step.toolName === 'update_focus') {
				return;
			}
			// Pair by call id when available; otherwise the oldest running call
			// of the same tool (calls of one tool finish roughly in order).
			const current =
				(step.callId
					? this.steps.find((s) => s.callId === step.callId)
					: undefined) ??
				this.steps.find(
					(s) => s.toolName === step.toolName && s.status === 'running',
				);

			if (current) {
				const wasPending = current.approval?.state === 'pending';
				const isError =
					step.toolOutput &&
					typeof step.toolOutput === 'object' &&
					'error' in step.toolOutput;
				current.status = isError ? 'error' : 'done';
				current.output = step.toolOutput;
				this.applyReviewOutcome(current, step.toolOutput);
				if (wasPending && current.approval?.state !== 'pending') {
					this.notifyPendingApprovalsChange();
				}
				if (current.toolName === 'ask_question') {
					const outcome = parseAskQuestionOutcome(current.args, step.toolOutput);
					current.questionState =
						outcome?.action === 'decline'
							? 'skipped'
							: outcome?.action === 'cancel'
								? 'cancelled'
								: 'answered';
				}
				if (isError) {
					current.error = String((step.toolOutput as { error: unknown }).error);
					this.openStepIds.add(current.id);
				}

				// Extract search result sources
				if (current.toolName === 'search_notes' && Array.isArray(step.toolOutput)) {
					const items = (step.toolOutput as unknown[]).filter(
						(item): item is { path?: string; heading?: string } =>
							typeof item === 'object' && item !== null,
					);
					current.sources = items.map((item) => {
						const path = typeof item.path === 'string' ? item.path : 'Untitled';
						const noteName = path.replace(/\.md$/, '').split('/').pop() || path;
						const folder = path.includes('/') ? path.split('/').slice(0, -1).join('/') : '';
						return {
							title: item.heading ? `${noteName} > #${item.heading}` : noteName,
							subtitle: folder || undefined,
							path,
						};
					});
				} else if (current.toolName === 'web_search') {
					let sourceList: Array<{ title?: string; url?: string }> = [];
					if (Array.isArray(step.toolOutput)) {
						sourceList = (step.toolOutput as unknown[]).filter(
							(item): item is { title?: string; url?: string } =>
								typeof item === 'object' && item !== null,
						);
					} else if (step.toolOutput && typeof step.toolOutput === 'object') {
						const out = step.toolOutput as {
							sources?: unknown[];
							results?: unknown[];
						};
						if (Array.isArray(out.sources)) {
							sourceList = out.sources.filter(
								(item): item is { title?: string; url?: string } =>
									typeof item === 'object' && item !== null,
							);
						} else if (Array.isArray(out.results)) {
							sourceList = out.results.filter(
								(item): item is { title?: string; url?: string } =>
									typeof item === 'object' && item !== null,
							);
						}
					}

					current.sources = sourceList.map((item) => {
						let domain = '';
						if (item.url) {
							try {
								domain = new URL(item.url).hostname.replace(/^www\./, '');
							} catch {
								domain = item.url;
							}
						}
						return {
							title: item.title || domain || 'Web source',
							subtitle: domain || undefined,
							href: item.url,
						};
					});
				}

				// Extract diff stats for patch/create
				if (
					step.toolOutput &&
					typeof step.toolOutput === 'object' &&
					'diff' in step.toolOutput
				) {
					const diff = (step.toolOutput as { diff?: { added?: number; deleted?: number } }).diff;
					if (diff) {
						current.add = diff.added;
						current.del = diff.deleted;
					}
				}
			}
			this.fallbackStatus = 'Thinking';
			if (this.isSettled) {
				this.refreshSettledSummary();
			} else {
				this.refreshLiveStatus();
			}
			this.renderSteps();
		} else if (step.type === 'cancelled') {
			this.fallbackStatus = 'Stopped';
			this.activeStatus = 'Stopped';
			this.updateHeader();
		} else if (step.type === 'error') {
			this.fallbackStatus = `Error: ${step.message}`;
			this.activeStatus = `Error: ${step.message}`;
			this.updateHeader();
		}
	}

	public isThoughtStreaming(): boolean {
		return this.thoughtPhases.some(
			(phase) => phase.displayedText.length < phase.receivedText.length,
		);
	}

	public waitForThoughtStream(): Promise<void> {
		if (!this.isThoughtStreaming()) return Promise.resolve();
		return new Promise((resolve) => this.thoughtWaiters.push(resolve));
	}

	/** Start a new phase if there is none open, or tools ran since it began. */
	private ensureOpenPhase(): boolean {
		const last = this.thoughtPhases[this.thoughtPhases.length - 1];
		if (last && !last.closed && last.afterStep === this.steps.length) return false;
		if (last) last.closed = true;
		this.thoughtPhases.push({
			receivedText: '',
			displayedText: '',
			afterStep: this.steps.length,
			closed: false,
		});
		return true;
	}

	private closeOpenPhase(): void {
		const last = this.thoughtPhases[this.thoughtPhases.length - 1];
		if (last && !last.closed) {
			last.closed = true;
			this.finalizePhaseIfDone(last);
		}
	}

	private startThoughtStream(): void {
		if (this.cancelThoughtFrame) return;
		const advance = (drawing: boolean) => {
			if (!drawing) this.showReceivedThoughts();
			const phase = this.thoughtPhases.find(
				(item) => item.displayedText.length < item.receivedText.length,
			);
			if (phase) {
				// Speed scales with the backlog so long reasoning never lags far
				// behind (tool calls wait for the typewriter to catch up).
				const backlog = phase.receivedText.length - phase.displayedText.length;
				const step = Math.max(
					THOUGHT_MIN_CHARS_PER_FRAME,
					Math.ceil(backlog / THOUGHT_CATCHUP_FRAMES),
				);
				phase.displayedText = phase.receivedText.slice(
					0,
					phase.displayedText.length + step,
				);
				this.updatePhaseText(phase);
				this.finalizePhaseIfDone(phase);
			}

			if (this.isThoughtStreaming()) {
				this.cancelThoughtFrame = onNextFrame(this.containerEl.win, advance);
			} else {
				this.cancelThoughtFrame = null;
				for (const resolve of this.thoughtWaiters.splice(0)) resolve();
			}
		};
		this.cancelThoughtFrame = onNextFrame(this.containerEl.win, advance);
	}

	/** Out of sight there is no typing to watch, so everything received is shown at once. */
	private showReceivedThoughts(): void {
		for (const phase of this.thoughtPhases) {
			if (phase.displayedText.length >= phase.receivedText.length) continue;
			phase.displayedText = phase.receivedText;
			this.updatePhaseText(phase);
			this.finalizePhaseIfDone(phase);
		}
	}

	/** Streaming frames only touch the phase's own text, never the whole trace. */
	private updatePhaseText(phase: ThoughtPhase): void {
		if (!phase.el) {
			// First visible text for this phase: it needs a slot in the trace.
			this.renderSteps();
			return;
		}
		if (phase.renderedMarkdown) return;
		phase.el.setText(phase.displayedText);
		// While streaming, keep the newest line in view inside the clamped box.
		phase.el.scrollTop = phase.el.scrollHeight;
	}

	/** Once a phase is closed and fully shown, render it as Markdown exactly once. */
	private finalizePhaseIfDone(phase: ThoughtPhase): void {
		if (
			!phase.closed ||
			phase.renderedMarkdown ||
			!phase.el ||
			phase.displayedText.length < phase.receivedText.length
		) {
			return;
		}
		phase.renderedMarkdown = true;
		const el = phase.el;
		el.removeClass('is-streaming');
		el.scrollTop = 0;
		const child = new Component();
		this.component.addChild(child);
		void renderUntrustedMarkdown(this.app, phase.displayedText, el, '', child).then(() => {
			linkifyCodeWikilinks(this.app, el, '');
			this.updateClamp(phase);
		});
	}

	/** Long finished phases are clamped; clicking toggles the full text. */
	private updateClamp(phase: ThoughtPhase): void {
		const el = phase.el;
		if (!el || !phase.renderedMarkdown) return;
		if (phase.userExpanded) {
			el.removeClass('is-clamped');
			return;
		}
		// Height is only measurable while the trace is visible; re-checked on expand.
		if (!el.isShown()) return;
		el.toggleClass('is-clamped', el.scrollHeight > el.clientHeight + 4);
	}

	/**
	 * Finishes the trace. `replayed` marks a turn rebuilt from a stored session:
	 * its duration is unknown, and calls that never finished are shown as stopped.
	 */
	public settle(options?: {
		cancelled?: boolean;
		replayed?: boolean;
		/** Original duration of a replayed turn, when it was saved. */
		durationMs?: number;
	}): void {
		const cancelled = options?.cancelled === true;
		const replayed = options?.replayed === true;
		this.cancelThoughtFrame?.();
		this.cancelThoughtFrame = null;
		for (const phase of this.thoughtPhases) {
			if (!cancelled && phase.displayedText.length < phase.receivedText.length) {
				phase.displayedText = phase.receivedText;
			}
			phase.closed = true;
		}
		for (const resolve of this.thoughtWaiters.splice(0)) resolve();

		if (cancelled || replayed) {
			this.cancelPendingApprovals();
			for (const step of this.steps) {
				if (step.status === 'running') {
					step.status = 'cancelled';
				}
				if (step.questionState === 'waiting') {
					step.questionState = 'cancelled';
				}
			}
		}

		this.closeOpenPhase();
		this.stopElapsedTimer();
		this.wasCancelled = cancelled;
		this.isSettled = true;
		this.endTime = performance.now();
		const elapsedMs = options?.durationMs ?? this.endTime - this.startTime;
		const durationSec = Math.max(1, Math.round((elapsedMs / 1000) * 10) / 10);

		this.settledReplayed = replayed;
		this.settledDurationSec =
			replayed && options?.durationMs === undefined ? null : durationSec;
		this.refreshSettledSummary();

		// Keep the trace expanded when Ask-mode writes are still waiting for approval
		// so Approve / Reject controls stay accessible right after the turn finishes.
		this.isExpanded = this.pendingApprovalCount() > 0;
		this.renderPlanCard();
		this.updateHeader();
		this.renderSteps();
	}

	private refreshSettledSummary(): void {
		if (!this.isSettled) return;
		const parts = this.buildSummary(this.wasCancelled);
		if (this.settledReplayed && this.settledDurationSec === null) {
			if (!parts.length) parts.push({ text: 'Thought' });
		} else {
			const durationSec = this.settledDurationSec ?? 1;
			parts.push({
				text: parts.length
					? ` (${durationSec}s)`
					: this.wasCancelled
						? `Stopped (${durationSec}s)`
						: `Thought for ${durationSec}s`,
			});
		}
		this.summaryParts = parts;
		this.activeStatus = parts.map((p) => p.text).join('');
		this.updateHeader();
	}

	/** Show context the model got without a tool call, at the top of the trace. */
	public setAmbientContext(refs: ContextReference[]): void {
		const active = refs.find((r) => r.reason === 'Active note');
		if (!active) return;
		const selection = refs.find(
			(r) => r.reason === 'Selection' && r.path === active.path,
		);
		this.ambient = { path: active.path, selection: selection?.snippet };
		this.renderSteps();
	}

	/**
	 * Vault files this turn used: the active note, files it read, and files it
	 * created, edited, or moved (where they ended up). Rejected and deleted ones are left out.
	 */
	public notePaths(): string[] {
		const paths = new Set<string>();
		if (this.ambient) paths.add(this.ambient.path);
		for (const step of this.steps) {
			if (step.approval?.state === 'rejected' || step.approval?.state === 'undone') continue;
			const path = step.toolName === 'move_note' ? step.args?.newPath : step.args?.path;
			if (NOTE_PATH_TOOLS.has(step.toolName) && typeof path === 'string' && path) paths.add(path);
		}
		return [...paths];
	}

	/**
	 * Agent-style summary, e.g. "Read 2 notes, edited roadmap": one clause per
	 * kind of work, naming the note when there is exactly one.
	 */
	private buildSummary(cancelled = false): { text: string; file?: boolean; pending?: boolean }[] {
		const pathsOf = (names: string[]) => [
			...new Set(
				this.steps
					.filter((s) => names.includes(s.toolName))
					.map((s) => (typeof s.args?.path === 'string' ? s.args.path : s.secondary ?? ''))
					.filter(Boolean),
			),
		];
		const count = (names: string[]) =>
			this.steps.filter((s) => names.includes(s.toolName)).length;

		const clauses: { text: string; file?: boolean; pending?: boolean }[][] = [];
		const fileClause = (verb: string, paths: string[], noun = 'note') => {
			if (paths.length === 0) return;
			if (paths.length === 1) {
				clauses.push([{ text: `${verb} ` }, { text: basename(paths[0]) ?? '', file: true }]);
			} else {
				clauses.push([{ text: `${verb} ${paths.length} ${noun}s` }]);
			}
		};

		const appliedPaths = (name: string) => [
			...new Set(
				this.steps
					.filter(
						(s) =>
							s.toolName === name &&
							(s.approval === undefined || s.approval.state === 'applied'),
					)
					.map((s) => (typeof s.args?.path === 'string' ? s.args.path : s.secondary ?? ''))
					.filter(Boolean),
			),
		];

		const searches = count(['search_notes']);
		if (searches) clauses.push([{ text: searches === 1 ? 'searched notes' : `searched notes ${searches} times` }]);
		const webSearches = count(['web_search', 'search_web']);
		if (webSearches) clauses.push([{ text: webSearches === 1 ? 'searched the web' : `searched the web ${webSearches} times` }]);
		if (count(['get_vault_overview'])) clauses.push([{ text: 'checked vault overview' }]);
		if (count(['list_notes'])) clauses.push([{ text: 'listed notes' }]);
		if (count(['get_daily_note'])) clauses.push([{ text: 'looked up the daily note' }]);
		if (count(['get_template'])) clauses.push([{ text: 'used a template' }]);
		const linkCalls = count(['inspect_links']);
		if (linkCalls) clauses.push([{ text: linkCalls === 1 ? 'inspected links' : `inspected links ${linkCalls} times` }]);
		fileClause('read', pathsOf(['read_note', 'get_note_outline']));
		fileClause('created', appliedPaths('create_note'));
		const writeTools = ['edit_note', 'patch_note', 'replace_block', 'append_note', 'update_frontmatter'];
		fileClause(
			'edited',
			[
				...new Set(
					this.steps
						.filter(
							(s) =>
								writeTools.includes(s.toolName) &&
								(s.approval === undefined || s.approval.state === 'applied'),
						)
						.map((s) => (typeof s.args?.path === 'string' ? s.args.path : s.secondary ?? ''))
						.filter(Boolean),
				),
			],
		);
		fileClause('moved', appliedPaths('move_note'));
		fileClause('deleted', appliedPaths('delete_note'));
		const pending = this.pendingApprovalCount();
		const rejected = this.steps.filter((s) => s.approval?.state === 'rejected').length;
		const skills = this.steps
			.map((s) => loadedSkillName(s.toolName, s.args))
			.filter((name): name is string => name !== undefined);
		if (skills.length === 1) clauses.push([{ text: 'loaded skill ' }, { text: skills[0] ?? '', file: true }]);
		else if (skills.length > 1) clauses.push([{ text: `loaded ${skills.length} skills` }]);

		const askedCount = this.steps
			.filter((s) => s.toolName === 'ask_question')
			.reduce((sum, s) => {
				const qs = Array.isArray(s.args?.questions) ? s.args.questions.length : 1;
				return sum + Math.max(1, qs);
			}, 0);
		if (askedCount === 1) clauses.push([{ text: 'asked a question' }]);
		else if (askedCount > 1) clauses.push([{ text: `asked ${askedCount} questions` }]);

		const known = new Set([
			'search_notes', 'web_search', 'search_web', 'get_vault_overview', 'list_notes', 'read_note', 'get_note_outline', 'inspect_links',
			'get_daily_note', 'get_template',
			'create_note', 'edit_note', 'patch_note', 'replace_block', 'append_note', 'update_frontmatter',
			'move_note', 'delete_note', 'load_skill', 'list_skills', 'ask_question', 'update_steps', 'update_focus',
		]);
		const other = this.steps.filter(
			(s) => !known.has(s.toolName) && !loadedSkillName(s.toolName, s.args),
		).length;
		if (other) clauses.push([{ text: `ran ${other} ${other === 1 ? 'tool' : 'tools'}` }]);

		if (clauses.length === 0 && this.planSteps.length > 0) {
			const doneCount = this.planSteps.filter((s) => s.status === 'done').length;
			const total = this.planSteps.length;
			clauses.push([
				{
					text:
						doneCount === total
							? `completed ${total} ${total === 1 ? 'step' : 'steps'}`
							: `completed ${doneCount} of ${total} steps`,
				},
			]);
		}

		const failed = this.steps.filter((s) => s.status === 'error').length;
		const parts: { text: string; file?: boolean; pending?: boolean }[] = [];
		clauses.forEach((clause, i) => {
			if (i > 0) parts.push({ text: ', ' });
			parts.push(...clause);
		});
		if (pending) {
			parts.push({
				text:
					parts.length > 0
						? ` · ${formatWaitingApprovalBadge(pending)}`
						: formatWaitingApprovalBadge(pending),
				pending: true,
			});
		}
		if (rejected) parts.push({ text: ` · ${rejected} rejected` });
		if (failed) parts.push({ text: ` · ${failed} failed` });
		if (cancelled && parts.length > 0) parts.push({ text: ' · stopped' });
		const first = parts[0];
		if (first && !first.file && !first.pending) {
			first.text = first.text.charAt(0).toUpperCase() + first.text.slice(1);
		}
		return parts;
	}

	/** Resolve a model-supplied path to an existing vault note, if any. */
	private resolveNote(path: unknown): TFile | null {
		if (typeof path !== 'string' || !path) return null;
		return this.app.metadataCache.getFirstLinkpathDest(path.replace(/\.md$/, ''), '');
	}

	private formatToolStep(
		toolName: string,
		args: Record<string, unknown>,
	): { primary: string; secondary?: string; isFile?: boolean } {
		const file = (primary: string) => ({
			primary,
			secondary: basename(args.path),
			isFile: true,
		});
		const skill = loadedSkillName(toolName, args);
		if (skill) return { primary: 'Load skill', secondary: skill };
		switch (toolName) {
			case 'search_notes':
				return { primary: 'Search notes', secondary: quoted(args.query) };
			case 'web_search':
			case 'search_web':
				return { primary: 'Web search', secondary: quoted(args.query) };
			case 'get_vault_overview': {
				const sections = Array.isArray(args.sections)
					? args.sections.filter((s): s is string => typeof s === 'string' && s.length > 0)
					: [];
				const parts = [
					typeof args.folder === 'string' && args.folder ? args.folder : '',
					sections.length > 0 && sections.length < 3 ? sections.join(', ') : '',
				].filter(Boolean);
				return {
					primary: 'Vault overview',
					secondary: parts.length > 0 ? parts.join(' · ') : undefined,
				};
			}
			case 'list_notes': {
				const where = isRecord(args.where)
					? Object.entries(args.where)
							.filter(([, v]) => ['string', 'number', 'boolean'].includes(typeof v))
							.map(([k, v]) => `${k}: ${v as string | number | boolean}`)
					: [];
				const filters = [
					typeof args.folder === 'string' ? args.folder : '',
					typeof args.tag === 'string' && args.tag ? `#${args.tag.replace(/^#/, '')}` : '',
					...where,
				].filter(Boolean);
				return {
					primary: 'List notes',
					secondary: filters.length > 0 ? filters.join(' · ') : quoted(args.query),
				};
			}
			case 'read_note':
				return file('Read');
			case 'get_daily_note':
				return { primary: 'Daily note', secondary: typeof args.date === 'string' ? args.date : 'today' };
			case 'get_template':
				return {
					primary: typeof args.name === 'string' && args.name ? 'Template' : 'List templates',
					secondary: typeof args.name === 'string' && args.name ? args.name : undefined,
				};
			case 'get_note_outline':
				return file('Outline');
			case 'inspect_links': {
				if (typeof args.path === 'string' && args.path) {
					return file('Inspect links');
				}
				const viewLabel =
					args.view === 'unresolved'
						? 'Unresolved links'
						: args.view === 'orphans'
							? 'Orphan notes'
							: args.view === 'hubs'
								? 'Hub notes'
								: undefined;
				const parts = [
					viewLabel,
					typeof args.folder === 'string' && args.folder ? args.folder : '',
				].filter(Boolean);
				return {
					primary: 'Inspect links',
					secondary: parts.length > 0 ? parts.join(' · ') : undefined,
				};
			}
			case 'create_note':
				return file('Create');
			case 'edit_note':
			case 'patch_note':
				return file('Edit');
			case 'replace_block':
				return file('Replace block');
			case 'append_note':
				return file('Append');
			case 'update_frontmatter':
				return file('Update properties');
			case 'move_note': {
				const target = basename(args.newPath);
				return {
					primary: 'Move',
					secondary: target ? `${basename(args.path) ?? ''} → ${target}` : basename(args.path),
					isFile: !target,
				};
			}
			case 'delete_note':
				return file('Delete');
			case 'list_skills':
				return { primary: 'List skills' };
			case 'ask_question': {
				const qs: unknown[] = Array.isArray(args.questions) ? args.questions : [];
				const firstQ = qs[0];
				const firstText =
					isRecord(firstQ) && typeof firstQ.question === 'string'
						? firstQ.question
						: undefined;
				return {
					primary: 'Ask question',
					secondary: qs.length > 1 ? `${qs.length} questions` : firstText,
				};
			}
			default: {
				// Unknown tools: sentence case, same file display as known ones.
				const words = toolName.replace(/[_-]+/g, ' ').trim();
				const primary = words.charAt(0).toUpperCase() + words.slice(1);
				return typeof args.path === 'string'
					? file(primary)
					: { primary, secondary: quoted(args.query) };
			}
		}
	}

	private render(): void {
		this.headerBtnEl = this.containerEl.createEl('button', {
			cls: 'antidian-thinking-header-btn',
			attr: {
				type: 'button',
				'aria-expanded': 'false',
			},
		});

		this.sparkleIconEl = this.headerBtnEl.createSpan({
			cls: 'antidian-thinking-sparkle-icon',
		});
		// Antidian logo; spins around its vertical axis while the turn is running.
		setIcon(this.sparkleIconEl, ANTIDIAN_ICON);

		this.statusTextEl = this.headerBtnEl.createSpan({
			cls: 'antidian-thinking-status-text is-shimmer',
			text: 'Thinking',
		});

		this.elapsedEl = this.headerBtnEl.createSpan({
			cls: 'antidian-thinking-elapsed',
			text: '',
		});

		this.chevronIconEl = this.headerBtnEl.createSpan({
			cls: 'antidian-thinking-chevron-icon collapse-icon is-collapsed',
		});
		setIcon(this.chevronIconEl, 'right-triangle');

		this.headerBtnEl.onclick = (e) => {
			e.stopPropagation();
			this.isExpanded = !this.isExpanded;
			this.updateHeader();
			this.renderSteps();
		};

		// Trace collapsible container
		this.traceWrapperEl = this.containerEl.createDiv({
			cls: 'antidian-thinking-trace-wrapper',
		});

		this.traceContentEl = this.traceWrapperEl.createDiv({
			cls: 'antidian-thinking-trace-content',
		});

		this.guideLineEl = this.traceContentEl.createSpan({
			cls: 'antidian-thinking-guideline',
			attr: { 'aria-hidden': 'true' },
		});

		this.rowsContainerEl = this.traceContentEl.createDiv({
			cls: 'antidian-thinking-rows-container',
		});

		this.planCardEl = this.containerEl.createDiv({
			cls: 'antidian-plan-card antidian-hidden',
			attr: { role: 'list', 'aria-label': 'Task progress' },
		});

		this.updateHeader();
	}

	private startLogoSpin(): void {
		if (this.logoSpin?.playState === 'running') return;
		const svg = this.sparkleIconEl.querySelector('svg');
		if (!svg || svg.win.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
		this.logoSpin?.cancel();
		this.logoSpin = svg.animate(
			[
				{ transform: `perspective(120px) rotateY(0deg)` },
				{ transform: `perspective(120px) rotateY(360deg)` },
			],
			{ duration: LOGO_SPIN_MS, iterations: Infinity, easing: 'linear' },
		);
	}

	/**
	 * Replace the endless spin with one that starts at the current angle and speed
	 * and decelerates to rest facing front.
	 */
	private spinDownLogo(): void {
		const spin = this.logoSpin;
		this.logoSpin = null;
		if (!spin || spin.playState !== 'running') {
			spin?.cancel();
			return;
		}
		const svg = this.sparkleIconEl.querySelector('svg');
		const elapsed = Number(spin.currentTime ?? 0);
		spin.cancel();
		// Traces replayed from a resumed session settle right away: no spin-down.
		if (!svg || elapsed < 250) return;

		const angle = ((elapsed % LOGO_SPIN_MS) / LOGO_SPIN_MS) * 360;
		let remaining = 360 - angle;
		// Too little left to slow down gracefully: coast through one more turn.
		if (remaining < 180) remaining += 360;
		// The easing starts at slope 2, so this duration matches the spin speed at handoff.
		const degPerMs = 360 / LOGO_SPIN_MS;
		const duration = (2 * remaining) / degPerMs;
		svg.animate(
			[
				{ transform: `perspective(120px) rotateY(${angle}deg)` },
				{ transform: `perspective(120px) rotateY(${angle + remaining}deg)` },
			],
			{ duration, easing: 'cubic-bezier(0.25, 0.5, 0.25, 1)' },
		);
	}

	private startElapsedTimer(): void {
		if (this.elapsedTimerId !== null || this.isSettled) return;
		this.updateElapsedLabel();
		this.elapsedTimerId = window.setInterval(() => {
			if (this.isSettled) {
				this.stopElapsedTimer();
				return;
			}
			this.updateElapsedLabel();
		}, 1000);
	}

	private stopElapsedTimer(): void {
		if (this.elapsedTimerId !== null) {
			window.clearInterval(this.elapsedTimerId);
			this.elapsedTimerId = null;
		}
	}

	private updateElapsedLabel(): void {
		if (!this.elapsedEl) return;
		if (this.isSettled) {
			this.elapsedEl.addClass('antidian-hidden');
			return;
		}
		const elapsedMs = performance.now() - this.startTime;
		if (elapsedMs < 1000) {
			this.elapsedEl.setText('');
			this.elapsedEl.addClass('antidian-hidden');
			return;
		}
		this.elapsedEl.removeClass('antidian-hidden');
		this.elapsedEl.setText(formatElapsedSeconds(elapsedMs));
	}

	private refreshLiveStatus(): void {
		if (this.isSettled) return;
		if (this.steps.some((s) => s.approval?.state === 'pending')) {
			this.activeStatus = 'Waiting for approval';
		} else if (this.steps.some((s) => s.questionState === 'waiting')) {
			this.activeStatus = 'Waiting for answer';
		} else if (this.explicitFocus) {
			this.activeStatus = this.explicitFocus;
		} else {
			const planFocus = getActivePlanFocus(this.planSteps);
			this.activeStatus = planFocus ?? this.fallbackStatus;
		}
		this.updateHeader();
	}

	private renderPlanCard(): void {
		if (!this.planCardEl) return;
		this.planCardEl.empty();
		if (this.planSteps.length === 0) {
			this.planCardEl.addClass('antidian-hidden');
			return;
		}
		this.planCardEl.removeClass('antidian-hidden');
		this.planCardEl.toggleClass('is-paused', this.isSettled);

		for (const step of this.planSteps) {
			const item = this.planCardEl.createDiv({
				cls: `antidian-plan-item is-${step.status}`,
				attr: { role: 'listitem' },
			});

			if (step.status === 'in_progress' && !this.isSettled) {
				const dots = item.createSpan({
					cls: 'antidian-plan-dots',
					attr: { 'aria-hidden': 'true' },
				});
				for (let i = 0; i < 4; i++) {
					dots.createSpan({ cls: 'antidian-plan-dot' });
				}
			} else {
				const icon = item.createSpan({
					cls: 'antidian-plan-icon',
					attr: { 'aria-hidden': 'true' },
				});
				const iconName =
					step.status === 'done'
						? 'check-circle'
						: step.status === 'failed'
							? 'alert-circle'
							: step.status === 'skipped'
								? 'minus-circle'
								: step.status === 'in_progress' && this.wasCancelled
									? 'ban'
									: 'circle';
				setIcon(icon, iconName);
			}

			item.createSpan({
				cls: 'antidian-plan-title',
				text: step.title,
			});
		}
	}

	private updateHeader(): void {
		this.headerBtnEl.setAttribute('aria-expanded', String(this.isExpanded));

		if (this.isSettled) {
			this.spinDownLogo();
			this.sparkleIconEl.removeClass('is-active');
			this.sparkleIconEl.addClass('is-settled');
			this.statusTextEl.removeClass('is-shimmer');
			this.statusTextEl.addClass('is-settled');
			this.elapsedEl?.addClass('antidian-hidden');
			this.statusTextEl.empty();
			for (const part of this.summaryParts ?? [{ text: this.activeStatus }]) {
				if (part.file) {
					this.statusTextEl.createSpan({ cls: 'antidian-thinking-status-file', text: part.text });
				} else if (part.pending) {
					this.statusTextEl.createSpan({ cls: 'antidian-thinking-status-pending', text: part.text });
				} else {
					this.statusTextEl.appendText(part.text);
				}
			}
		} else {
			this.startLogoSpin();
			this.sparkleIconEl.addClass('is-active');
			this.sparkleIconEl.removeClass('is-settled');
			this.statusTextEl.addClass('is-shimmer');
			this.statusTextEl.removeClass('is-settled');
			this.statusTextEl.setText(this.activeStatus);
			this.updateElapsedLabel();
		}

		this.chevronIconEl.toggleClass('is-collapsed', !this.isExpanded);
		this.traceWrapperEl.toggleClass('is-open', this.isExpanded);
	}

	/**
	 * Runs `fn` with step rendering deferred, then renders the trace once.
	 * Replaying a stored turn feeds every event through `handleStep`; rendering
	 * after each one would rebuild all earlier rows each time (quadratic).
	 */
	public batchUpdates(fn: () => void): void {
		this.renderBatchDepth++;
		try {
			fn();
		} finally {
			this.renderBatchDepth--;
			if (this.renderBatchDepth === 0 && this.renderDeferred) {
				this.renderDeferred = false;
				this.renderSteps();
			}
		}
	}

	/**
	 * Rows are rebuilt on every update; a rendered diff (Markdown, Mermaid) is
	 * kept per step and moved into the new panel instead of being drawn again.
	 */
	private renderCachedDiff(stepId: string, el: HTMLElement, fileDiff: FileDiff): void {
		const cached = this.diffCache.get(stepId);
		if (cached?.fileDiff === fileDiff) {
			el.appendChild(cached.el);
			return;
		}
		if (cached) this.component.removeChild(cached.component);
		const component = this.component.addChild(new Component());
		const host = el.createDiv();
		renderFileDiff(host, fileDiff, { app: this.app, component });
		this.diffCache.set(stepId, { fileDiff, el: host, component });
	}

	private renderSteps(): void {
		if (this.renderBatchDepth > 0) {
			this.renderDeferred = true;
			return;
		}
		this.rowsContainerEl.empty();
		this.stepRowEls.clear();
		this.renderAmbientRow();

		if (this.steps.length === 0) {
			this.renderThoughtPhases(0);
			return;
		}

		for (let stepIndex = 0; stepIndex < this.steps.length; stepIndex++) {
			this.renderThoughtPhases(stepIndex);
			const step = this.steps[stepIndex];
			if (!step) continue;
			// Main Step Row
			const renderDetail = buildToolDetail(
				{
					toolName: step.toolName,
					status: step.status === 'cancelled' ? 'done' : step.status,
					args: step.args,
					output: step.output,
					error: step.error,
					fileDiff: step.fileDiff,
					sourceCount: step.sources?.length ?? 0,
				},
				{
					app: this.app,
					hoverParent: this.hoverParent,
					showRaw: this.getShowRawToolData(),
					renderDiff: (el, fileDiff) => this.renderCachedDiff(step.id, el, fileDiff),
				},
			);
			const hasApprovalControls =
				step.approval?.state === 'pending' ||
				(step.approval?.state === 'applied' &&
					Boolean(step.approval.appliedChangeSetId) &&
					Boolean(this.undoChange));
			const hasPanel = renderDetail !== null || hasApprovalControls;
			const isOpen = hasPanel && this.openStepIds.has(step.id);
			const row = this.rowsContainerEl.createDiv({
				cls: 'antidian-thinking-row',
			});
			if (step.callId) {
				this.stepRowEls.set(step.callId, row);
			}
			row.toggleClass('is-expandable', hasPanel);
			row.toggleClass('is-selected', isOpen);

			// Status icon
			if (
				step.approval?.state === 'pending' ||
				step.questionState === 'waiting'
			) {
				const wait = row.createSpan({ cls: 'antidian-thinking-row-await' });
				setIcon(wait, 'hand');
			} else if (step.status === 'running') {
				row.createSpan({ cls: 'antidian-thinking-row-spinner' });
			} else if (step.status === 'done') {
				const check = row.createSpan({ cls: 'antidian-thinking-row-check' });
				setIcon(check, 'check');
			} else if (step.status === 'cancelled') {
				const stopIcon = row.createSpan({ cls: 'antidian-thinking-row-cancelled' });
				setIcon(stopIcon, 'ban');
			} else {
				const errIcon = row.createSpan({ cls: 'antidian-thinking-row-err' });
				setIcon(errIcon, 'alert-circle');
			}

			// Primary label
			row.createSpan({
				cls: 'antidian-thinking-row-primary',
				text: step.primary,
			});

			// Secondary details: target note (as a link) or search query.
			const changedPath = step.fileDiff && !step.fileDiff.newPath ? step.fileDiff.path : undefined;
			const targetPath =
				typeof step.args?.path === 'string'
					? (changedPath ?? step.args.path)
					: isRecord(step.output) && typeof step.output.path === 'string'
						? step.output.path
						: undefined;
			if (step.secondary && targetPath && step.isFile) {
				this.renderFileLink(row, targetPath, step.secondary);
			} else if (step.secondary) {
				row.createSpan({
					cls: 'antidian-thinking-row-secondary',
					text: step.secondary,
				});
			}

			// Compact inline stats for plain read_note calls (no expand button needed)
			const readMeta = this.formatReadNoteInlineMeta(step);
			if (readMeta) {
				row.createSpan({
					cls: 'antidian-thinking-row-secondary',
					text: readMeta,
				});
			}

			// Diff stats
			renderDiffStat(row, step.add, step.del, 'antidian-thinking-row-diff');

			// Outcome tag for writes, visible even when the row is collapsed.
			if (step.approval) {
				const label = {
					pending: 'Needs approval',
					applied: step.approval.autoApproved ? 'Auto-applied' : 'Applied',
					rejected: 'Rejected',
					undone: 'Undone',
				}[step.approval.state];
				row.createSpan({
					cls: `antidian-thinking-row-tag is-${step.approval.state}`,
					text: label,
				});
			} else if (step.questionState) {
				const metaMap = {
					waiting: { label: 'Waiting for answer', cls: 'is-pending' },
					answered: { label: 'Answered', cls: 'is-applied' },
					skipped: { label: 'Skipped', cls: 'is-rejected' },
					cancelled: { label: 'Cancelled', cls: 'is-rejected' },
				}[step.questionState];
				row.createSpan({
					cls: `antidian-thinking-row-tag ${metaMap.cls}`,
					text: metaMap.label,
				});
			}

			// Only rows with something to show are expandable.
			if (hasPanel) {
				const chevron = row.createSpan({
					cls: `antidian-thinking-row-chevron collapse-icon ${isOpen ? '' : 'is-collapsed'}`,
				});
				setIcon(chevron, 'right-triangle');
				row.setAttribute('role', 'button');
				row.setAttribute('tabindex', '0');
				row.setAttribute('aria-expanded', String(isOpen));
				const toggle = () => {
					if (this.openStepIds.has(step.id)) this.openStepIds.delete(step.id);
					else this.openStepIds.add(step.id);
					this.renderSteps();
				};
				row.onclick = (e) => {
					e.stopPropagation();
					toggle();
				};
				row.onkeydown = (e) => {
					if (e.key === 'Enter' || e.key === ' ') {
						e.preventDefault();
						toggle();
					}
				};
			}

			if (isOpen) {
				const panel = this.rowsContainerEl.createDiv({ cls: 'antidian-thinking-step-detail' });
				renderDetail?.(panel);
				this.renderApprovalControls(panel, step);
			}

			// Render matching sources if search returned items
			if (step.sources && step.sources.length > 0) {
				const visibleSources = step.sources.slice(0, 3);
				for (const src of visibleSources) {
					const srcRow = this.rowsContainerEl.createEl(
						src.href ? 'a' : 'div',
						{
							cls: 'antidian-thinking-source-row',
							attr: src.href
								? { href: src.href, target: '_blank', rel: 'noopener noreferrer' }
								: {},
						},
					);

					// Grey source icon
					const iconSpan = srcRow.createSpan({
						cls: 'antidian-thinking-source-icon',
					});
					setIcon(iconSpan, src.href ? 'globe' : 'file-text');

					srcRow.createSpan({
						cls: 'antidian-thinking-source-title',
						text: src.title,
					});

					if (src.subtitle) {
						srcRow.createSpan({
							cls: 'antidian-thinking-source-subtitle',
							text: src.subtitle,
						});
					}

					// Vault notes behave like internal links (hover preview, mod-click).
					if (src.path && !src.href) {
						bindNoteLink(this.app, srcRow, {
							path: src.path,
							hoverParent: this.hoverParent,
						});
					}
				}

				if (step.sources.length > 3) {
					const moreSpan = this.rowsContainerEl.createSpan({
						cls: 'antidian-thinking-more-count',
					});
					moreSpan.setText(`+${step.sources.length - 3} more`);
				}
			}

		}
		this.renderThoughtPhases(this.steps.length);
		this.renderBulkApproval();
	}

	/** With several writes waiting, one bar decides them all. */
	private renderBulkApproval(): void {
		const count = this.pendingApprovalCount();
		if (count < 2) return;
		const bar = this.rowsContainerEl.createDiv({
			cls: 'antidian-approval-bar is-pending antidian-approval-bulk',
		});
		bar.createSpan({ cls: 'antidian-approval-label', text: `${count} changes waiting` });
		const actions = bar.createDiv({ cls: 'antidian-approval-actions' });
		createButton(actions, { text: 'Reject all', onClick: () => this.resolveAllPending('reject') });
		createButton(actions, {
			text: 'Approve all',
			icon: 'check',
			variant: 'primary',
			onClick: () => this.resolveAllPending('approve'),
		});
	}

	private renderAmbientRow(): void {
		if (!this.ambient) return;
		const row = this.rowsContainerEl.createDiv({ cls: 'antidian-thinking-row' });
		const icon = row.createSpan({ cls: 'antidian-thinking-row-icon' });
		setIcon(icon, 'file-text');
		row.createSpan({ cls: 'antidian-thinking-row-primary', text: 'Active note' });
		this.renderFileLink(row, this.ambient.path, basename(this.ambient.path) ?? this.ambient.path);
		if (this.ambient.selection) {
			const sel = row.createSpan({
				cls: 'antidian-thinking-row-tag',
				text: '+ selection',
			});
			setTooltip(sel, this.ambient.selection, { placement: 'top' });
		}
	}

	/** File name in a row: an internal link when the note exists, plain text otherwise. */
	private formatReadNoteInlineMeta(step: ThinkingStep): string | null {
		if (step.toolName !== 'read_note' || step.status !== 'done') return null;
		if (!isRecord(step.output)) return null;
		if (typeof step.output.mimeType === 'string') {
			const size = typeof step.output.size === 'number' ? step.output.size : 0;
			return `· ${step.output.mimeType} · ${Math.ceil(size / 1024).toLocaleString()} KB`;
		}
		const content =
			typeof step.output.content === 'string' ? step.output.content : undefined;
		const size = originalTextSize(step.output, 'content');
		if (content === undefined && !size) return null;

		const lines =
			size?.lines ?? (content ? content.split('\n').length : 0);
		const chars = size?.chars ?? (content?.length ?? 0);
		const heading =
			typeof step.output.heading === 'string' && step.output.heading.trim()
				? `#${step.output.heading.trim()}`
				: undefined;
		const parts: string[] = [];
		if (heading) parts.push(heading);
		parts.push(`${lines.toLocaleString()} line${lines === 1 ? '' : 's'}`);
		if (chars > 0) {
			const charLabel =
				chars >= 1000 ? `${(chars / 1000).toFixed(1)}k` : String(chars);
			parts.push(`${charLabel} chars`);
		}
		return `· ${parts.join(' · ')}`;
	}

	private renderFileLink(row: HTMLElement, path: unknown, label: string): void {
		const file = this.resolveNote(path);
		const el = row.createSpan({
			cls: 'antidian-thinking-row-secondary',
			text: label,
		});
		if (file) {
			el.addClass('is-link');
			bindNoteLink(this.app, el, { path: file.path, hoverParent: this.hoverParent });
		}
	}

	/**
	 * Ask mode: show the write's diff on its tool row with Approve / Reject and
	 * wait. The tool call has already returned "pending" to the model, so this
	 * can outlast the turn; the gate applies or discards the write when decided.
	 */
	public requestApproval(request: ApprovalRequest): Promise<ApprovalDecision> {
		const step =
			this.steps.find((s) => s.callId === request.callId) ??
			[...this.steps].reverse().find(
				(s) => s.toolName === request.toolName && s.status === 'running',
			);
		if (!step) return Promise.resolve('reject');

		return new Promise<ApprovalDecision>((resolve) => {
			step.fileDiff = request.diff;
			step.approval = {
				state: 'pending',
				...(request.risk ? { riskSummary: request.risk.summary } : {}),
				resolve: (decision) => {
					step.approval = { state: decision === 'approve' ? 'applied' : 'rejected' };
					this.fallbackStatus = 'Thinking';
					if (this.isSettled) {
						this.refreshSettledSummary();
					} else {
						this.refreshLiveStatus();
					}
					this.renderSteps();
					this.notifyPendingApprovalsChange();
					resolve(decision);
				},
			};
			this.openStepIds.add(step.id);
			this.isExpanded = true;
			if (this.isSettled) {
				this.refreshSettledSummary();
			} else {
				this.refreshLiveStatus();
			}
			this.renderSteps();
			this.notifyPendingApprovalsChange();
			this.containerEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
		});
	}

	/** Pending approvals from this turn in step order. */
	public getPendingApprovals(): PendingReviewItem[] {
		const items: PendingReviewItem[] = [];
		this.steps.forEach((step, stepIndex) => {
			if (step.approval?.state !== 'pending' || !step.callId) return;
			const diff = step.fileDiff;
			const path =
				diff?.path ??
				(typeof step.args?.path === 'string' ? step.args.path : '');
			if (!path) return;
			items.push({
				callId: step.callId,
				path,
				toolName: step.toolName,
				operationType: diff?.operationType ?? 'edit',
				additions: diff?.additions ?? step.add ?? 0,
				deletions: diff?.deletions ?? step.del ?? 0,
				newPath: diff?.newPath,
				diff,
				stepIndex,
			});
		});
		return items;
	}

	/** Expands the trace and scrolls the sidebar diff row for `callId` into view. */
	public revealStep(callId: string): boolean {
		const step = this.steps.find((s) => s.callId === callId);
		if (!step) return false;
		this.isExpanded = true;
		this.openStepIds.add(step.id);
		this.updateHeader();
		this.renderSteps();
		const rowEl = this.stepRowEls.get(callId);
		if (rowEl) {
			rowEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
			rowEl.addClass('is-review-highlight');
			window.setTimeout(() => rowEl.removeClass('is-review-highlight'), 1400);
		}
		return true;
	}

	private notifyPendingApprovalsChange(): void {
		if (this.suppressingPendingNotify) return;
		this.onPendingApprovalsChange?.();
	}

	/** Resolve a specific pending approval externally (e.g. from inline editor diff). */
	public resolveApproval(callId: string, decision: ApprovalDecision): boolean {
		const step = this.steps.find(
			(s) => s.callId === callId && s.approval?.state === 'pending',
		);
		if (!step?.approval?.resolve) return false;
		step.approval.resolve(decision);
		return true;
	}

	/** True if this turn has at least one applied edit that can be undone. */
	public hasUndoableChanges(): boolean {
		return (
			Boolean(this.undoChange) &&
			this.steps.some(
				(s) =>
					s.approval?.state === 'applied' &&
					Boolean(s.approval.appliedChangeSetId),
			)
		);
	}

	/** IDs of this turn's applied edits that can be undone, in order. */
	public appliedChangeSetIds(): string[] {
		if (!this.undoChange) return [];
		return this.steps
			.map((s) => (s.approval?.state === 'applied' ? s.approval.appliedChangeSetId : undefined))
			.filter((id): id is string => Boolean(id));
	}

	/** Shows these edits as undone (they were undone elsewhere). */
	public markUndone(changeSetIds: ReadonlySet<string>): void {
		let changed = false;
		for (const step of this.steps) {
			const id = step.approval?.state === 'applied' ? step.approval.appliedChangeSetId : undefined;
			if (id && changeSetIds.has(id)) {
				step.approval = { state: 'undone' };
				changed = true;
			}
		}
		if (changed) this.renderSteps();
	}

	/** Undoes every applied edit from this turn in reverse (LIFO) order. */
	public async undoAllApplied(): Promise<number> {
		if (!this.undoChange) return 0;
		const targets = [...this.steps]
			.reverse()
			.filter(
				(s) =>
					s.approval?.state === 'applied' &&
					Boolean(s.approval.appliedChangeSetId),
			);
		if (targets.length === 0) return 0;

		const confirmed = await confirmAction(this.app, {
			title:
				targets.length === 1
					? 'Undo this change?'
					: `Undo ${targets.length} changes from this turn?`,
			message:
				'This restores the affected note(s) to how they were before this turn. Later edits to the same note may be lost.',
			cta: 'Undo',
			tone: 'primary',
			icon: 'undo',
		});
		if (!confirmed) return 0;

		let reverted = 0;
		for (const step of targets) {
			const id = step.approval?.appliedChangeSetId;
			if (!id || !step.approval) continue;
			step.approval.busy = true;
			this.renderSteps();
			try {
				await this.undoChange(id);
				step.approval = { state: 'undone' };
				reverted++;
			} catch (err) {
				step.approval.busy = false;
				new Notice(
					`Undo failed: ${err instanceof Error ? err.message : String(err)}`,
				);
				break;
			}
		}
		this.renderSteps();
		return reverted;
	}

	/** Writes from this turn still waiting for Approve / Reject. */
	public pendingApprovalCount(): number {
		return this.steps.filter((s) => s.approval?.state === 'pending').length;
	}

	/** Decides every write still waiting, in the order the agent made them. */
	public resolveAllPending(decision: ApprovalDecision): number {
		const pending = this.steps.filter((s) => s.approval?.state === 'pending');
		if (pending.length === 0) return 0;
		this.suppressingPendingNotify = true;
		try {
			for (const step of pending) step.approval?.resolve?.(decision);
		} finally {
			this.suppressingPendingNotify = false;
		}
		this.notifyPendingApprovalsChange();
		return pending.length;
	}

	/** Reject every write still waiting (view closed or session reset). */
	public cancelPendingApprovals(): void {
		this.resolveAllPending('reject');
	}

	/** Read the gate's outcome (applied / rejected) from the tool's final output. */
	private applyReviewOutcome(step: ThinkingStep, output: unknown): void {
		if (!isRecord(output)) return;
		if (isRecord(output._diff)) step.fileDiff = output._diff as unknown as FileDiff;
		if (output.applied === true) {
			step.approval = {
				state: 'applied',
				appliedChangeSetId:
					typeof output.appliedChangeSetId === 'string' ? output.appliedChangeSetId : undefined,
				autoApproved: output.autoApproved === true,
			};
		} else if (output.rejectedByUser === true) {
			step.approval = { state: 'rejected' };
		}
	}

	/** Approve / Reject while pending; Applied + Undo or Rejected afterwards. */
	private renderApprovalControls(parent: HTMLElement, step: ThinkingStep): void {
		const approval = step.approval;
		if (!approval) return;
		const bar = parent.createDiv({ cls: 'antidian-approval-bar' });

		if (approval.state === 'pending') {
			bar.addClass('is-pending');
			// The full path: notes can share a name, and the model may have written only that.
			const diff = step.fileDiff;
			const target = diff ? (diff.newPath ? `${diff.path} → ${diff.newPath}` : diff.path) : undefined;
			if (approval.riskSummary) {
				bar.addClass('is-risky');
				const label = bar.createSpan({ cls: 'antidian-approval-label' });
				const icon = label.createSpan({ cls: 'antidian-approval-risk-icon' });
				setIcon(icon, 'shield-alert');
				label.createSpan({ text: `Auto mode asks first: this ${approval.riskSummary}.${target ? ` (${target})` : ''}` });
			} else {
				bar.createSpan({ cls: 'antidian-approval-label', text: target ? `Apply this change to ${target}?` : 'Apply this change?' });
			}
			const actions = bar.createDiv({ cls: 'antidian-approval-actions' });
			createButton(actions, { text: 'Reject', onClick: () => approval.resolve?.('reject') });
			createButton(actions, {
				text: 'Approve',
				icon: 'check',
				variant: 'primary',
				onClick: () => approval.resolve?.('approve'),
			});
			return;
		}

		if (approval.state === 'rejected') {
			createBadge(bar, 'Rejected', 'neutral', 'x');
			return;
		}
		if (approval.state === 'undone') {
			createBadge(bar, 'Undone', 'neutral', 'undo');
			return;
		}

		createBadge(bar, approval.autoApproved ? 'Applied automatically' : 'Applied', 'success', 'check');
		const changeSetId = approval.appliedChangeSetId;
		if (changeSetId && this.undoChange) {
			createIconButton(bar.createDiv({ cls: 'antidian-approval-actions' }), {
				icon: 'undo',
				label: 'Undo this change',
				disabled: approval.busy === true,
				onClick: () => void this.undoStep(step, changeSetId),
			});
		}
	}

	private async undoStep(step: ThinkingStep, changeSetId: string): Promise<void> {
		const name = step.secondary ?? 'this note';
		const confirmed = await confirmAction(this.app, {
			title: 'Undo this change?',
			message: `This restores ${name} to how it was before this change. Later changes to the same note may be lost.`,
			cta: 'Undo',
			tone: 'primary',
			icon: 'undo',
		});
		if (!confirmed || !this.undoChange || !step.approval) return;
		step.approval.busy = true;
		this.renderSteps();
		try {
			await this.undoChange(changeSetId);
			step.approval = { state: 'undone' };
		} catch (err) {
			step.approval.busy = false;
			new Notice(`Undo failed: ${err instanceof Error ? err.message : String(err)}`);
		}
		this.renderSteps();
	}

	private renderThoughtPhases(afterStep: number): void {
		for (const phase of this.thoughtPhases) {
			if (!phase.displayedText || phase.afterStep !== afterStep) continue;
			if (!phase.el) {
				const el = createDiv({
					cls: 'antidian-thinking-model-text is-streaming',
				});
				el.setText(phase.displayedText);
				el.onclick = (e) => {
					if (!el.hasClass('is-clamped') && !phase.userExpanded) return;
					e.stopPropagation();
					phase.userExpanded = !phase.userExpanded;
					el.toggleClass('is-expanded', phase.userExpanded);
					this.updateClamp(phase);
				};
				phase.el = el;
			}
			// Re-attach the same element: no re-render, no new Markdown children.
			this.rowsContainerEl.appendChild(phase.el);
			this.finalizePhaseIfDone(phase);
			this.updateClamp(phase);
		}
	}
}
