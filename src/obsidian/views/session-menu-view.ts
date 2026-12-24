import { Menu, setIcon, setTooltip } from 'obsidian';
import type { AcpSessionSummary } from '../../core/models/antigravity-acp';
import type { SideThreadIndex, SideThreadRecord } from '../../core/side-chat/threads';
import {
	MatchRange,
	type SessionForkRelation,
	type SessionTreeNode,
	UNTITLED_SESSION,
	buildSessionTree,
	formatForkedTitle,
	formatRelativeTime,
	groupSessionTreeByRecency,
	searchSessions,
} from './session-format';
import { MenuGlider } from './menu-glider';
import { renderTabMark } from './tab-mark';
import { MIN_LIST_WIDTH, columnWidth, type TabActivity } from './tab-state';

export interface SessionMenuOptions {
	/** Heading of the session list: this vault's sessions. */
	getVaultName: () => string;
	listSessions: () => Promise<AcpSessionSummary[]>;
	getCurrentSessionId: () => string | null;
	getSessionForks?: () => Record<string, SessionForkRelation>;
	getSessionTitles?: () => Record<string, string>;
	/** Side threads by conversation, listed under it beside its forks. */
	getSideThreads?: () => SideThreadIndex | undefined;
	onSelectSession: (session: AcpSessionSummary) => void;
	/** Opens `session` and reopens its side thread `threadId`. */
	onSelectSideThread?: (session: AcpSessionSummary, threadId: string) => void;
	onDeleteSideThread?: (sessionId: string, threadId: string) => void | Promise<void>;
	onNewSession: () => void;
	onRenameSession?: (sessionId: string, newTitle: string) => void | Promise<void>;
	onDeleteSession?: (sessionId: string) => void | Promise<void>;
	/** Remembered drawer width in px (null = default). */
	loadDrawerWidth?: () => number | null;
	saveDrawerWidth?: (width: number | null) => void;
	getDeletedSessions: () => string[];
	/** Pinned session IDs, in display order. */
	getPinnedSessions?: () => string[];
	setPinnedSessions?: (ids: string[]) => void;
	/** Conversations open in tabs, by session ID: their title and what they need. */
	getOpenTabs: () => Map<string, { title: string; activity: TabActivity }>;
	/** Whether to show the list as a column where there is room. */
	isColumnOn: () => boolean;
	/** Keeps the user's choice and applies it in every tab (`updateColumn`). */
	setColumnOn: (on: boolean) => void;
	onColumnShown: (shown: boolean) => void;
	focusPrompt: () => void;
}

/** Always leave this much of the sidebar visible next to the drawer. */
const DRAWER_EDGE_GAP = 40;

export interface SessionDrawerOpenOptions {
	/** Show and focus the search field (opened from the nav's search button). */
	search?: boolean;
}

type DrawerItem =
	| { kind: 'new'; el: HTMLElement }
	| { kind: 'session'; el: HTMLElement; session: AcpSessionSummary }
	| { kind: 'folder'; el: HTMLElement; key: string }
	| { kind: 'side'; el: HTMLElement; session: AcpSessionSummary; threadId: string };

/** The two folders a conversation can have under it. */
type SubFolder = 'forks' | 'sides';

const SUB_FOLDERS: Record<SubFolder, { label: string; icon: string; openByDefault: boolean }> = {
	// Forks are conversations of their own, shown as before; side threads are
	// asides (up to 20 a conversation), so they wait for a click.
	forks: { label: 'Forks', icon: 'git-fork', openByDefault: true },
	sides: { label: 'Side threads', icon: 'message-circle-question', openByDefault: false },
};

/** Sessions shown under the vault folder before "See all": in the drawer, and in the taller column. */
const COLLAPSED_SESSION_COUNT = 6;
const COLUMN_SESSION_COUNT = 20;

/** How long the column waits after a change before asking for the sessions again. */
const RELOAD_DELAY_MS = 800;
/** How often the column updates its relative times. */
const CLOCK_MS = 60_000;

/** Which row an item is, across renders. */
function itemKey(item: DrawerItem | undefined): string | null {
	if (!item) return null;
	if (item.kind === 'new') return 'new';
	if (item.kind === 'folder') return `folder:${item.key}`;
	return item.kind === 'side' ? `side:${item.threadId}` : `session:${item.session.sessionId}`;
}

/**
 * The conversation list: "New Conversation", a search field, and this vault's
 * stored sessions (newest first). It slides in over a narrow view as a drawer,
 * which closes on a choice. A view with room for it shows it as a column beside
 * the chat, which stays and follows changes until it is turned off.
 */
