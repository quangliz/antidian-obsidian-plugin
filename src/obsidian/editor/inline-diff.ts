import {
	Prec,
	RangeSetBuilder,
	StateEffect,
	StateField,
	type Extension,
} from '@codemirror/state';
import {
	Decoration,
	type DecorationSet,
	EditorView,
	WidgetType,
} from '@codemirror/view';
import { App, Component, MarkdownView, TFile, editorInfoField } from 'obsidian';
import type { ApprovalDecision, ApprovalRequest } from '../../core/transactions';
import type { FileDiff } from '../../core/types/changes';
import { computeInlineDiffBlocks } from '../../core/transactions/inline-blocks';
import { type BlockChangeGroup, groupBlockChanges } from '../../core/transactions/markdown-blocks';
import {
	createViewToggle,
	lineDiff,
	renderBlockEntries,
	switchablePanes,
} from '../views/rendered-diff';
import { createButton } from '../views/ui';
import {
	canRevealInlineInEditor,
	getFirstPendingDiffLine,
} from '../../core/transactions/pending-review';


const refreshInlineDiffEffect = StateEffect.define<null>();

export type RevealPendingReviewResult =
	| { status: 'revealed'; line: number }
	| { status: 'not-found' }
	| { status: 'file-missing' }
	| { status: 'no-inline-diff' }
	| { status: 'reading-view' };

export interface PendingInlineReview {
	callId: string;
	diff: FileDiff;
	onDecision: (decision: ApprovalDecision) => void;
}

class InlineDiffAddedWidget extends WidgetType {
	constructor(
		private readonly addedLines: string[],
		private readonly additions: number,
		private readonly deletions: number,
		private readonly showActions: boolean,
		private readonly onDecision: (decision: ApprovalDecision) => void,
	) {
		super();
	}

	override eq(other: InlineDiffAddedWidget): boolean {
		return (
			this.showActions === other.showActions &&
			this.additions === other.additions &&
			this.deletions === other.deletions &&
			this.addedLines.length === other.addedLines.length &&
			this.addedLines.every((l, i) => l === other.addedLines[i])
		);
	}

	override toDOM(): HTMLElement {
		const container = createDiv({ cls: 'antidian-cm-diff-widget' });

		if (this.showActions) {
			const bar = container.createDiv({ cls: 'antidian-cm-diff-bar' });
			bar.createSpan({
				cls: 'antidian-cm-diff-badge',
				text: `Antidian proposed edit (+${this.additions} / -${this.deletions})`,
			});
			decisionButtons(bar, this.onDecision);
		}

		if (this.addedLines.length > 0) {
			const linesEl = container.createDiv({ cls: 'antidian-cm-diff-added' });
			for (const line of this.addedLines) {
				const row = linesEl.createDiv({ cls: 'antidian-cm-diff-added-line' });
				row.createSpan({ cls: 'antidian-cm-diff-gutter', text: '+' });
				row.createSpan({
					cls: 'antidian-cm-diff-text',
					text: line.length > 0 ? line : ' ',
				});
			}
		}

		return container;
	}

	override ignoreEvent(): boolean {
		return true;
	}
}

/**
 * Reject / Accept, as the sidebar draws its approval buttons, without moving
 * the editor's cursor when pressed.
 */
function decisionButtons(parent: HTMLElement, onDecision: (decision: ApprovalDecision) => void): void {
	const actions = parent.createDiv({ cls: 'antidian-cm-diff-actions' });
	const buttons = [
		createButton(actions, { text: 'Reject', onClick: () => onDecision('reject') }),
		createButton(actions, { text: 'Accept', icon: 'check', variant: 'primary', onClick: () => onDecision('approve') }),
	];
	for (const btn of buttons) {
		btn.addEventListener('mousedown', (e) => {
			e.preventDefault();
			e.stopPropagation();
		});
		btn.addEventListener('click', (e) => e.stopPropagation());
	}
}

/**
 * One run of changed blocks drawn in place of the lines it replaces, rendered
 * as in the sidebar (with a Raw switch), so tables, callouts, and diagrams
 * show what changes rather than their old rendering.
 */
class InlineBlockDiffWidget extends WidgetType {
	private components = new WeakMap<HTMLElement, Component>();

	constructor(
		private readonly app: App,
		private readonly group: BlockChangeGroup,
		private readonly sourcePath: string,
		private readonly stats: { additions: number; deletions: number } | null,
		private readonly onDecision: (decision: ApprovalDecision) => void,
	) {
		super();
	}

	override eq(other: InlineBlockDiffWidget): boolean {
		return (
			this.sourcePath === other.sourcePath &&
			this.group.beforeText === other.group.beforeText &&
			this.group.afterText === other.group.afterText &&
			this.stats?.additions === other.stats?.additions &&
			this.stats?.deletions === other.stats?.deletions
		);
	}

