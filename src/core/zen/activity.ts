export type ZenActivityTone = 'idle' | 'working' | 'action-required' | 'error' | 'done';

export type ZenActivityPhase =
	| { kind: 'thinking' }
	| { kind: 'tool'; toolName: string; label?: string; callId?: string }
	| { kind: 'text' };

export interface ZenActivityPreview {
	text: string;
	tone: ZenActivityTone;
	icon?: string;
}

export interface ZenActivityInput {
	isRunning: boolean;
	requiresAction: boolean;
	pendingApprovalCount: number;
	focusText?: string;
	phase?: ZenActivityPhase;
	lastUserText?: string;
	lastAgentText?: string;
	hasError?: boolean;
	durationMs?: number;
	justCompleted?: boolean;
}

export interface OutlineBox {
	left: number;
	top: number;
	right: number;
	bottom: number;
	radius: number;
}

const MAX_PREVIEW_CHARS = 180;

const TOOL_ICON_MAP: Record<string, string> = {
	read_note: 'file-text',
	get_note_outline: 'list-tree',
	search_notes: 'search',
	web_search: 'globe',
	search_web: 'globe',
	inspect_links: 'git-fork',
	list_notes: 'folder-open',
	get_vault_overview: 'folder-open',
	create_note: 'file-plus',
	edit_note: 'file-pen',
	patch_note: 'file-pen',
	replace_block: 'file-pen',
	append_note: 'file-pen',
	update_frontmatter: 'file-pen',
	move_note: 'file-input',
	delete_note: 'trash-2',
	list_skills: 'sparkles',
};

export function zenToolIcon(toolName: string): string {
	return TOOL_ICON_MAP[toolName] ?? 'wrench';
}

const TOOL_VERB_MAP: Record<string, string> = {
	read_note: 'Reading',
	get_note_outline: 'Outlining',
	create_note: 'Creating',
	edit_note: 'Editing',
	patch_note: 'Editing',
	replace_block: 'Editing',
	append_note: 'Appending',
	update_frontmatter: 'Updating',
	delete_note: 'Deleting',
	move_note: 'Moving',
};

export function formatZenToolLabel(
	toolName: string,
	args: Record<string, unknown> = {},
): string {
	if (toolName === 'search_notes') {
		const q = typeof args.query === 'string' ? args.query.trim() : '';
		return q ? `Searching notes: ${q}` : 'Searching notes';
	}
	if (toolName === 'web_search' || toolName === 'search_web') {
		const q = typeof args.query === 'string' ? args.query.trim() : '';
		return q ? `Searching web: ${q}` : 'Searching the web';
	}
	if (toolName === 'inspect_links') return 'Inspecting links';
	if (toolName === 'get_vault_overview') return 'Scanning vault overview';
	if (toolName === 'list_notes') return 'Listing notes';
	if (toolName === 'list_skills') return 'Checking skills';
	const verb = TOOL_VERB_MAP[toolName];
	if (verb) {
		const rawPath = typeof args.path === 'string' ? args.path : '';
		const name = rawPath.split('/').pop()?.replace(/\.md$/, '') ?? '';
		return name ? `${verb} ${name}` : verb;
	}
	return `Running ${toolName.replace(/_/g, ' ')}`;
}

export function formatZenDuration(ms: number): string {
	const totalSecs = Math.max(1, Math.round(ms / 1000));
	if (totalSecs < 60) return `${totalSecs}s`;
	const mins = Math.floor(totalSecs / 60);
	const secs = totalSecs % 60;
	return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
}