export class SessionMenuController {
	private rootEl: HTMLElement | null = null;
	private listEl: HTMLElement | null = null;
	private glider: MenuGlider | null = null;
	private searchWrapEl: HTMLElement | null = null;
	private searchEl: HTMLInputElement | null = null;
	private items: DrawerItem[] = [];
	private activeIndex = -1;
	private sessions: AcpSessionSummary[] | null = null;
	private loading = false;
	private error: string | null = null;
	private loadToken = 0;
	private showAll = false;
	private collapsedParents = new Set<string>();
	/** Sub-folders toggled away from their default, as `${sessionId}:${folder}`. */
	private toggledFolders = new Set<string>();
	private editingSessionId: string | null = null;
	private confirmDeleteSessionId: string | null = null;
	private triggerEl: HTMLElement | null = null;
	/** Shown as a column. */
	private docked = false;
	/** What the column last showed, to tell when to draw it again. */
	private shownKey = '';
	/** The column missed changes while its view was out of sight. */
	private stale = false;
	private reloadTimer: number | null = null;
	private clockTimer: number | null = null;

	constructor(
		private hostEl: HTMLElement,
		private options: SessionMenuOptions,
	) {}

	isOpen(): boolean {
		return this.rootEl !== null;
	}

	toggle(triggerEl: HTMLElement, opts: SessionDrawerOpenOptions = {}): void {
		if (this.docked && opts.search) this.focusSearch();
		else if (this.docked) this.options.setColumnOn(false);
		else if (this.isOpen()) this.close();
		else this.open(triggerEl, opts);
	}

	/** Opens the drawer with search focused, or focuses search if already open. */
	openSearch(triggerEl: HTMLElement): void {
		if (this.isOpen()) {
			this.focusSearch();
			return;
		}
		this.open(triggerEl, { search: true });
	}

	private focusSearch(): void {
		if (!this.searchWrapEl || !this.searchEl) return;
		this.searchWrapEl.removeClass('antidian-hidden');
		this.searchEl.focus();
		this.searchEl.select();
	}

	open(triggerEl: HTMLElement, opts: SessionDrawerOpenOptions = {}): void {
		if (this.fittingWidth() !== null) {
			this.options.setColumnOn(true);
			// Until the backend is ready there is only the drawer, to say why.
			if (this.docked) {
				if (opts.search) this.focusSearch();
				else this.rootEl?.querySelector<HTMLElement>('.antidian-session-drawer-panel')?.focus();
				return;
			}
		}
		this.close();
		this.triggerEl = triggerEl;
		triggerEl.setAttribute('aria-expanded', 'true');
		triggerEl.addClass('is-active');
		this.showAll = false;

		const root = this.hostEl.createDiv({ cls: 'antidian-session-drawer' });
		this.rootEl = root;
		const backdrop = root.createDiv({ cls: 'antidian-session-drawer-backdrop' });
		backdrop.addEventListener('click', () => this.close());

		const panel = this.renderPanel(root, 'dialog');
		this.searchWrapEl?.toggleClass('antidian-hidden', !opts.search);
		this.renderList();
		window.setTimeout(() => {
			if (opts.search) this.searchEl?.focus();
			else panel.focus();
		}, 0);
		void this.refresh();
	}

	/** The width the column would have in this view now; null when there is no room for one. */
	private fittingWidth(): number | null {
		return columnWidth(this.hostEl.clientWidth, this.options.loadDrawerWidth?.() ?? null);
	}

	/**
	 * Shows, hides, or fits the column: when the view is resized or comes into
	 * sight, and when the user turns the column on or off.
	 */
	updateColumn(): void {
		// Out of sight, a view has no width to go by.
		if (this.hostEl.clientWidth === 0) return;
		const width = this.options.isColumnOn() ? this.fittingWidth() : null;
		if (width === null) {
			this.removeColumn();
			return;
		}
		if (!this.docked) {
			this.close();
			this.docked = true;
			this.rootEl = this.hostEl.createDiv({ cls: 'antidian-session-drawer is-column' });
			this.renderPanel(this.rootEl, 'navigation');
			this.hostEl.addClass('has-session-column');
			this.options.onColumnShown(true);
			this.clockTimer = window.setInterval(() => this.renderInPlace(), CLOCK_MS);
			this.shownKey = this.contentKey();
			this.stale = false;
			void this.refresh();
		}
		this.hostEl.setCssProps({ '--antidian-session-column': `${width}px` });
		if (this.stale) this.conversationsChanged();
	}

	/** Takes the column away without changing the user's choice, also as the view closes. */
	removeColumn(): void {
		if (!this.docked) return;
		this.docked = false;
		if (this.reloadTimer !== null) window.clearTimeout(this.reloadTimer);
		if (this.clockTimer !== null) window.clearInterval(this.clockTimer);
		this.reloadTimer = null;
		this.clockTimer = null;
		this.hostEl.removeClass('has-session-column');
		this.options.onColumnShown(false);
		this.rootEl?.remove();
		this.reset();
	}

	/** Brings the column up to date with the open tabs and the conversation index. */
	conversationsChanged(): void {
		if (!this.docked) return;
		if (this.hostEl.clientWidth === 0) {
			this.stale = true;
			return;
		}
		const key = this.contentKey();
		if (key === this.shownKey && !this.stale) return;
		this.shownKey = key;
		this.stale = false;
		this.renderInPlace();
		// A turn may have made a session or moved one to the top, and the CLI names it later.
		if (this.reloadTimer !== null) window.clearTimeout(this.reloadTimer);
		this.reloadTimer = window.setTimeout(() => {
			this.reloadTimer = null;
			void this.refresh();
		}, RELOAD_DELAY_MS);
	}

