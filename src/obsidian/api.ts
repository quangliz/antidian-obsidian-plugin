import type AntidianPlugin from '../main';

/**
 * Antidian's API for other Obsidian plugins (QuickAdd, Templater, Buttons, or
 * your own), at `app.plugins.plugins.antidian.api`. Prompts run in the sidebar
 * like typed ones: the user sees them, and edits follow the permission mode.
 *
 * @example
 * const antidian = app.plugins.plugins.antidian?.api;
 * const { answer } = await antidian.prompt('Summarize today\'s daily note');
 */
export interface AntidianApi {
	/** Bumped when a method changes in a way callers must handle. */
	readonly version: 1;
	/**
	 * Opens the sidebar, sends `text` as a prompt, and resolves with the
	 * answer when the turn ends. Rejects while another answer is coming.
	 */
	prompt(text: string, options?: { newConversation?: boolean }): Promise<{ answer: string }>;
	/** Runs a slash command or skill (`name` without `/`), with optional text after it. */
	runCommand(
		name: string,
		input?: string,
		options?: { newConversation?: boolean },
	): Promise<{ answer: string }>;
	/** The commands and skills the agent offers, as last reported. */
	listCommands(): { name: string; description: string }[];
	/** Whether an answer is still coming in the sidebar. */
	isRunning(): boolean;
	/** Stops the answer that is coming. */
	stop(): void;
}

/** Command and skill names: no spaces or slashes, so input cannot become a second command. */
const COMMAND_NAME = /^[\w.:-]+$/;

export function createAntidianApi(plugin: AntidianPlugin): AntidianApi {
	const open = async () => {
		const view = await plugin.activateView({ focusPrompt: false });
		if (!view) throw new Error('Could not open the Antidian sidebar.');
		return view;
	};
	return Object.freeze({
		version: 1 as const,
		async prompt(text: string, options?: { newConversation?: boolean }) {
			if (typeof text !== 'string' || !text.trim()) throw new Error('The prompt is empty.');
			return (await open()).sendExternalPrompt(text, options);
		},
		async runCommand(name: string, input?: string, options?: { newConversation?: boolean }) {
			const bare = typeof name === 'string' ? name.trim().replace(/^\//, '') : '';
			if (!COMMAND_NAME.test(bare)) throw new Error(`Not a command name: "${String(name)}".`);
			const rest = typeof input === 'string' && input.trim() ? ` ${input.trim()}` : '';
			return (await open()).sendExternalPrompt(`/${bare}${rest}`, options);
		},
		listCommands() {
			return plugin.antigravityProvider
				.getAvailableCommands()
				.map(({ name, description }) => ({ name, description }));
		},
		isRunning() {
			return plugin.findView()?.isAnswering() ?? false;
		},
		stop() {
			plugin.findView()?.stopAnswer();
		},
	});
}
