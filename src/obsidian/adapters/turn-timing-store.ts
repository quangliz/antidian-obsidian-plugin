import { normalizePath, type App } from 'obsidian';
import { appendTiming, parseTurnTimings } from '../../core/sessions/turn-trace';
import type { TurnTiming, TurnTimingStore } from '../../core/types/sessions';

const SESSION_ID = /^[\w-]{1,128}$/;

/**
 * Saves each conversation's turn timings (times and tool names only, no note
 * text) in the plugin folder, one small file per conversation.
 */
export class ObsidianTurnTimingStore implements TurnTimingStore {
	private readonly dir: string;
	/** Writes per conversation, in order, so two turns never overwrite each other. */
	private readonly queues = new Map<string, Promise<void>>();

	constructor(
		private readonly app: App,
		dir: string,
	) {
		this.dir = normalizePath(dir);
	}

	private pathFor(sessionId: string): string | undefined {
		return SESSION_ID.test(sessionId) ? `${this.dir}/${sessionId}.timing.json` : undefined;
	}

	async load(sessionId: string): Promise<TurnTiming[]> {
		const path = this.pathFor(sessionId);
		if (!path) return [];
		await this.queues.get(sessionId);
		const adapter = this.app.vault.adapter;
		try {
			if (!(await adapter.exists(path))) return [];
			return parseTurnTimings(JSON.parse(await adapter.read(path)) as unknown);
		} catch {
			return [];
		}
	}

	append(sessionId: string, timing: TurnTiming): Promise<void> {
		return this.enqueue(sessionId, async (path) => {
			const adapter = this.app.vault.adapter;
			let list: TurnTiming[] = [];
			if (await adapter.exists(path)) {
				try {
					list = parseTurnTimings(JSON.parse(await adapter.read(path)) as unknown);
				} catch {
					list = [];
				}
			} else if (!(await adapter.exists(this.dir))) {
				await adapter.mkdir(this.dir);
			}
			await adapter.write(path, JSON.stringify({ version: 1, turns: appendTiming(list, timing) }));
		});
	}

	remove(sessionId: string): Promise<void> {
		return this.enqueue(sessionId, async (path) => {
			const adapter = this.app.vault.adapter;
			if (await adapter.exists(path)) await adapter.remove(path);
		});
	}

	private enqueue(sessionId: string, task: (path: string) => Promise<void>): Promise<void> {
		const path = this.pathFor(sessionId);
		if (!path) return Promise.resolve();
		const run = (this.queues.get(sessionId) ?? Promise.resolve())
			.then(() => task(path))
			.catch((err) => console.error('Antidian: could not save turn timing', err));
		this.queues.set(sessionId, run);
		return run;
	}
}