	private contentKey(): string {
		const { options } = this;
		return JSON.stringify([
			options.getCurrentSessionId(),
			[...options.getOpenTabs()],
			options.getSessionTitles?.(),
			options.getSessionForks?.(),
			options.getSideThreads?.(),
			options.getPinnedSessions?.(),
			options.getDeletedSessions(),
		]);
	}

	/** Draws the list again unless that would take a title being typed away. */
	private renderInPlace(): void {
		if (!this.editingSessionId) this.renderList();
	}

	private renderPanel(root: HTMLElement, role: 'dialog' | 'navigation'): HTMLElement {
		const panel = root.createDiv({
			cls: 'antidian-session-drawer-panel',
			attr: { role, 'aria-label': 'Conversations', tabindex: '-1' },
		});
		panel.addEventListener('keydown', (e) => this.onKeyDown(e));
		this.setupResize(panel);

		const closeBtn = panel.createEl('button', {
			cls: 'antidian-session-drawer-close',
			attr: { 'aria-label': 'Close' },
		});
		setIcon(closeBtn, 'x');
		closeBtn.addEventListener('click', () => this.close());

		const newBtn = panel.createDiv({
			cls: 'antidian-session-new',
			attr: { role: 'button', tabindex: '-1' },
		});
		const newIcon = newBtn.createSpan({ cls: 'antidian-session-new-icon' });
		setIcon(newIcon, 'plus');
		newBtn.createSpan({ text: 'New Conversation' });
		this.items = [];
		this.bindItem({ kind: 'new', el: newBtn });

		this.searchWrapEl = panel.createDiv({ cls: 'antidian-session-search' });
		const searchIcon = this.searchWrapEl.createSpan({
			cls: 'antidian-session-search-icon',
		});
		setIcon(searchIcon, 'search');
		this.searchEl = this.searchWrapEl.createEl('input', {
			type: 'text',
			cls: 'antidian-session-search-input',
			attr: { placeholder: 'Search conversations', spellcheck: 'false' },
		});
		this.searchEl.addEventListener('input', () => {
			this.activeIndex = -1;
			this.renderList();
		});

		panel.createDiv({ cls: 'antidian-session-section-label', text: 'Conversations' });

		this.listEl = panel.createDiv({
			cls: 'antidian-session-list',
			attr: { role: 'listbox' },
		});
		// Hide the highlight only when leaving the list, so it slides between rows
		// instead of vanishing in the gap between them.
		this.listEl.addEventListener('mouseleave', () => {
			if (this.items[this.activeIndex]?.kind === 'session') {
				this.activeIndex = -1;
				this.highlight();
			}
		});
		newBtn.addEventListener('mouseleave', () => {
			if (this.items[this.activeIndex]?.kind === 'new') {
				this.activeIndex = -1;
				this.highlight();
			}
		});
		return panel;
	}

	/** Closes the drawer. The column stays: only the user's choice or a lack of room takes it away. */
	close(): void {
		if (this.docked) return;
		if (this.rootEl) this.animateOut(this.rootEl);
		this.reset();
	}

	private reset(): void {
		this.loadToken++;
		this.loading = false;
		this.rootEl = null;
		this.listEl = null;
		this.glider = null;
		this.searchWrapEl = null;
		this.searchEl = null;
		this.items = [];
		this.activeIndex = -1;
		this.editingSessionId = null;
		this.confirmDeleteSessionId = null;
		if (this.triggerEl) {
			this.triggerEl.setAttribute('aria-expanded', 'false');
			this.triggerEl.removeClass('is-active');
			this.triggerEl = null;
		}
	}

	/** Drag handle on the panel's right edge; double-click resets the width. */
	private setupResize(panel: HTMLElement): void {
		const clamp = (width: number) => {
			if (this.docked) return columnWidth(this.hostEl.clientWidth, width) ?? MIN_LIST_WIDTH;
			const max = Math.max(MIN_LIST_WIDTH, this.hostEl.clientWidth - DRAWER_EDGE_GAP);
			return Math.round(Math.min(Math.max(width, MIN_LIST_WIDTH), max));
		};
		const apply = (width: number | null) => {
			if (this.docked) {
				this.hostEl.setCssProps({ '--antidian-session-column': `${columnWidth(this.hostEl.clientWidth, width)}px` });
			} else {
				panel.setCssProps({ width: width === null ? '' : `${clamp(width)}px` });
			}
		};
		apply(this.options.loadDrawerWidth?.() ?? null);

		const handle = panel.createDiv({
			cls: 'antidian-session-drawer-resize',
			attr: { role: 'separator', 'aria-orientation': 'vertical', 'aria-label': 'Resize' },
		});
		handle.addEventListener('pointerdown', (e) => {
			if (e.button !== 0) return;
			e.preventDefault();
			handle.setPointerCapture(e.pointerId);
			const left = panel.getBoundingClientRect().left;
			const root = panel.closest('.antidian-session-drawer');
			root?.addClass('is-resizing');
			const onMove = (ev: PointerEvent) => apply(ev.clientX - left);
			const onUp = () => {
				handle.removeEventListener('pointermove', onMove);
				handle.removeEventListener('pointerup', onUp);
				handle.removeEventListener('pointercancel', onUp);
				root?.removeClass('is-resizing');
				this.options.saveDrawerWidth?.(clamp(panel.getBoundingClientRect().width));
			};
			handle.addEventListener('pointermove', onMove);
			handle.addEventListener('pointerup', onUp);
			handle.addEventListener('pointercancel', onUp);
		});
		handle.addEventListener('dblclick', () => {
			apply(null);
			this.options.saveDrawerWidth?.(null);
		});
	}

