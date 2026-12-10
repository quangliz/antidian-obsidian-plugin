import { App, Component, MarkdownRenderer, setIcon, setTooltip } from 'obsidian';
import type { SideChatCallbacks, SideChatResult } from '../../core/side-chat/service';

export interface SideChatCardDeps {
	app: App;
	/** Owner of rendered Markdown (the sidebar view). */
	component: Component;
	ask(question: string, callbacks: SideChatCallbacks): Promise<SideChatResult>;
	cancel(): void;
	/** Ends the side thread; the next question starts a new one. */
	endThread(): void;
}

/**
 * Card docked above the prompt bar for `/btw` side questions: a short thread
 * of questions and answers kept out of the main conversation, with its own
 * follow-up box. Closing it ends the thread.
 */
export class SideChatCardView {
	private readonly slotEl: HTMLElement;
	private readonly deps: SideChatCardDeps;
	private cardEl: HTMLElement | null = null;
	private threadEl: HTMLElement | null = null;
	private inputEl: HTMLTextAreaElement | null = null;
	private stopBtn: HTMLButtonElement | null = null;
	private running = false;

	constructor(slotEl: HTMLElement, deps: SideChatCardDeps) {
		this.slotEl = slotEl;
		this.deps = deps;
	}

	public isOpen(): boolean {
		return this.cardEl !== null;
	}

	/** Shows the card (if hidden) and asks `question` in the current thread. */
	public ask(question: string): void {
		if (!this.cardEl) this.render();
		if (!question.trim()) {
			this.inputEl?.focus();
			return;
		}
		void this.run(question.trim());
	}

	/** Closes the card and ends the thread. */
	public close(): void {
		if (this.running) this.deps.cancel();
		this.running = false;
		this.slotEl.empty();
		this.cardEl = this.threadEl = this.inputEl = this.stopBtn = null;
		this.deps.endThread();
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

		const input = card.createEl('textarea', {
			cls: 'antidian-side-chat-input',
			attr: { rows: '1', placeholder: 'Ask a follow-up… (Esc to close)' },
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
				void this.run(text);
			}
		});
		this.inputEl = input;
	}

	private async run(question: string): Promise<void> {
		const thread = this.threadEl;
		if (!thread || this.running) return;
		const card = this.cardEl;
		this.running = true;
		this.stopBtn?.show();

		thread.createDiv({ cls: 'antidian-side-chat-question', text: question });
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
		});
		// Closed while answering: nothing left to update.
		if (this.cardEl !== card) return;
		this.running = false;
		this.stopBtn?.hide();
		answerEl.removeClass('is-streaming');
		answerEl.empty();
		if ('answer' in result && result.answer.trim()) {
			await MarkdownRenderer.render(this.deps.app, result.answer, answerEl, '', this.deps.component);
		} else {
			answerEl.addClass('is-error');
			answerEl.setText('error' in result ? result.error : 'No answer.');
		}
		thread.scrollTop = thread.scrollHeight;
		this.inputEl?.focus();
	}
}
