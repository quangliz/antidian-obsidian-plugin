import { setIcon, setTooltip } from 'obsidian';
import {
	formatPendingOperationTag,
	pendingNoteName,
	summarizePendingReviews,
	type PendingReviewItem,
} from '../../core/transactions/pending-review';

export interface PendingChangesBarCallbacks {
	onRevealItem: (item: PendingReviewItem) => void;
	onReviewNext: () => void;
	onApproveAll: () => void;
	onRejectAll: () => void;
}

/**
 * Compact bar docked above the prompt bar whenever Ask-mode writes are waiting
 * for approval (including edits left open across turns). Hides cleanly when
 * zero changes are pending.
 */
export class PendingChangesBarView {
	private slotEl: HTMLElement;
	private callbacks: PendingChangesBarCallbacks;

	constructor(slotEl: HTMLElement, callbacks: PendingChangesBarCallbacks) {
		this.slotEl = slotEl;
		this.callbacks = callbacks;
	}

	public update(
		items: readonly PendingReviewItem[],
		activeCallId?: string | null,
	): void {
		this.slotEl.empty();
		if (items.length === 0) return;

		const summary = summarizePendingReviews(items);

		const bar = this.slotEl.createDiv({
			cls: 'antidian-pending-bar',
			attr: {
				role: 'region',
				'aria-label': 'Pending changes',
			},
		});

		const header = bar.createDiv({ cls: 'antidian-pending-bar-header' });
		const titleGroup = header.createDiv({
			cls: 'antidian-pending-bar-title-group',
		});

		const iconEl = titleGroup.createSpan({
			cls: 'antidian-pending-bar-icon',
			attr: { 'aria-hidden': 'true' },
		});
		setIcon(iconEl, 'file-diff');

		titleGroup.createSpan({
			cls: 'antidian-pending-bar-title',
			text: summary.countLabel,
		});

		if (summary.totalAdditions > 0 || summary.totalDeletions > 0) {
			const statsEl = titleGroup.createSpan({
				cls: 'antidian-pending-bar-stats',
			});
			if (summary.totalAdditions > 0) {
				statsEl.createSpan({
					cls: 'diff-add',
					text: `+${summary.totalAdditions}`,
				});
			}
			if (summary.totalDeletions > 0) {
				statsEl.createSpan({
					cls: 'diff-del',
					text: `−${summary.totalDeletions}`,
				});
			}
		}

		const actions = header.createDiv({ cls: 'antidian-pending-bar-actions' });

		const reviewNextBtn = actions.createEl('button', {
			cls: 'antidian-pending-bar-btn is-review',
			attr: { type: 'button' },
		});
		const nextIcon = reviewNextBtn.createSpan({
			cls: 'antidian-pending-bar-btn-icon',
			attr: { 'aria-hidden': 'true' },
		});
		setIcon(nextIcon, 'arrow-right');
		reviewNextBtn.createSpan({ text: 'Review next' });
		setTooltip(reviewNextBtn, 'Jump to next pending change');
		reviewNextBtn.addEventListener('click', (e) => {
			e.stopPropagation();
			this.callbacks.onReviewNext();
		});

		const rejectAllBtn = actions.createEl('button', {
			cls: 'antidian-pending-bar-btn is-reject',
			text: 'Reject all',
			attr: { type: 'button' },
		});
		setTooltip(rejectAllBtn, 'Reject all pending changes');
		rejectAllBtn.addEventListener('click', (e) => {
			e.stopPropagation();
			this.callbacks.onRejectAll();
		});

		const approveAllBtn = actions.createEl('button', {
			cls: 'antidian-pending-bar-btn is-approve mod-cta',
			text: 'Approve all',
			attr: { type: 'button' },
		});
		setTooltip(approveAllBtn, 'Approve all pending changes');
		approveAllBtn.addEventListener('click', (e) => {
			e.stopPropagation();
			this.callbacks.onApproveAll();
		});

		const pills = bar.createDiv({
			cls: 'antidian-pending-bar-pills',
			attr: {
				role: 'list',
				'aria-label': 'Pending file changes',
			},
		});

		for (const item of items) {
			const pill = pills.createEl('button', {
				cls: 'antidian-pending-pill',
				attr: {
					type: 'button',
					role: 'listitem',
				},
			});
			pill.toggleClass('is-active', item.callId === activeCallId);

			const opTag = formatPendingOperationTag(item.operationType);
			if (opTag) {
				pill.createSpan({
					cls: `antidian-pending-pill-op is-${item.operationType}`,
					text: opTag,
				});
			}

			pill.createSpan({
				cls: 'antidian-pending-pill-name',
				text: pendingNoteName(item.path),
			});

			if (item.additions > 0 || item.deletions > 0) {
				const stats = pill.createSpan({
					cls: 'antidian-pending-pill-stats',
				});
				if (item.additions > 0) {
					stats.createSpan({ cls: 'diff-add', text: `+${item.additions}` });
				}
				if (item.deletions > 0) {
					stats.createSpan({ cls: 'diff-del', text: `−${item.deletions}` });
				}
			}

			setTooltip(pill, this.formatPillTooltip(item));
			pill.addEventListener('click', (e) => {
				e.stopPropagation();
				this.callbacks.onRevealItem(item);
			});
		}
	}

	public clear(): void {
		this.slotEl.empty();
	}

	private formatPillTooltip(item: PendingReviewItem): string {
		if (item.operationType === 'create') {
			return `Review new note: ${item.path}`;
		}
		if (item.operationType === 'move' && item.newPath) {
			return `Review move: ${item.path} → ${item.newPath}`;
		}
		if (item.operationType === 'delete') {
			return `Review deletion: ${item.path}`;
		}
		return `Review ${item.path}`;
	}
}