	/** Slide the panel back out and fade the backdrop, then remove the drawer. */
	private animateOut(root: HTMLElement): void {
		root.addClass('is-closing');
		const panel = root.querySelector('.antidian-session-drawer-panel');
		let removed = false;
		const remove = () => {
			if (removed) return;
			removed = true;
			root.remove();
		};
		panel?.addEventListener('animationend', remove, { once: true });
		// Fallback when animations are disabled (reduced motion, hidden view).
		window.setTimeout(remove, 260);
	}

	private async refresh(): Promise<void> {
		const token = ++this.loadToken;
		this.loading = true;
		this.error = null;
		this.renderInPlace();
		try {
			const sessions = await this.options.listSessions();
			if (token !== this.loadToken) return;
			this.sessions = sessions;
		} catch (err) {
			if (token !== this.loadToken) return;
			this.error = err instanceof Error ? err.message : String(err);
		} finally {
			if (token === this.loadToken) {
				this.loading = false;
				this.renderInPlace();
			}
		}
	}

	private renderList(): void {
		const list = this.listEl;
		if (!list) return;
		// The column is drawn again while in use: keep its place and the row under the cursor.
		const { scrollTop } = list;
		const activeKey = itemKey(this.items[this.activeIndex]);
		list.empty();
		this.glider = new MenuGlider(list);
		// Keep the "New Conversation" item; session rows are rebuilt.
		this.items = this.items.filter((item) => item.kind === 'new');

		const query = this.searchEl?.value.trim() ?? '';
		const all = this.sessions ?? [];
		const forks = this.options.getSessionForks?.() ?? {};
		const customTitles = this.options.getSessionTitles?.() ?? {};
		const currentId = this.options.getCurrentSessionId();
		const sideThreads = this.options.getSideThreads?.();
		const openTabs = this.options.getOpenTabs();

		const searchable = all.map((s) => ({
			...s,
			title: formatForkedTitle(s, forks[s.sessionId], customTitles[s.sessionId]),
		}));
		const hits = searchSessions(searchable, query);

		const roots = query ? [] : buildSessionTree(all, forks, customTitles);
		const nodesById = new Map<string, SessionTreeNode<AcpSessionSummary>>();
		const collect = (node: SessionTreeNode<AcpSessionSummary>): void => {
			nodesById.set(node.session.sessionId, node);
			node.children.forEach(collect);
		};
		roots.forEach(collect);
		const pinnedIds = this.getPinnedIds().filter((id) => nodesById.has(id));
		const pinnedSet = new Set(pinnedIds);
		const storedPins = new Set(this.getPinnedIds());

		// A pinned session's own forks stay under it; other pinned sessions are
		// listed once, in the pinned group, and skipped elsewhere.
		const renderNode = (
			node: SessionTreeNode<AcpSessionSummary>,
			depth: number,
		): void => {
			const children = node.children.filter((c) => !pinnedSet.has(c.session.sessionId));
			const sides = sideThreads?.[node.session.sessionId] ?? [];
			const hasChildren = children.length > 0 || sides.length > 0;
			const isExpanded =
				hasChildren && !this.collapsedParents.has(node.session.sessionId);
			this.renderSessionRow(list, {
				session: node.session,
				displayTitle: node.displayTitle,
				ranges: [],
				isCurrent: node.session.sessionId === currentId,
				depth,
				hasChildren,
				isExpanded,
				isPinned: depth === 0 && pinnedSet.has(node.session.sessionId),
				activity: openTabs.get(node.session.sessionId)?.activity,
			});
			if (!isExpanded) return;
			if (children.length > 0 && this.renderSubFolder(list, node.session, 'forks', children.length, depth + 1)) {
				for (const child of children) renderNode(child, depth + 2);
			}
			if (sides.length > 0 && this.renderSubFolder(list, node.session, 'sides', sides.length, depth + 1)) {
				for (const thread of sides) this.renderSideThreadRow(list, node.session, thread, depth + 2);
			}
		};

		if (!query && pinnedIds.length > 0) {
			list.createDiv({ cls: 'antidian-session-group-label', text: 'Pinned' });
			for (const id of pinnedIds) {
				const node = nodesById.get(id);
				if (node) renderNode(node, 0);
			}
		}

		const folder = list.createDiv({ cls: 'antidian-session-folder' });
		const folderIcon = folder.createSpan({ cls: 'antidian-session-folder-icon' });
		setIcon(folderIcon, 'folder-open');
		folder.createSpan({
			cls: 'antidian-session-folder-name',
			text: this.options.getVaultName(),
		});

		if (this.sessions === null && this.loading) {
			this.renderStatus(list, 'Loading…', true);
		} else if (this.error && all.length === 0) {
			this.renderStatus(list, `Couldn't load conversations: ${this.error}`);
		} else if (all.length === 0) {
			this.renderStatus(list, 'No conversations yet');
		} else if (hits.length === 0) {
			this.renderStatus(list, 'No matching conversations');
		}

		let collapsed = false;
		let totalCount = hits.length;

		if (query) {
			for (const { session, ranges } of hits) {
				this.renderSessionRow(list, {
					session,
					displayTitle: session.title ?? UNTITLED_SESSION,
					ranges,
					isCurrent: session.sessionId === currentId,
					depth: 0,
					hasChildren: false,
					isExpanded: false,
					isPinned: storedPins.has(session.sessionId),
					activity: openTabs.get(session.sessionId)?.activity,
				});
			}
		} else {
			const unpinned = roots.filter((r) => !pinnedSet.has(r.session.sessionId));
			totalCount = unpinned.length;
			const limit = this.docked ? COLUMN_SESSION_COUNT : COLLAPSED_SESSION_COUNT;
			collapsed = !this.showAll && unpinned.length > limit;
			const visibleRoots = collapsed ? unpinned.slice(0, limit) : unpinned;

			const groups = groupSessionTreeByRecency(visibleRoots);
			for (const group of groups) {
				list.createDiv({
					cls: 'antidian-session-group-label antidian-session-recency-label',
					text: group.label,
				});
				for (const root of group.nodes) {
					renderNode(root, 0);
				}
			}
		}

		if (collapsed) {
			const seeAll = list.createDiv({
				cls: 'antidian-session-see-all',
				text: `See all (${totalCount})`,
				attr: { role: 'button' },
			});
			seeAll.addEventListener('mouseenter', () => {
				// Slide straight from the hovered row instead of hiding first.
				this.activeIndex = -1;
				this.items.forEach((item) => item.el.removeClass('is-highlighted'));
				this.glider?.moveTo(seeAll);
			});
			seeAll.addEventListener('click', (e) => {
				e.stopPropagation();
				this.showAll = true;
				this.renderList();
			});
		}

		this.activeIndex = activeKey ? this.items.findIndex((item) => itemKey(item) === activeKey) : -1;
		// While searching, preselect the best match so Enter opens it.
		if (query && this.activeIndex === -1 && this.items.length > 1) this.activeIndex = 1;
		// The column reloads on its own, so it does not dim for it.
		list.toggleClass('is-refreshing', this.loading && this.sessions !== null && !this.docked);
		list.scrollTop = scrollTop;
		this.highlight();
	}

