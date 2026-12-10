import { Notice, setIcon, setTooltip } from 'obsidian';
import { parsePromptButton } from '../core/prompt-button';
import { ANTIDIAN_ICON } from './icon';
import type { AntidianApi } from './api';

/** Characters of the prompt shown under the button. */
const PREVIEW_CHARS = 160;

/**
 * Renders an ```antidian block as a button that sends its prompt to the
 * sidebar. The prompt is always shown, since the note may come from someone
 * else: nothing runs until the user clicks, and edits follow the permission mode.
 */
export function renderPromptButton(source: string, el: HTMLElement, api: AntidianApi): void {
	const parsed = parsePromptButton(source);
	const root = el.createDiv({ cls: 'antidian-prompt-button' });
	if ('error' in parsed) {
		root.addClass('is-invalid');
		root.createDiv({ cls: 'antidian-prompt-button-error', text: `Antidian button: ${parsed.error}` });
		return;
	}
	const button = root.createEl('button', { cls: 'antidian-prompt-button-run mod-cta' });
	setIcon(button.createSpan({ cls: 'antidian-prompt-button-icon' }), ANTIDIAN_ICON);
	button.createSpan({ text: parsed.label });
	setTooltip(button, parsed.newConversation ? 'Send in a new conversation' : 'Send to Antidian');

	const preview = parsed.prompt.replace(/\s+/g, ' ');
	root.createDiv({
		cls: 'antidian-prompt-button-prompt',
		text: preview.length > PREVIEW_CHARS ? `${preview.slice(0, PREVIEW_CHARS - 1)}…` : preview,
	});

	button.addEventListener('click', (evt) => {
		evt.preventDefault();
		evt.stopPropagation();
		if (api.isRunning()) {
			new Notice('Antidian is still answering. Try again when it finishes.');
			return;
		}
		button.disabled = true;
		void api
			.prompt(parsed.prompt, { newConversation: parsed.newConversation })
			.catch((err: unknown) => {
				new Notice(err instanceof Error ? err.message : String(err));
			})
			.finally(() => {
				button.disabled = false;
			});
	});
}