	override toDOM(): HTMLElement {
		const container = createDiv({ cls: 'antidian-cm-diff-widget is-rendered' });
		const component = new Component();
		component.load();
		this.components.set(container, component);

		const bar = container.createDiv({ cls: 'antidian-cm-diff-bar' });
		bar.createSpan({
			cls: 'antidian-cm-diff-badge',
			text: this.stats
				? `Antidian proposed edit (+${this.stats.additions} / -${this.stats.deletions})`
				: 'Antidian proposed edit',
		});
		const body = container.createDiv({ cls: 'antidian-cm-diff-body' });
		const panes = switchablePanes(
			body,
			(el) => renderBlockEntries(el, this.group.entries, this.sourcePath, { app: this.app, component }),
			(el) => lineDiff(el, this.group.beforeText, this.group.afterText),
		);
		createViewToggle(bar, panes);
		if (this.stats) decisionButtons(bar, this.onDecision);
		return container;
	}

	override destroy(dom: HTMLElement): void {
		this.components.get(dom)?.unload();
	}

	override ignoreEvent(): boolean {
		return true;
	}
}

/**
 * Manages live inline diff decorations in open Obsidian Markdown editors for
 * pending `ask`-mode write approvals.
 */
export class InlineDiffController {
	private app: App;
	private pendingByPath = new Map<string, PendingInlineReview>();
	private pathByCallId = new Map<string, string>();
	private extension: Extension;

	constructor(app: App) {
		this.app = app;

		const field = StateField.define<DecorationSet>({
			create: (state) => this.buildDecorations(state),
			update: (decorations, tr) => {
				const refreshed = tr.effects.some((e) =>
					e.is(refreshInlineDiffEffect),
				);
				if (refreshed || tr.docChanged) {
					return this.buildDecorations(tr.state);
				}
				return decorations;
			},
			provide: (f) => EditorView.decorations.from(f),
		});

		// Above live preview's own block widgets (callouts, tables, diagrams),
		// which would otherwise cover the rendered diff that replaces them.
		this.extension = Prec.highest(field);
	}

	getEditorExtension(): Extension {
		return this.extension;
	}

	showPendingReview(
		request: ApprovalRequest,
		onDecision: (decision: ApprovalDecision) => void,
	): void {
		const notePath = request.diff.path;
		this.pendingByPath.set(notePath, {
			callId: request.callId,
			diff: request.diff,
			onDecision,
		});
		this.pathByCallId.set(request.callId, notePath);
		this.refreshOpenEditors();
	}

	clearPendingReview(callId: string): void {
		const notePath = this.pathByCallId.get(callId);
		if (!notePath) return;
		this.pathByCallId.delete(callId);
		const current = this.pendingByPath.get(notePath);
		if (current?.callId === callId) {
			this.pendingByPath.delete(notePath);
		}
		this.refreshOpenEditors();
	}

	clearAll(): void {
		this.pendingByPath.clear();
		this.pathByCallId.clear();
		this.refreshOpenEditors();
	}

	hasPendingReviewForActiveFile(): boolean {
		return this.getActivePendingReview() !== null;
	}

	resolveActiveReview(decision: ApprovalDecision): boolean {
		const active = this.getActivePendingReview();
		if (!active) return false;
		active.onDecision(decision);
		return true;
	}

	/**
	 * Opens or focuses the note for a pending inline review and scrolls its
	 * CodeMirror 6 editor to the first inline diff hunk.
	 */
	async revealPendingReview(path: string): Promise<RevealPendingReviewResult> {
		const review =
			this.pendingByPath.get(path) ??
			Array.from(this.pendingByPath.values()).find(
				(item) => item.diff.path === path,
			);
		if (!review) {
			return { status: 'not-found' };
		}

		const targetPath = review.diff.path;
		const abstractFile = this.app.vault.getAbstractFileByPath(targetPath);
		if (!(abstractFile instanceof TFile)) {
			return { status: 'file-missing' };
		}

		if (
			!canRevealInlineInEditor({
				operationType: review.diff.operationType,
				diff: review.diff,
			})
		) {
			return { status: 'no-inline-diff' };
		}

		const existingLeaf = this.app.workspace
			.getLeavesOfType('markdown')
			.find(
				(leaf) =>
					leaf.view instanceof MarkdownView &&
					leaf.view.file?.path === abstractFile.path,
			);
		if (existingLeaf) {
			await this.app.workspace.revealLeaf(existingLeaf);
			this.app.workspace.setActiveLeaf(existingLeaf, { focus: true });
		} else {
			await this.app.workspace.openLinkText(abstractFile.path, '', false);
		}

		const activeView = this.app.workspace.getActiveViewOfType(MarkdownView);
		const mdView =
			activeView?.file?.path === abstractFile.path
				? activeView
				: this.app.workspace
						.getLeavesOfType('markdown')
						.map((leaf) => leaf.view)
						.find(
							(view): view is MarkdownView =>
								view instanceof MarkdownView &&
								view.file?.path === abstractFile.path,
						);
		if (!mdView) {
			return { status: 'no-inline-diff' };
		}

		if (mdView.getMode() === 'preview') {
			return { status: 'reading-view' };
		}

		const cm = (mdView.editor as unknown as { cm?: EditorView }).cm;
		if (!cm) {
			return { status: 'no-inline-diff' };
		}

		const lineNum = getFirstPendingDiffLine(review.diff, cm.state.doc.lines);
		const line = cm.state.doc.line(lineNum);
		cm.dispatch({
			effects: [
				refreshInlineDiffEffect.of(null),
				EditorView.scrollIntoView(line.from, { y: 'center' }),
			],
			selection: { anchor: line.from },
		});
		cm.focus();
		return { status: 'revealed', line: lineNum };
	}