	private renderSessionRow(
		list: HTMLElement,
		opts: {
			session: AcpSessionSummary;
			displayTitle: string;
			ranges: MatchRange[];
			isCurrent: boolean;
			depth: number;
			hasChildren: boolean;
			isExpanded: boolean;
			isPinned: boolean;
			/** Set when the conversation is open in a tab. */
			activity?: TabActivity;
		},
	): void {
		const row = list.createDiv({
			cls: 'antidian-session-item',
			attr: { role: 'option', 'aria-selected': String(opts.isCurrent) },
		});
		if (opts.isCurrent) row.addClass('is-current');
		if (opts.isPinned) {
			row.addClass('is-pinned');
			const pinIcon = row.createSpan({ cls: 'antidian-session-pin-icon' });
			setIcon(pinIcon, 'pin');
		}
		if (opts.depth > 0) {
			row.addClass('is-child');
			row.setCssProps({
				'--antidian-session-depth': String(Math.min(opts.depth, 4)),
			});
		}

		const sessionId = opts.session.sessionId;
		const isEditing = this.editingSessionId === sessionId;
		const isConfirmingDelete = this.confirmDeleteSessionId === sessionId;
		if (isEditing) row.addClass('is-editing');
		if (isConfirmingDelete) row.addClass('is-confirming-delete');

		const titleWrap = row.createSpan({ cls: 'antidian-session-item-main' });
		if (isEditing) {
			const input = titleWrap.createEl('input', {
				type: 'text',
				cls: 'antidian-session-rename-input',
				value: opts.displayTitle,
				attr: { 'aria-label': 'Rename conversation', spellcheck: 'false' },
			});
			let settled = false;
			const commit = () => {
				if (settled) return;
				settled = true;
				const next = input.value.trim();
				this.editingSessionId = null;
				if (next && next !== opts.displayTitle) {
					void this.options.onRenameSession?.(sessionId, next);
				}
				this.renderList();
			};
			const cancel = () => {
				if (settled) return;
				settled = true;
				this.editingSessionId = null;
				this.renderList();
			};
			input.addEventListener('click', (e) => e.stopPropagation());
			input.addEventListener('keydown', (e) => {
				e.stopPropagation();
				if (e.key === 'Enter') {
					e.preventDefault();
					commit();
				} else if (e.key === 'Escape') {
					e.preventDefault();
					cancel();
				}
			});
			input.addEventListener('blur', () => commit());
			window.setTimeout(() => {
				input.focus();
				input.select();
			}, 0);
		} else {
			const titleEl = titleWrap.createSpan({
				cls: 'antidian-session-item-title',
				attr: { title: opts.displayTitle },
			});
			this.renderHighlighted(titleEl, opts.displayTitle, opts.ranges);

			if (opts.hasChildren) {
				const toggleBtn = titleWrap.createEl('button', {
					cls: 'antidian-session-chevron',
					attr: {
						type: 'button',
						'aria-label': opts.isExpanded ? 'Collapse' : 'Expand',
						'aria-expanded': String(opts.isExpanded),
					},
				});
				setIcon(toggleBtn, opts.isExpanded ? 'chevron-down' : 'chevron-right');
				toggleBtn.addEventListener('click', (e) => {
					e.stopPropagation();
					if (this.collapsedParents.has(sessionId)) {
						this.collapsedParents.delete(sessionId);
					} else {
						this.collapsedParents.add(sessionId);
					}
					this.renderList();
				});
			}
		}

		if (opts.activity) renderTabMark(row, opts.activity);

		const canRename = Boolean(this.options.onRenameSession);
		const canDelete = Boolean(this.options.onDeleteSession);
		// Forks are pinned via their own row only when they are top-level.
		const canPin = Boolean(this.options.setPinnedSessions) && opts.depth === 0;
		const togglePin = () => {
			const pinned = this.getPinnedIds();
			this.setPinnedIds(
				opts.isPinned
					? pinned.filter((id) => id !== sessionId)
					: [...pinned.filter((id) => id !== sessionId), sessionId],
			);
			this.renderList();
		};

		if (!isEditing) {
			if (isConfirmingDelete && canDelete) {
				const actions = row.createSpan({
					cls: 'antidian-session-actions is-visible',
				});
				const confirmBtn = actions.createEl('button', {
					cls: 'antidian-session-action-btn is-danger',
					attr: { type: 'button', 'aria-label': 'Confirm delete' },
				});
				setIcon(confirmBtn, 'check');
				setTooltip(confirmBtn, 'Confirm delete');
				confirmBtn.addEventListener('click', (e) => {
					e.stopPropagation();
					this.confirmDeleteSessionId = null;
					this.sessions = (this.sessions ?? []).filter(
						(s) => s.sessionId !== sessionId,
					);
					void this.options.onDeleteSession?.(sessionId);
					this.renderList();
				});

				const cancelBtn = actions.createEl('button', {
					cls: 'antidian-session-action-btn',
					attr: { type: 'button', 'aria-label': 'Cancel delete' },
				});
				setIcon(cancelBtn, 'x');
				setTooltip(cancelBtn, 'Cancel');
				cancelBtn.addEventListener('click', (e) => {
					e.stopPropagation();
					this.confirmDeleteSessionId = null;
					this.renderList();
				});
			} else {
				row.createSpan({
					cls: 'antidian-session-item-time',
					text: formatRelativeTime(opts.session.updatedAt),
				});

				if (canPin || canRename || canDelete) {
					const actions = row.createSpan({ cls: 'antidian-session-actions' });
					if (canPin) {
						const pinBtn = actions.createEl('button', {
							cls: 'antidian-session-action-btn',
							attr: {
								type: 'button',
								'aria-label': opts.isPinned ? 'Unpin conversation' : 'Pin conversation',
							},
						});
						setIcon(pinBtn, opts.isPinned ? 'pin-off' : 'pin');
						setTooltip(pinBtn, opts.isPinned ? 'Unpin' : 'Pin');
						pinBtn.addEventListener('click', (e) => {
							e.stopPropagation();
							togglePin();
						});
					}
					if (canRename) {
						const renameBtn = actions.createEl('button', {
							cls: 'antidian-session-action-btn',
							attr: { type: 'button', 'aria-label': 'Rename conversation' },
						});
						setIcon(renameBtn, 'pencil');
						setTooltip(renameBtn, 'Rename');
						renameBtn.addEventListener('click', (e) => {
							e.stopPropagation();
							this.confirmDeleteSessionId = null;
							this.editingSessionId = sessionId;
							this.renderList();
						});
					}
					if (canDelete) {
						const deleteBtn = actions.createEl('button', {
							cls: 'antidian-session-action-btn is-danger-hover',
							attr: { type: 'button', 'aria-label': 'Delete conversation' },
						});
						setIcon(deleteBtn, 'trash-2');
						setTooltip(deleteBtn, 'Delete');
						deleteBtn.addEventListener('click', (e) => {
							e.stopPropagation();
							this.editingSessionId = null;
							this.confirmDeleteSessionId = sessionId;
							this.renderList();
						});
					}
				}
			}

			if (canPin || canRename || canDelete) {
				row.addEventListener('contextmenu', (e) => {
					e.preventDefault();
					e.stopPropagation();
					const menu = new Menu();
					if (canPin) {
						menu.addItem((item) =>
							item
								.setTitle(opts.isPinned ? 'Unpin' : 'Pin')
								.setIcon(opts.isPinned ? 'pin-off' : 'pin')
								.onClick(togglePin),
						);
					}
					if (canRename) {
						menu.addItem((item) =>
							item
								.setTitle('Rename')
								.setIcon('pencil')
								.onClick(() => {
									this.confirmDeleteSessionId = null;
									this.editingSessionId = sessionId;
									this.renderList();
								}),
						);
					}
					if (canDelete) {
						menu.addItem((item) =>
							item
								.setTitle('Delete')
								.setIcon('trash-2')
								.onClick(() => {
									this.editingSessionId = null;
									this.confirmDeleteSessionId = sessionId;
									this.renderList();
								}),
						);
					}
					menu.showAtMouseEvent(e);
				});
			}
		}

		this.bindItem({ kind: 'session', el: row, session: opts.session });
	}

