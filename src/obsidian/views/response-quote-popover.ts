interface AnswerSelection {
	text: string;
	firstRect: DOMRect;
	lastRect: DOMRect;
}

const POPOVER_GAP_PX = 6;
const EDGE_PADDING_PX = 8;

function toElement(node: Node | null): Element | null {
	if (!node) return null;
	return node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
}

/**
 * Floating "Quote | Side question | Insert" popover shown when the user
 * selects text inside an Antidian response (`bodySelector`: a main answer's
 * `.antidian-answer-body`, or a side answer's body).
 */
export class ResponseQuotePopover {
	private rootEl: HTMLElement;
	private messagesEl: HTMLElement;
	private onQuote: (text: string) => void;
	private onInsert?: (text: string) => void;
	private onSideQuestion?: (text: string) => void;
	private bodySelector: string;
	private popoverEl: HTMLElement;
	private selectedText = '';
	private isVisible = false;
	private isSelecting = false;
	private refreshFrameId: number | null = null;

	private onMessagesMouseDown = (e: MouseEvent): void => {
		if (e.button !== 0) return;
		this.isSelecting = true;
		this.hide();
	};

	private onDocMouseUp = (): void => {
		if (!this.isSelecting) return;
		this.isSelecting = false;
		this.scheduleRefresh();
	};

	private onMessagesKeyUp = (): void => {
		this.scheduleRefresh();
	};

	private onSelectionChange = (): void => {
		if (this.isSelecting) return;
		this.scheduleRefresh();
	};

	private onMessagesScroll = (): void => {
		if (!this.isVisible) return;
		this.refresh();
	};

	private onDocPointerDown = (e: PointerEvent): void => {
		if (!this.isVisible) return;
		const target = e.target as HTMLElement | null;
		if (target && this.popoverEl.contains(target)) return;
		this.hide();
	};

	private onDocKeyDown = (e: KeyboardEvent): void => {
		if (e.key === 'Escape' && this.isVisible) {
			this.hide();
		}
	};

	constructor(
		rootEl: HTMLElement,
		messagesEl: HTMLElement,
		onQuote: (text: string) => void,
		onInsert?: (text: string) => void,
		onSideQuestion?: (text: string) => void,
		bodySelector = '.antidian-answer-body',
	) {
		this.bodySelector = bodySelector;
		this.rootEl = rootEl;
		this.messagesEl = messagesEl;
		this.onQuote = onQuote;
		this.onInsert = onInsert;
		this.onSideQuestion = onSideQuestion;

		this.popoverEl = this.rootEl.createDiv({
			cls: 'antidian-quote-popover antidian-hidden',
			attr: { role: 'toolbar', 'aria-label': 'Selection actions' },
		});

		const keepSelection = (e: Event) => {
			e.preventDefault();
			e.stopPropagation();
		};

		const addActionButton = (
			label: string,
			ariaLabel: string,
			action: (text: string) => void,
		) => {
			const btnEl = this.popoverEl.createEl('button', {
				cls: 'antidian-quote-popover-btn',
				text: label,
				attr: { type: 'button', 'aria-label': ariaLabel },
			});
			btnEl.addEventListener('pointerdown', keepSelection);
			btnEl.addEventListener('mousedown', keepSelection);
			btnEl.addEventListener('click', (e) => {
				e.preventDefault();
				e.stopPropagation();
				const text = this.getAnswerSelection()?.text || this.selectedText;
				if (text) {
					this.applyAction(text, action);
				} else {
					this.hide();
				}
			});
		};

		const addSeparator = () => {
			this.popoverEl.createSpan({
				cls: 'antidian-quote-popover-sep',
				attr: { 'aria-hidden': 'true' },
			});
		};

		addActionButton('Quote', 'Quote selection in chat', this.onQuote);
		if (this.onSideQuestion) {
			addSeparator();
			addActionButton('Side question', 'Ask a side question about the selection', this.onSideQuestion);
		}
		if (this.onInsert) {
			addSeparator();
			addActionButton('Insert', 'Insert selection into active note', this.onInsert);
		}

		const doc = this.rootEl.doc;
		this.messagesEl.addEventListener('mousedown', this.onMessagesMouseDown);
		this.messagesEl.addEventListener('keyup', this.onMessagesKeyUp);
		this.messagesEl.addEventListener('scroll', this.onMessagesScroll, { passive: true });
		doc.addEventListener('mouseup', this.onDocMouseUp);
		doc.addEventListener('selectionchange', this.onSelectionChange);
		doc.addEventListener('pointerdown', this.onDocPointerDown);
		doc.addEventListener('keydown', this.onDocKeyDown);
	}

