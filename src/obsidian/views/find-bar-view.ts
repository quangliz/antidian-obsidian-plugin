import { debounce, setIcon } from 'obsidian';
import { findInPieces, findPattern } from './find-text';
import { createIconButton } from './ui';

/** What the user reads: messages and answers, without traces, buttons, and times. */
const SEARCHED = '.antidian-message-user-text, .antidian-answer-body';
const SKIPPED = 'button, script, style, svg, mjx-container';
const BLOCK = 'p, li, h1, h2, h3, h4, h5, h6, td, th, pre, blockquote, div';
/** A letter or two can match everywhere; nobody steps through more than this. */
const MAX_MATCHES = 1000;

/** Names in the page's highlight registry, styled in `styles.css`. */
const ALL = 'antidian-find';
const CURRENT = 'antidian-find-current';

interface HighlightWindow {
	CSS: { highlights?: { set(name: string, highlight: unknown): void; delete(name: string): void } };
	Highlight?: new (...ranges: Range[]) => unknown;
}

/**
 * Finds text in the open conversation, in a bar above the messages. Matches are
 * marked with CSS highlights, which leave the rendered messages untouched, and
 * searched again as answers stream in.
 */
export class FindBar {
	private barEl: HTMLElement | null = null;
	private inputEl!: HTMLInputElement;
	private countEl!: HTMLElement;
	private matches: Range[] = [];
	private current = -1;
	private observer: MutationObserver | null = null;
	private readonly searchAgain = debounce(() => this.search(false), 250);

	constructor(
		private readonly messagesEl: HTMLElement,
		private readonly options: {
			/** Scrolls to a match. */
			reveal: (match: Range) => void;
			onLeave: () => void;
		},
	) {}

	open(): void {
		if (!this.barEl) this.render();
		this.inputEl.focus();
		this.inputEl.select();
	}

	close(): void {
		if (!this.barEl) return;
		this.observer?.disconnect();
		this.observer = null;
		this.searchAgain.cancel();
		this.matches = [];
		this.current = -1;
		this.highlight();
		this.barEl.remove();
		this.barEl = null;
	}

	private render(): void {
		const bar = createDiv({ cls: 'antidian-find-bar', attr: { role: 'search' } });
		this.messagesEl.before(bar);
		this.barEl = bar;
		const field = bar.createDiv({ cls: 'antidian-session-search' });
		setIcon(field.createSpan({ cls: 'antidian-session-search-icon' }), 'search');
		this.inputEl = field.createEl('input', {
			type: 'text',
			cls: 'antidian-session-search-input',
			attr: { placeholder: 'Find in conversation', 'aria-label': 'Find in conversation', spellcheck: 'false' },
		});
		this.countEl = field.createSpan({ cls: 'antidian-find-count', attr: { 'aria-live': 'polite' } });
		createIconButton(bar, { icon: 'arrow-up', label: 'Previous match', onClick: () => this.step(-1) });
		createIconButton(bar, { icon: 'arrow-down', label: 'Next match', onClick: () => this.step(1) });
		createIconButton(bar, { icon: 'x', label: 'Close', onClick: () => this.leave() });

		this.inputEl.addEventListener('input', () => this.search(true));
		bar.addEventListener('keydown', (evt) => {
			if (evt.isComposing) return;
			if (evt.key === 'Escape') {
				evt.preventDefault();
				// Out of the bar only: the view stops the answer on Escape.
				evt.stopPropagation();
				this.leave();
			} else if (evt.key === 'Enter' && evt.target === this.inputEl) {
				evt.preventDefault();
				this.step(evt.shiftKey ? -1 : 1);
			}
		});
		this.observer = new MutationObserver(() => this.searchAgain());
		this.observer.observe(this.messagesEl, { childList: true, characterData: true, subtree: true });
	}

	private leave(): void {
		this.close();
		this.options.onLeave();
	}

	private step(by: 1 | -1): void {
		const count = this.matches.length;
		if (count === 0) return;
		this.current = (this.current + by + count) % count;
		this.show(true);
	}

	/** `moved`: the user typed, so go to a match; otherwise only the messages changed. */
	private search(moved: boolean): void {
		const from = this.matches[this.current];
		const pattern = findPattern(this.inputEl.value);
		this.matches = pattern ? this.findAll(pattern) : [];
		if (moved) this.current = this.nearest(from);
		else this.current = Math.min(Math.max(this.current, 0), this.matches.length - 1);
		this.show(moved);
	}

	/** The last match up to the current one, or up to the end of what is on screen: the latest messages come first. */
	private nearest(from: Range | undefined): number {
		if (this.matches.length === 0) return -1;
		const { bottom } = this.messagesEl.getBoundingClientRect();
		const isUpTo = (match: Range) =>
			from?.startContainer.isConnected
				? match.compareBoundaryPoints(Range.START_TO_START, from) <= 0
				: match.getBoundingClientRect().top < bottom;
		return Math.max(this.matches.findLastIndex(isUpTo), 0);
	}

	private findAll(pattern: RegExp): Range[] {
		const found: Range[] = [];
		for (const el of Array.from(this.messagesEl.querySelectorAll<HTMLElement>(SEARCHED))) {
			if (!el.isShown()) continue;
			for (const nodes of textBlocks(el)) {
				const pieces = nodes.map((node) => (node.instanceOf(Text) ? node.data : '\n'));
				for (const { start, end } of findInPieces(pieces, pattern)) {
					const range = el.doc.createRange();
					range.setStart(nodes[start.piece]!, start.offset);
					range.setEnd(nodes[end.piece]!, end.offset);
					found.push(range);
					if (found.length === MAX_MATCHES) return found;
				}
			}
		}
		return found;
	}

	private show(reveal: boolean): void {
		const { matches, current } = this;
		const total = matches.length === MAX_MATCHES ? `${MAX_MATCHES}+` : String(matches.length);
		this.countEl.setText(!this.inputEl.value.trim() ? '' : matches.length === 0 ? 'No results' : `${current + 1}/${total}`);
		this.highlight();
		const match = matches[current];
		if (reveal && match) this.options.reveal(match);
	}

	private highlight(): void {
		const win = this.messagesEl.win as unknown as HighlightWindow;
		const { highlights } = win.CSS;
		if (!highlights || !win.Highlight) return;
		const current = this.matches[this.current];
		if (!current) {
			highlights.delete(ALL);
			highlights.delete(CURRENT);
			return;
		}
		highlights.set(ALL, new win.Highlight(...this.matches.filter((match) => match !== current)));
		highlights.set(CURRENT, new win.Highlight(current));
	}
}

/** The text nodes and line breaks of each block, in order: a match never runs from one block into the next. */
function textBlocks(root: HTMLElement): Node[][] {
	const blocks: Node[][] = [];
	let block: Element | null = null;
	const walker = root.doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (node) => {
		if (!node.instanceOf(HTMLElement) && !node.instanceOf(Element)) return NodeFilter.FILTER_ACCEPT;
		if (node.matches(SKIPPED)) return NodeFilter.FILTER_REJECT;
		return node.matches('br') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
	});
	for (let node = walker.nextNode(); node; node = walker.nextNode()) {
		const parent: Element | null = node.parentElement?.closest(BLOCK) ?? null;
		if (parent !== block || blocks.length === 0) blocks.push([]);
		block = parent;
		blocks[blocks.length - 1]!.push(node);
	}
	return blocks;
}