	private getPinnedIds(): string[] {
		return [...(this.options.getPinnedSessions?.() ?? [])];
	}

	private setPinnedIds(ids: string[]): void {
		this.options.setPinnedSessions?.(ids);
	}

	/**
	 * A conversation's Forks or Side threads folder: icon, name, count, and a
	 * chevron. Returns whether it is open.
	 */
	private renderSubFolder(
		list: HTMLElement,
		session: AcpSessionSummary,
		folder: SubFolder,
		count: number,
		depth: number,
	): boolean {
		const spec = SUB_FOLDERS[folder];
		const key = `${session.sessionId}:${folder}`;
		const open = spec.openByDefault !== this.toggledFolders.has(key);
		const row = list.createDiv({
			cls: `antidian-session-subfolder is-${folder}`,
			attr: { role: 'treeitem', 'aria-expanded': String(open) },
		});
		row.setCssProps({ '--antidian-session-depth': String(Math.min(depth, 4)) });
		setIcon(row.createSpan({ cls: 'antidian-session-subfolder-icon' }), spec.icon);
		row.createSpan({ cls: 'antidian-session-subfolder-name', text: spec.label });
		row.createSpan({ cls: 'antidian-session-subfolder-count', text: String(count) });
		setIcon(row.createSpan({ cls: 'antidian-session-subfolder-chevron' }), open ? 'chevron-down' : 'chevron-right');
		this.bindItem({ kind: 'folder', el: row, key });
		return open;
	}

