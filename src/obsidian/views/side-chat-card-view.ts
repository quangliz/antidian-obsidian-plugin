import { App, Component, Notice, setIcon, setTooltip } from 'obsidian';
import type { SideChatCallbacks, SideChatResult, SideThreadResult } from '../../core/side-chat/service';
import type { SideThreadRecord, SideThreadTurn } from '../../core/side-chat/threads';
import { formatQuoteChipLabel } from './prompt-chips';
import { renderUntrustedMarkdown } from './untrusted-markdown';

export interface SideChatCardDeps {
	app: App;
	/** Owner of rendered Markdown (the sidebar view). */
	component: Component;
	/** `selection` is the passage of an answer the question is about, if any. */
	ask(question: string, callbacks: SideChatCallbacks, selection?: string): Promise<SideChatResult>;
	cancel(): void;
	/** Ends the side thread; the next question starts a new one. */
	endThread(): void;
	/** Saved side threads of the open conversation, newest first. */
	listThreads(): SideThreadRecord[];
	/** Reopens a saved side thread so it can be continued. */
	resume(threadId: string): Promise<SideThreadResult>;
	/** "5m ago" for an ISO timestamp. */
	relativeTime(iso: string): string;
	/** Inserts an answer into the active note, as a main answer's Insert does. */
	insertIntoNote?(text: string): void;
}

/**
 * Card docked above the prompt bar for side questions: a short thread of
 * questions and answers kept out of the main conversation, with its own
 * follow-up box. Closing it ends the thread. Opened by selecting part of an
 * answer and choosing **Side question** (the question is then about that
 * passage), or by typing `/btw`. Earlier threads of the conversation can be
 * reopened from the conversation list or the list `/btw` alone shows.
 */
export class SideChatCardView {
	private readonly slotEl: HTMLElement;
	private readonly deps: SideChatCardDeps;
	private cardEl: HTMLElement | null = null;
	private threadEl: HTMLElement | null = null;
	private inputEl: HTMLTextAreaElement | null = null;
	private stopBtn: HTMLButtonElement | null = null;
	private composeEl: HTMLElement | null = null;
	private quoteEl: HTMLElement | null = null;
	/** Session id of the thread shown, once it has an answer. */
	private threadId: string | null = null;
	/** Passage the next question is about; shown as a quote chip over the input. */
	private selection = '';
	private running = false;

	constructor(slotEl: HTMLElement, deps: SideChatCardDeps) {
		this.slotEl = slotEl;
		this.deps = deps;
	}

	public isOpen(): boolean {
		return this.cardEl !== null;
	}

	/** Session id of the side thread shown, if it has an answer. */
	public shownThreadId(): string | null {
		return this.cardEl ? this.threadId : null;
	}

	/**
	 * Shows the card (if hidden) and asks `question` in the current thread.
	 * Without a question it waits for one, listing earlier threads to reopen.
	 */
	public ask(question: string): void {
		if (!this.cardEl) this.render();
		if (!question.trim()) {
			if (!this.threadId && !this.threadEl?.hasChildNodes()) this.renderThreadList();
			this.inputEl?.focus();
			return;
		}
		this.threadEl?.querySelector('.antidian-side-chat-list')?.remove();
		void this.run(question.trim());
	}

	/**
	 * Shows the card with `selection` (part of an answer) quoted over the input,
	 * so the next question is about it. A thread already open carries on.
	 */
	public askAbout(selection: string): void {
		if (!this.cardEl) this.render();
		this.setSelection(selection);
		this.inputEl?.focus();
	}

	/** Closes the card and ends the thread. */
	public close(): void {
		if (this.running) this.deps.cancel();
		this.running = false;
		this.slotEl.empty();
		this.cardEl = this.threadEl = this.inputEl = this.stopBtn = this.composeEl = this.quoteEl = null;
		this.selection = '';
		this.threadId = null;
		this.deps.endThread();
	}

	/** Shows a saved thread in the card; the next question continues it. */
	public async reopen(threadId: string): Promise<void> {
		if (!this.cardEl) this.render();
		const thread = this.threadEl;
		const card = this.cardEl;
		if (!thread || this.running || threadId === this.threadId) return;
		this.running = true;
		thread.empty();
		const status = thread.createDiv({ cls: 'antidian-side-chat-status', text: 'Opening thread…' });
		const result = await this.deps.resume(threadId);
		if (this.cardEl !== card) return;
		this.running = false;
		status.remove();
		if ('error' in result) {
			this.threadId = null;
			thread.createDiv({ cls: 'antidian-side-chat-answer is-error', text: `Could not reopen: ${result.error}` });
			this.updatePlaceholder();
			return;
		}
		this.threadId = threadId;
		for (const turn of result.turns) await this.renderTurn(thread, turn);
		this.updatePlaceholder();
		thread.scrollTop = thread.scrollHeight;
		this.inputEl?.focus();
	}