	private getActivePendingReview(): PendingInlineReview | null {
		const activeFile = this.app.workspace.getActiveFile();
		if (activeFile) {
			const match = this.pendingByPath.get(activeFile.path);
			if (match) return match;
		}
		// Fallback: if only one review is pending anywhere, allow resolving it
		if (this.pendingByPath.size === 1) {
			return this.pendingByPath.values().next().value ?? null;
		}
		return null;
	}

	private buildDecorations(state: EditorView['state']): DecorationSet {
		let filePath: string | undefined;
		try {
			filePath = state.field(editorInfoField, false)?.file?.path;
		} catch {
			return Decoration.none;
		}
		if (!filePath) return Decoration.none;

		const review = this.pendingByPath.get(filePath);
		if (!review) return Decoration.none;

		const rendered = this.buildRenderedDecorations(state, filePath, review);
		if (rendered) return rendered;

		const blocks = computeInlineDiffBlocks(review.diff, state.doc.lines);
		if (blocks.length === 0) return Decoration.none;

		type DecoEntry = { from: number; deco: Decoration };
		const entries: DecoEntry[] = [];

		for (const block of blocks) {
			for (const lineNum of block.removedLines) {
				if (lineNum >= 1 && lineNum <= state.doc.lines) {
					const line = state.doc.line(lineNum);
					entries.push({
						from: line.from,
						deco: Decoration.line({ class: 'antidian-cm-diff-removed' }),
					});
				}
			}

			if (block.addedLines.length > 0 || block.showActions) {
				const pos =
					block.anchorLine >= 1 && block.anchorLine <= state.doc.lines
						? state.doc.line(block.anchorLine).to
						: 0;
				entries.push({
					from: pos,
					deco: Decoration.widget({
						widget: new InlineDiffAddedWidget(
							block.addedLines,
							review.diff.additions,
							review.diff.deletions,
							block.showActions,
							review.onDecision,
						),
						side: 1,
						block: true,
					}),
				});
			}
		}

		entries.sort((a, b) => a.from - b.from);
		const builder = new RangeSetBuilder<Decoration>();
		for (const entry of entries) {
			builder.add(entry.from, entry.from, entry.deco);
		}
		return builder.finish();
	}

	/**
	 * Each run of changed blocks replaces its lines with a rendered widget.
	 * Returns null (line decorations are used instead) when the note no longer
	 * matches the text the change was computed from.
	 */
	private buildRenderedDecorations(
		state: EditorView['state'],
		filePath: string,
		review: PendingInlineReview,
	): DecorationSet | null {
		const diff = review.diff;
		const before = diff.fullOldContent ?? diff.oldContent;
		const after = diff.fullNewContent ?? diff.newContent;
		if (!filePath.toLowerCase().endsWith('.md') || state.doc.toString() !== before) return null;
		const groups = groupBlockChanges(before, after);
		if (groups.length === 0) return null;

		const builder = new RangeSetBuilder<Decoration>();
		groups.forEach((group, idx) => {
			const widget = new InlineBlockDiffWidget(
				this.app,
				group,
				filePath,
				idx === 0 ? { additions: diff.additions, deletions: diff.deletions } : null,
				review.onDecision,
			);
			if (group.fromLine !== null && group.toLine !== null) {
				const from = state.doc.line(group.fromLine + 1).from;
				const to = state.doc.line(group.toLine + 1).to;
				builder.add(from, to, Decoration.replace({ widget, block: true }));
			} else if (group.afterLine < 0) {
				builder.add(0, 0, Decoration.widget({ widget, side: -1, block: true }));
			} else {
				const pos = state.doc.line(Math.min(group.afterLine + 1, state.doc.lines)).to;
				builder.add(pos, pos, Decoration.widget({ widget, side: 1, block: true }));
			}
		});
		return builder.finish();
	}

	private refreshOpenEditors(): void {
		const leaves = this.app.workspace.getLeavesOfType('markdown');
		for (const leaf of leaves) {
			const view = leaf.view;
			if (!(view instanceof MarkdownView)) continue;
			const cm = (view.editor as unknown as { cm?: EditorView }).cm;
			if (cm) {
				cm.dispatch({ effects: refreshInlineDiffEffect.of(null) });
			}
		}
	}
}