	/** A side thread under its conversation: opens the conversation, then the thread. */
	private renderSideThreadRow(
		list: HTMLElement,
		session: AcpSessionSummary,
		thread: SideThreadRecord,
		depth: number,
	): void {
		const row = list.createDiv({
			cls: 'antidian-session-item is-child is-side-thread',
			attr: { role: 'option', 'aria-selected': 'false' },
		});
		row.setCssProps({ '--antidian-session-depth': String(Math.min(depth, 4)) });
		const main = row.createSpan({ cls: 'antidian-session-item-main' });
		main.createSpan({
			cls: 'antidian-session-item-title',
			text: thread.title,
			attr: { title: thread.title },
		});
		const confirming = this.confirmDeleteSessionId === thread.id;
		const canDelete = Boolean(this.options.onDeleteSideThread);
		const askDelete = () => {
			this.editingSessionId = null;
			this.confirmDeleteSessionId = thread.id;
			this.renderList();
		};
		if (confirming && canDelete) {
			row.addClass('is-confirming-delete');
			const actions = row.createSpan({ cls: 'antidian-session-actions is-visible' });
			const confirmBtn = actions.createEl('button', {
				cls: 'antidian-session-action-btn is-danger',
				attr: { type: 'button', 'aria-label': 'Confirm delete' },
			});
			setIcon(confirmBtn, 'check');
			setTooltip(confirmBtn, 'Confirm delete');
			confirmBtn.addEventListener('click', (e) => {
				e.stopPropagation();
				this.confirmDeleteSessionId = null;
				void Promise.resolve(this.options.onDeleteSideThread?.(session.sessionId, thread.id))
					.then(() => this.renderList());
			});
			const cancelBtn = actions.createEl('button', {
				cls: 'antidian-session-action-btn',
				attr: { type: 'button', 'aria-label': 'Cancel delete' },
			});
			setIcon(cancelBtn, 'x');
			setTooltip(cancelBtn, 'Cancel');
			cancelBtn.addEventListener('click', (e) => {
				e.stopPropagation();
				this.confirmDeleteSessionId = null;
				this.renderList();
			});
		} else {
			row.createSpan({ cls: 'antidian-session-item-time', text: formatRelativeTime(thread.updatedAt) });
			if (canDelete) {
				const actions = row.createSpan({ cls: 'antidian-session-actions' });
				const deleteBtn = actions.createEl('button', {
					cls: 'antidian-session-action-btn is-danger-hover',
					attr: { type: 'button', 'aria-label': 'Delete side thread' },
				});
				setIcon(deleteBtn, 'trash-2');
				setTooltip(deleteBtn, 'Delete');
				deleteBtn.addEventListener('click', (e) => {
					e.stopPropagation();
					askDelete();
				});
				row.addEventListener('contextmenu', (e) => {
					e.preventDefault();
					e.stopPropagation();
					const menu = new Menu();
					menu.addItem((item) => item.setTitle('Delete').setIcon('trash-2').onClick(askDelete));
					menu.showAtMouseEvent(e);
				});
			}
		}
		this.bindItem({ kind: 'side', el: row, session, threadId: thread.id });
	}