	/** What the input asks for: about the quote, a follow-up, or a first question. */
	private updatePlaceholder(): void {
		if (!this.inputEl) return;
		const asked = !!this.threadEl?.querySelector('.antidian-side-chat-question');
		this.inputEl.placeholder = this.selection
			? 'Ask about the quote… (Esc to close)'
			: asked ? 'Ask a follow-up… (Esc to close)' : 'Ask a side question… (Esc to close)';
	}

	/** Earlier threads, shown when the card opens with nothing to ask yet. */
	private renderThreadList(): void {
		const threads = this.deps.listThreads();
		if (!this.threadEl || threads.length === 0) return;
		const list = this.threadEl.createDiv({ cls: 'antidian-side-chat-list' });
		list.createDiv({ cls: 'antidian-side-chat-list-title', text: 'Earlier side threads' });
		for (const t of threads.slice(0, 5)) {
			const row = list.createEl('button', { cls: 'antidian-side-chat-list-item' });
			setIcon(row.createSpan({ cls: 'antidian-side-chat-list-icon' }), 'history');
			row.createSpan({ cls: 'antidian-side-chat-list-label', text: t.title });
			row.createSpan({ cls: 'antidian-side-chat-time', text: this.deps.relativeTime(t.updatedAt) });
			row.addEventListener('click', () => void this.reopen(t.id));
		}
	}

	private setSelection(text: string): void {
		this.selection = text.trim();
		this.quoteEl?.remove();
		this.quoteEl = null;
		const label = formatQuoteChipLabel(this.selection);
		this.updatePlaceholder();
		if (!label || !this.composeEl) return;
		// The same quote chip as in the prompt bar and the conversation.
		const row = this.composeEl.createDiv({ cls: 'antidian-side-chat-quote' });
		this.composeEl.prepend(row);
		const chip = row.createSpan({ cls: 'antidian-prompt-chip is-quote', text: label });
		setTooltip(chip, this.selection.length > 400 ? `${this.selection.slice(0, 400)}…` : this.selection);
		const remove = row.createEl('button', {
			cls: 'clickable-icon antidian-side-chat-quote-remove',
			attr: { 'aria-label': 'Remove quote' },
		});
		setIcon(remove, 'x');
		remove.addEventListener('click', () => {
			this.setSelection('');
			this.inputEl?.focus();
		});
		this.quoteEl = row;
	}

	private render(): void {
		this.slotEl.empty();
		const card = this.slotEl.createDiv({
			cls: 'antidian-question-card antidian-side-chat-card',
			attr: { role: 'region', 'aria-label': 'Side question' },
		});
		this.cardEl = card;

		const header = card.createDiv({ cls: 'antidian-question-header' });
		const left = header.createDiv({ cls: 'antidian-question-header-left' });
		setIcon(left.createSpan({ cls: 'antidian-question-icon' }), 'message-circle-question');
		left.createSpan({ cls: 'antidian-question-title', text: 'Side question' });
		left.createSpan({ cls: 'antidian-side-chat-note', text: 'Not added to this conversation' });

		const actions = header.createDiv({ cls: 'antidian-side-chat-actions' });
		const stop = actions.createEl('button', { cls: 'clickable-icon antidian-side-chat-stop' });
		setIcon(stop, 'square');
		setTooltip(stop, 'Stop');
		stop.hide();
		stop.addEventListener('click', () => this.deps.cancel());
		this.stopBtn = stop;
		const closeBtn = actions.createEl('button', { cls: 'clickable-icon', attr: { 'aria-label': 'Close' } });
		setIcon(closeBtn, 'x');
		setTooltip(closeBtn, 'Close (ends this side thread)');
		closeBtn.addEventListener('click', () => this.close());

		this.threadEl = card.createDiv({ cls: 'antidian-side-chat-thread' });

		this.composeEl = card.createDiv({ cls: 'antidian-side-chat-compose' });
		const input = this.composeEl.createEl('textarea', {
			cls: 'antidian-side-chat-input',
			attr: { rows: '1', placeholder: 'Ask a side question… (Esc to close)' },
		});
		input.addEventListener('keydown', (evt) => {
			if (evt.key === 'Escape') {
				evt.preventDefault();
				this.close();
				return;
			}
			if (evt.key === 'Enter' && !evt.shiftKey && !evt.isComposing) {
				evt.preventDefault();
				const text = input.value.trim();
				if (!text || this.running) return;
				input.value = '';
				const selection = this.selection;
				this.setSelection('');
				void this.run(text, selection);
			}
		});
		this.inputEl = input;
	}

