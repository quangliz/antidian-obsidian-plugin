import { normalizePath, type App } from 'obsidian';
import {
	mergeConversationIndex,
	parseConversationIndex,
	type ConversationIndex,
} from '../../core/sessions/conversation-index';

/**
 * The vault's conversation index (titles, forks, side threads, pinned and
 * deleted IDs), held in memory and saved to `sessions/index.json` in the
 * plugin folder.
 */
export class ObsidianConversationIndexStore {
	data: ConversationIndex = {};
	private readonly path: string;
	private readonly dir: string;
	private queue: Promise<void> = Promise.resolve();

	constructor(
		private readonly app: App,
		path: string,
	) {
		this.path = normalizePath(path);
		this.dir = this.path.slice(0, this.path.lastIndexOf('/'));
	}

	/** Reads the index; `legacy` (the old settings fields) is folded in. */
	async load(legacy?: ConversationIndex): Promise<void> {
		const adapter = this.app.vault.adapter;
		let saved: ConversationIndex = {};
		try {
			if (await adapter.exists(this.path)) {
				saved = parseConversationIndex(JSON.parse(await adapter.read(this.path)) as unknown);
			}
		} catch (err) {
			console.error('Antidian: could not read the conversation index', err);
		}
		this.data = legacy ? mergeConversationIndex(saved, legacy) : saved;
	}

	/** Saves the index. Rejects if it could not be written. */
	save(): Promise<void> {
		const run = this.queue.then(async () => {
			const adapter = this.app.vault.adapter;
			if (this.dir && !(await adapter.exists(this.dir))) await adapter.mkdir(this.dir);
			await adapter.write(this.path, JSON.stringify({ version: 1, ...this.data }));
		});
		this.queue = run.catch(() => {});
		return run;
	}

	/** Saves without waiting; a failure is logged. */
	saveSoon(): void {
		this.save().catch((err) => console.error('Antidian: could not save the conversation index', err));
	}
}