	private renderHighlighted(el: HTMLElement, text: string, ranges: MatchRange[]): void {
		let pos = 0;
		for (const [start, end] of ranges) {
			if (start > pos) el.appendText(text.slice(pos, start));
			el.createSpan({ cls: 'antidian-session-match', text: text.slice(start, end) });
			pos = end;
		}
		if (pos < text.length) el.appendText(text.slice(pos));
	}

	private renderStatus(list: HTMLElement, text: string, spinner = false): void {
		const el = list.createDiv({ cls: 'antidian-session-status', text });
		if (spinner) el.addClass('is-loading');
	}

	private bindItem(item: DrawerItem): void {
		this.items.push(item);
		item.el.addEventListener('mousemove', () => {
			const index = this.items.indexOf(item);
			if (index !== -1 && this.activeIndex !== index) {
				this.activeIndex = index;
				this.highlight();
			}
		});
		item.el.addEventListener('click', (e) => {
			e.stopPropagation();
			this.choose(item);
		});
	}

	private highlight(): void {
		this.items.forEach((item, i) => {
			item.el.toggleClass('is-highlighted', i === this.activeIndex);
		});
		// List rows get the sliding highlight; "New Conversation" keeps its own style.
		const active = this.items[this.activeIndex];
		this.glider?.moveTo(active && active.kind !== 'new' ? active.el : null);
	}

	private choose(item: DrawerItem): void {
		if (
			item.kind === 'session' &&
			(this.editingSessionId === item.session.sessionId ||
				this.confirmDeleteSessionId === item.session.sessionId)
		) {
			return;
		}
		if (item.kind === 'side' && this.confirmDeleteSessionId === item.threadId) return;
		if (item.kind === 'folder') {
			// Toggling keeps the drawer open and the folder under the cursor.
			if (this.toggledFolders.has(item.key)) this.toggledFolders.delete(item.key);
			else this.toggledFolders.add(item.key);
			this.renderList();
			return;
		}
		this.close();
		if (item.kind === 'new') this.options.onNewSession();
		else if (item.kind === 'side') this.options.onSelectSideThread?.(item.session, item.threadId);
		else this.options.onSelectSession(item.session);
	}

	private onKeyDown(e: KeyboardEvent): void {
		if (this.editingSessionId) return;
		if (
			e.key === '/' &&
			!e.ctrlKey &&
			!e.metaKey &&
			!e.altKey &&
			!e.isComposing
		) {
			const target = e.target as HTMLElement | null;
			const tag = target?.tagName;
			const isTypingTarget =
				tag === 'INPUT' ||
				tag === 'TEXTAREA' ||
				Boolean(target?.isContentEditable);
			if (!isTypingTarget) {
				e.preventDefault();
				e.stopPropagation();
				this.focusSearch();
				return;
			}
		}
		if (e.key === 'Escape' && this.confirmDeleteSessionId) {
			e.preventDefault();
			e.stopPropagation();
			this.confirmDeleteSessionId = null;
			this.renderList();
			return;
		}
		if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
			e.preventDefault();
			if (this.items.length === 0) return;
			const delta = e.key === 'ArrowDown' ? 1 : -1;
			const start = this.activeIndex === -1 && delta < 0 ? 0 : this.activeIndex;
			this.activeIndex = (start + delta + this.items.length) % this.items.length;
			this.highlight();
			this.items[this.activeIndex]?.el.scrollIntoView({ block: 'nearest' });
		} else if (e.key === 'Enter') {
			const item = this.items[this.activeIndex];
			if (item) {
				e.preventDefault();
				this.choose(item);
			}
		} else if (e.key === 'Escape') {
			e.preventDefault();
			// Out of the list only: the view stops the answer on Escape.
			e.stopPropagation();
			if (this.docked) {
				if (this.searchEl?.value) {
					this.searchEl.value = '';
					this.renderList();
				} else {
					this.options.focusPrompt();
				}
				return;
			}
			const trigger = this.triggerEl;
			this.close();
			trigger?.focus();
		}
	}
}