	private async run(question: string, selection = ''): Promise<void> {
		const thread = this.threadEl;
		if (!thread || this.running) return;
		const card = this.cardEl;
		this.running = true;
		this.stopBtn?.show();

		thread.querySelector('.antidian-side-chat-list')?.remove();
		this.renderQuestion(thread, question, selection);
		this.updatePlaceholder();
		const answerEl = thread.createDiv({ cls: 'antidian-side-chat-answer is-streaming' });
		const statusEl = answerEl.createDiv({ cls: 'antidian-side-chat-status', text: 'Thinking…' });
		const streamEl = answerEl.createDiv({ cls: 'antidian-side-chat-stream' });
		let streamed = '';
		thread.scrollTop = thread.scrollHeight;

		const result = await this.deps.ask(question, {
			onThoughtDelta: () => statusEl.setText('Thinking…'),
			onAnswerDelta: (text) => {
				streamed += text;
				statusEl.remove();
				streamEl.setText(streamed);
				thread.scrollTop = thread.scrollHeight;
			},
		}, selection || undefined);
		// Closed while answering: nothing left to update.
		if (this.cardEl !== card) return;
		this.running = false;
		this.stopBtn?.hide();
		answerEl.removeClass('is-streaming');
		answerEl.empty();
		if ('answer' in result && result.threadId) {
			this.threadId = result.threadId;
			this.updatePlaceholder();
		}
		if ('answer' in result && result.answer.trim()) {
			await this.renderAnswer(answerEl, result.answer);
		} else {
			answerEl.addClass('is-error');
			answerEl.setText('error' in result ? result.error : 'No answer.');
		}
		thread.scrollTop = thread.scrollHeight;
		this.inputEl?.focus();
	}

	private renderQuestion(thread: HTMLElement, question: string, selection = ''): void {
		const bubble = thread.createDiv({ cls: 'antidian-side-chat-question' });
		const label = formatQuoteChipLabel(selection);
		if (label) {
			const chip = bubble.createSpan({ cls: 'antidian-prompt-chip is-quote', text: label });
			setTooltip(chip, selection.length > 400 ? `${selection.slice(0, 400)}…` : selection);
			bubble.appendText(' ');
		}
		bubble.appendText(question);
	}

	/** A question and answer of a reopened thread. */
	private async renderTurn(thread: HTMLElement, turn: SideThreadTurn): Promise<void> {
		this.renderQuestion(thread, turn.question, turn.selection);
		const answerEl = thread.createDiv({ cls: 'antidian-side-chat-answer' });
		if (turn.answer.trim()) {
			await this.renderAnswer(answerEl, turn.answer);
		} else {
			answerEl.addClass('is-error');
			answerEl.setText('No answer.');
		}
	}

	/**
	 * An answer's Markdown, then Copy and Insert (shown on hover), as under a
	 * main answer. The text itself can be selected for Quote, Side question,
	 * and Insert.
	 */
	private async renderAnswer(answerEl: HTMLElement, answer: string): Promise<void> {
		const body = answerEl.createDiv({ cls: 'antidian-side-chat-answer-body' });
		await renderUntrustedMarkdown(this.deps.app, answer, body, '', this.deps.component);
		const actions = answerEl.createDiv({ cls: 'antidian-side-chat-answer-actions' });
		const copy = actions.createEl('button', {
			cls: 'antidian-msg-action-btn',
			attr: { type: 'button', 'aria-label': 'Copy answer' },
		});
		setIcon(copy, 'copy');
		setTooltip(copy, 'Copy answer');
		copy.addEventListener('click', () => {
			void navigator.clipboard.writeText(answer).then(
				() => {
					setIcon(copy, 'check');
					copy.addClass('is-copied');
					window.setTimeout(() => {
						setIcon(copy, 'copy');
						copy.removeClass('is-copied');
					}, 1500);
				},
				() => new Notice('Could not copy the answer to the clipboard.'),
			);
		});
		if (this.deps.insertIntoNote) {
			const btn = actions.createEl('button', {
				cls: 'antidian-msg-action-btn',
				attr: { type: 'button', 'aria-label': 'Insert into active note' },
			});
			setIcon(btn, 'file-input');
			setTooltip(btn, 'Insert into active note');
			btn.addEventListener('click', () => this.deps.insertIntoNote?.(answer));
		}
	}
}