	public hide(): void {
		this.selectedText = '';
		this.isVisible = false;
		this.popoverEl.addClass('antidian-hidden');
	}

	public destroy(): void {
		if (this.refreshFrameId !== null) {
			this.rootEl.win.cancelAnimationFrame(this.refreshFrameId);
			this.refreshFrameId = null;
		}
		const doc = this.rootEl.doc;
		this.messagesEl.removeEventListener('mousedown', this.onMessagesMouseDown);
		this.messagesEl.removeEventListener('keyup', this.onMessagesKeyUp);
		this.messagesEl.removeEventListener('scroll', this.onMessagesScroll);
		doc.removeEventListener('mouseup', this.onDocMouseUp);
		doc.removeEventListener('selectionchange', this.onSelectionChange);
		doc.removeEventListener('pointerdown', this.onDocPointerDown);
		doc.removeEventListener('keydown', this.onDocKeyDown);
		this.popoverEl.remove();
	}

	private scheduleRefresh(): void {
		if (this.refreshFrameId !== null) {
			this.rootEl.win.cancelAnimationFrame(this.refreshFrameId);
		}
		this.refreshFrameId = this.rootEl.win.requestAnimationFrame(() => {
			this.refreshFrameId = null;
			this.refresh();
		});
	}

	private refresh(): void {
		const sel = this.getAnswerSelection();
		if (!sel) {
			this.hide();
			return;
		}
		this.selectedText = sel.text;
		this.position(sel.firstRect, sel.lastRect);
	}

	private getAnswerSelection(): AnswerSelection | null {
		const sel = this.messagesEl.win.getSelection();
		if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;

		const text = sel.toString().trim();
		if (!text) return null;

		const range = sel.getRangeAt(0);
		const startBody = toElement(range.startContainer)?.closest(this.bodySelector);
		const endBody = toElement(range.endContainer)?.closest(this.bodySelector);
		if (
			!startBody ||
			!endBody ||
			!this.messagesEl.contains(startBody) ||
			!this.messagesEl.contains(endBody)
		) {
			return null;
		}

		const rects = Array.from(range.getClientRects()).filter(
			(r) => r.width > 0 || r.height > 0,
		);
		const firstRect = rects[0] ?? range.getBoundingClientRect();
		const lastRect = rects[rects.length - 1] ?? firstRect;
		if (lastRect.width === 0 && lastRect.height === 0) return null;

		return { text, firstRect, lastRect };
	}

	private position(firstRect: DOMRect, lastRect: DOMRect): void {
		const msgRect = this.messagesEl.getBoundingClientRect();
		if (lastRect.bottom < msgRect.top || firstRect.top > msgRect.bottom) {
			this.hide();
			return;
		}

		this.popoverEl.removeClass('antidian-hidden');
		this.isVisible = true;

		const rootRect = this.rootEl.getBoundingClientRect();
		const popRect = this.popoverEl.getBoundingClientRect();
		const popWidth = popRect.width || 110;
		const popHeight = popRect.height || 30;

		const belowTop = lastRect.bottom - rootRect.top + POPOVER_GAP_PX;
		const maxBottom = msgRect.bottom - rootRect.top - 4;
		let top = belowTop;
		if (belowTop + popHeight > maxBottom) {
			top = firstRect.top - rootRect.top - popHeight - POPOVER_GAP_PX;
		}
		top = Math.max(EDGE_PADDING_PX, top);

		const idealLeft = lastRect.left + lastRect.width / 2 - rootRect.left - popWidth / 2;
		const maxLeft = Math.max(EDGE_PADDING_PX, rootRect.width - popWidth - EDGE_PADDING_PX);
		// Not over the conversation column beside the messages.
		const minLeft = Math.max(EDGE_PADDING_PX, msgRect.left - rootRect.left);
		const left = Math.min(Math.max(minLeft, idealLeft), maxLeft);

		this.popoverEl.setCssProps({
			left: `${Math.round(left)}px`,
			top: `${Math.round(top)}px`,
		});
	}

	private applyAction(text: string, action: (text: string) => void): void {
		this.messagesEl.win.getSelection()?.removeAllRanges();
		this.hide();
		action(text);
	}
}
