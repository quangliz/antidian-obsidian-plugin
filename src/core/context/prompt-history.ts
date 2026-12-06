export interface PromptHistoryKeyState {
	value: string;
	selectionStart: number | null;
	selectionEnd: number | null;
}

export interface PromptHistoryKeyResult {
	handled: boolean;
	nextValue?: string;
}

/**
 * Pure controller for ArrowUp / ArrowDown / Escape prompt recall over the
 * current conversation's previous user messages.
 */
export class PromptHistoryNavigator {
	private readonly getPrompts: () => readonly string[];
	private selected: { index: number; text: string } | null = null;

	constructor(getPrompts: () => readonly string[]) {
		this.getPrompts = getPrompts;
	}

	isRecalling(currentValue: string): boolean {
		return this.selected !== null && currentValue === this.selected.text;
	}

	reset(): void {
		this.selected = null;
	}

	handleKey(
		key: 'ArrowUp' | 'ArrowDown' | 'Escape',
		state: PromptHistoryKeyState,
	): PromptHistoryKeyResult {
		const { value, selectionStart, selectionEnd } = state;
		if (this.selected && value !== this.selected.text) {
			this.selected = null;
		}

		const prompts = this.getPrompts().filter((p) => p.trim().length > 0);

		if (!this.selected) {
			if (key !== 'ArrowUp' || value.length !== 0 || prompts.length === 0) {
				return { handled: false };
			}
			const idx = prompts.length - 1;
			const text = prompts[idx]!;
			this.selected = { index: idx, text };
			return { handled: true, nextValue: text };
		}

		if (key === 'Escape') {
			this.selected = null;
			return { handled: true, nextValue: '' };
		}

		if (selectionStart === null || selectionStart !== selectionEnd) {
			return { handled: false };
		}

		const onEdge =
			key === 'ArrowUp'
				? !value.slice(0, selectionStart).includes('\n')
				: !value.slice(selectionStart).includes('\n');
		if (!onEdge) {
			return { handled: false };
		}

		if (key === 'ArrowUp') {
			const nextIdx = Math.max(0, this.selected.index - 1);
			if (nextIdx === this.selected.index) {
				return { handled: true, nextValue: this.selected.text };
			}
			const text = prompts[nextIdx]!;
			this.selected = { index: nextIdx, text };
			return { handled: true, nextValue: text };
		}

		// ArrowDown
		if (this.selected.index >= prompts.length - 1) {
			this.selected = null;
			return { handled: true, nextValue: '' };
		}
		const nextIdx = this.selected.index + 1;
		const text = prompts[nextIdx]!;
		this.selected = { index: nextIdx, text };
		return { handled: true, nextValue: text };
	}
}