function stripInlineMarkdown(text: string): string {
	return text
		.replace(/!\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_m, target: string, alias?: string) => alias ?? target)
		.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_m, target: string, alias?: string) => alias ?? target)
		.replace(/!?\[([^\]]+)\]\([^)]+\)/g, '$1')
		.replace(/`([^`]+)`/g, '$1')
		.replace(/\*\*([^*]+)\*\*/g, '$1')
		.replace(/__([^_]+)__/g, '$1')
		.replace(/~~([^~]+)~~/g, '$1')
		.replace(/(^|\s)\*([^*]+)\*(?=\s|[.,!?;:]|$)/g, '$1$2')
		.replace(/(^|\s)_([^_]+)_(?=\s|[.,!?;:]|$)/g, '$1$2');
}

function firstLinePreview(raw?: string): string {
	if (!raw) return '';
	for (const line of raw.slice(0, 2000).split(/\r?\n/)) {
		const cleaned = stripInlineMarkdown(
			line.replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)/, ''),
		)
			.replace(/\s+/g, ' ')
			.trim();
		if (cleaned) {
			return cleaned.length > MAX_PREVIEW_CHARS
				? `${cleaned.slice(0, MAX_PREVIEW_CHARS - 1)}…`
				: cleaned;
		}
	}
	return '';
}

export function formatZenActivityPreview(input: ZenActivityInput): ZenActivityPreview {
	if (input.requiresAction) {
		return { text: 'Action required — answer prompt in composer', tone: 'action-required' };
	}
	if (input.pendingApprovalCount > 0) {
		const count = input.pendingApprovalCount;
		return {
			text: `${count} pending ${count === 1 ? 'change' : 'changes'} awaiting review`,
			tone: 'action-required',
		};
	}
	if (input.isRunning) {
		if (input.phase?.kind === 'tool') {
			const toolLabel =
				firstLinePreview(input.phase.label) ||
				`Running ${input.phase.toolName.replace(/_/g, ' ')}`;
			return {
				text: toolLabel,
				tone: 'working',
				icon: zenToolIcon(input.phase.toolName),
			};
		}
		const focus = firstLinePreview(input.focusText);
		if (focus) return { text: focus, tone: 'working' };
		if (input.phase?.kind === 'thinking') {
			return { text: 'Thinking…', tone: 'working', icon: 'sparkles' };
		}
		const agentPreview = firstLinePreview(input.lastAgentText);
		if (agentPreview) return { text: agentPreview, tone: 'working' };
		return { text: 'Working…', tone: 'working' };
	}
	if (input.hasError) {
		return { text: 'Error in last response', tone: 'error' };
	}
	const reply = firstLinePreview(input.lastAgentText);
	if (reply) {
		const text =
			input.durationMs !== undefined
				? `Worked for ${formatZenDuration(input.durationMs)} · ${reply}`
				: reply;
		return input.justCompleted
			? { text, tone: 'done', icon: 'check-circle-2' }
			: { text, tone: 'idle' };
	}
	if (input.durationMs !== undefined) {
		const text = `Worked for ${formatZenDuration(input.durationMs)}`;
		return input.justCompleted
			? { text, tone: 'done', icon: 'check-circle-2' }
			: { text, tone: 'idle' };
	}
	const prompt = firstLinePreview(input.lastUserText);
	if (prompt) return { text: prompt, tone: 'idle' };
	return { text: 'Conversation ready', tone: 'idle' };
}

function num(value: number): number {
	return Math.round(value * 100) / 100;
}

function arc(radius: number, x: number, y: number): string {
	return `A ${num(radius)} ${num(radius)} 0 0 1 ${num(x)} ${num(y)}`;
}

export function dockOutlinePath(composer: OutlineBox, drawer: OutlineBox | null): string {
	const rMax = Math.max(
		0,
		Math.min(
			composer.radius,
			(composer.right - composer.left) / 2,
			(composer.bottom - composer.top) / 2,
		),
	);
	const topR = drawer
		? Math.max(0, Math.min(rMax, drawer.left - composer.left, composer.right - drawer.right))
		: rMax;
	const parts = [`M ${num(composer.left + topR)} ${num(composer.top)}`];
	if (drawer) {
		const dr = Math.min(
			drawer.radius,
			(drawer.right - drawer.left) / 2,
			composer.top - drawer.top,
		);
		parts.push(
			`L ${num(drawer.left)} ${num(composer.top)}`,
			`L ${num(drawer.left)} ${num(drawer.top + dr)}`,
			arc(dr, drawer.left + dr, drawer.top),
			`L ${num(drawer.right - dr)} ${num(drawer.top)}`,
			arc(dr, drawer.right, drawer.top + dr),
			`L ${num(drawer.right)} ${num(composer.top)}`,
		);
	}
	parts.push(
		`L ${num(composer.right - topR)} ${num(composer.top)}`,
		arc(topR, composer.right, composer.top + topR),
		`L ${num(composer.right)} ${num(composer.bottom - rMax)}`,
		arc(rMax, composer.right - rMax, composer.bottom),
		`L ${num(composer.left + rMax)} ${num(composer.bottom)}`,
		arc(rMax, composer.left, composer.bottom - rMax),
		`L ${num(composer.left)} ${num(composer.top + topR)}`,
		arc(topR, composer.left + topR, composer.top),
		'Z',
	);
	return parts.join(' ');
}

export interface ZenComposerStackMetrics {
	text: string;
	hasMediaOrQueue: boolean;
	cardInnerWidth: number;
	controlsWidth: number;
	textWidth: number;
	inputHorizontalInset: number;
	clearance?: number;
}

/**
 * Decides whether the Zen composer controls drop to their own row below the textarea.
 * Empty drafts keep controls inline so the placeholder truncates inside a single pill row.
 */
export function shouldStackZenComposer(metrics: ZenComposerStackMetrics): boolean | null {
	if (metrics.hasMediaOrQueue) return true;
	if (!metrics.text) return false;
	if (metrics.text.includes('\n')) return true;
	if (metrics.cardInnerWidth <= 0) return null;
	const clearance = metrics.clearance ?? 16;
	const available =
		metrics.cardInnerWidth -
		metrics.controlsWidth -
		metrics.inputHorizontalInset -
		clearance;
	return metrics.textWidth > available;
}

export function resolveZenPanelPreview(
	activity: ZenActivityInput,
	hasHistory: boolean,
	title: string,
	connectionHint?: ZenActivityPreview | null,
): ZenActivityPreview {
	if (activity.isRunning || activity.requiresAction || activity.pendingApprovalCount > 0 || activity.hasError) {
		return formatZenActivityPreview(activity);
	}
	if (connectionHint) return connectionHint;
	return hasHistory ? formatZenActivityPreview(activity) : { text: title, tone: 'idle' };
}

export type TextEditingShortcut = 'a' | 'c' | 'v' | 'x' | 'y' | 'z';

const EDITING_SHORTCUT_KEYS = new Set<string>(['a', 'c', 'v', 'x', 'y', 'z']);

/** Identifies native text editing / clipboard shortcuts that Obsidian hotkeys must not swallow inside inputs. */
export function getTextEditingShortcut(event: {
	key: string;
	ctrlKey: boolean;
	metaKey: boolean;
	altKey: boolean;
	shiftKey: boolean;
	isComposing?: boolean;
}, isMac = false): TextEditingShortcut | null {
	if (event.isComposing || event.altKey) return null;
	if (isMac ? !event.metaKey : !event.ctrlKey && !event.metaKey) return null;
	const key = event.key.toLowerCase();
	if (!EDITING_SHORTCUT_KEYS.has(key)) return null;
	if (event.shiftKey && key !== 'v' && key !== 'z') return null;
	return key as TextEditingShortcut;
}

/** These use the focused native input and must never call preventDefault. */
export function usesNativeZenEditing(shortcut: TextEditingShortcut): boolean {
	return shortcut === 'z' || shortcut === 'y' || shortcut === 'v';
}

/** Confines Zen shortcuts to their focused input without cancelling its native editing action. */
export function isolateZenEditingEvent(
	event: { stopImmediatePropagation(): void; preventDefault(): void },
	shortcut: TextEditingShortcut,
): boolean {
	event.stopImmediatePropagation();
	if (usesNativeZenEditing(shortcut)) return true;
	event.preventDefault();
	return false;
}

export function shouldRefreshZenComposer<T>(
	records: readonly { target: T }[],
	slot: T,
	isMeasurementNode: (target: T) => boolean,
): boolean {
	return records.some(({ target }) => target !== slot && !isMeasurementNode(target));
}
