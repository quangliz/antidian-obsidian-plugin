import { MarkdownView } from 'obsidian';
import type AntidianPlugin from '../../main';
import type { AvailableCommand } from '../../core/models/antigravity-acp';
import type { SelectionSnippet } from '../views/prompt-bar-view';
import { planSlashCommandSync } from './slash-command-sync';

/**
 * Keeps one "Run /name" command per slash command or skill the backend
 * advertises, so each can get a hotkey. Running one sends it in the sidebar,
 * with the editor's selection (if any) as its input.
 */
export class SlashCommandRegistry {
	private plugin: AntidianPlugin;
	/** Command id → slash command name. */
	private registered = new Map<string, string>();

	constructor(plugin: AntidianPlugin) {
		this.plugin = plugin;
	}

	sync(commands: readonly AvailableCommand[]): void {
		const plan = planSlashCommandSync(
			this.registered,
			commands.map((c) => c.name),
		);
		for (const id of plan.remove) {
			this.plugin.removeCommand(id);
			this.registered.delete(id);
		}
		for (const { id, name } of plan.add) {
			this.plugin.addCommand({
				id,
				name: `Run /${name}`,
				callback: () => void this.plugin.runSlashCommand(name, this.currentSelection()),
			});
			this.registered.set(id, name);
		}
	}

	private currentSelection(): SelectionSnippet | undefined {
		const view = this.plugin.app.workspace.getActiveViewOfType(MarkdownView);
		const editor = view?.editor;
		const text = editor?.getSelection();
		if (!editor || !text?.trim()) return undefined;
		return {
			text,
			filePath: view.file?.path,
			startLine: editor.getCursor('from').line + 1,
			endLine: editor.getCursor('to').line + 1,
		};
	}
}
