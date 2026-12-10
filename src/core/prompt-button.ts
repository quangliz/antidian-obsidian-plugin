/**
 * Prompt buttons: an ```antidian code block in a note becomes a button that
 * sends a prepared prompt to the sidebar. The block is either just the prompt,
 * or header lines followed by it:
 *
 *     label: Weekly review
 *     new: true
 *     prompt: /weekly-review
 *
 * `prompt:` may continue on the lines below it. Without `prompt:`, the lines
 * after the header are the prompt.
 */

export interface PromptButton {
	label: string;
	prompt: string;
	/** Start a new conversation first. */
	newConversation: boolean;
}

/** Longest label taken from the prompt when none is given. */
const MAX_DEFAULT_LABEL = 40;

const TRUE_VALUES = new Set(['true', 'yes', 'on', '1']);

export function parsePromptButton(source: string): PromptButton | { error: string } {
	const lines = source.replace(/\r\n?/g, '\n').split('\n');
	let label = '';
	let newConversation = false;
	let i = 0;
	while (i < lines.length && !lines[i]!.trim()) i++;
	let promptLines: string[] = [];
	for (; i < lines.length; i++) {
		const line = lines[i]!;
		const field = /^\s*(label|new|prompt)\s*:\s?(.*)$/i.exec(line);
		if (!field) {
			promptLines = lines.slice(i);
			break;
		}
		const key = field[1]!.toLowerCase();
		const value = field[2] ?? '';
		if (key === 'label') label = value.trim();
		else if (key === 'new') newConversation = TRUE_VALUES.has(value.trim().toLowerCase());
		else {
			promptLines = [value, ...lines.slice(i + 1)];
			break;
		}
	}
	const prompt = promptLines.join('\n').trim();
	if (!prompt) return { error: 'Add the prompt to send, for example "prompt: Summarize this note".' };
	if (!label) {
		const first = prompt.split('\n')[0]!.trim();
		label = first.length > MAX_DEFAULT_LABEL ? `${first.slice(0, MAX_DEFAULT_LABEL - 1)}…` : first;
	}
	return { label, prompt, newConversation };
}
