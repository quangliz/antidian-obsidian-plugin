import { App, normalizePath } from 'obsidian';
import type {
	ChangeHistoryEntry,
	ChangeHistoryStorage,
} from '../../core/transactions/history';

/** Keeps the agent's change history as JSON in the plugin folder. */
export class ObsidianChangeHistoryStorage implements ChangeHistoryStorage {
	private app: App;
	private path: string;

	constructor(app: App, path: string) {
		this.app = app;
		this.path = normalizePath(path);
	}

	async load(): Promise<unknown> {
		const adapter = this.app.vault.adapter;
		if (!(await adapter.exists(this.path))) return null;
		try {
			return JSON.parse(await adapter.read(this.path)) as unknown;
		} catch {
			return null;
		}
	}

	async save(entries: ChangeHistoryEntry[]): Promise<void> {
		try {
			await this.app.vault.adapter.write(this.path, JSON.stringify({ version: 1, entries }));
		} catch (err) {
			console.error('Antidian: could not save the change history', err);
			throw err;
		}
	}
}
