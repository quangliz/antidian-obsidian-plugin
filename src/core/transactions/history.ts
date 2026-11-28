import type {
	ChangeOperationType,
	ChangeSet,
	ChangeSetSnapshot,
	FileSnapshot,
	MoveSnapshot,
} from '../types/changes';

/** What an applied change did, for the history list. */
export interface ChangeHistoryOperation {
	type: ChangeOperationType;
	path: string;
	newPath?: string;
}

export interface ChangeHistoryEntry {
	changeSetId: string;
	appliedAt: number;
	operations: ChangeHistoryOperation[];
	status: 'applied' | 'undone';
	undoneAt?: number;
	/** Before-state for undo; dropped once undone, or when pruned to stay within the size limit. */
	snapshot?: ChangeSetSnapshot;
}

/** Where the history is kept between restarts (a file in the plugin folder). */
export interface ChangeHistoryStorage {
	load(): Promise<unknown>;
	save(entries: ChangeHistoryEntry[]): Promise<void>;
}

export interface ChangeHistoryLimits {
	maxEntries: number;
	/** Total characters of before-state content kept for undo. */
	maxSnapshotChars: number;
}

export const DEFAULT_HISTORY_LIMITS: ChangeHistoryLimits = {
	maxEntries: 200,
	maxSnapshotChars: 5_000_000,
};

const OPERATION_TYPES: ReadonlySet<string> = new Set<ChangeOperationType>([
	'create',
	'patch-section',
	'edit',
	'replace-block',
	'append',
	'update-frontmatter',
	'move',
	'delete',
]);

const isRecord = (v: unknown): v is Record<string, unknown> =>
	typeof v === 'object' && v !== null && !Array.isArray(v);

const snapshotChars = (snapshot: ChangeSetSnapshot | undefined): number =>
	snapshot?.files.reduce((sum, f) => sum + (f.content?.length ?? 0), 0) ?? 0;

function parseSnapshot(value: unknown): ChangeSetSnapshot | undefined {
	if (!isRecord(value) || typeof value.changeSetId !== 'string' || !Array.isArray(value.files)) {
		return undefined;
	}
	const files: FileSnapshot[] = [];
	for (const f of value.files) {
		if (!isRecord(f) || typeof f.path !== 'string' || typeof f.existed !== 'boolean') return undefined;
		if (f.content !== undefined && typeof f.content !== 'string') return undefined;
		files.push({ path: f.path, existed: f.existed, content: f.content });
	}
	const moves: MoveSnapshot[] = [];
	if (value.moves !== undefined) {
		if (!Array.isArray(value.moves)) return undefined;
		for (const m of value.moves) {
			if (!isRecord(m) || typeof m.from !== 'string' || typeof m.to !== 'string') return undefined;
			moves.push({ from: m.from, to: m.to });
		}
	}
	return {
		changeSetId: value.changeSetId,
		createdAt: typeof value.createdAt === 'number' ? value.createdAt : 0,
		files,
		...(moves.length > 0 ? { moves } : {}),
	};
}

/** Reads stored entries, skipping any that are malformed (the file is not trusted). */
export function parseHistoryEntries(data: unknown): ChangeHistoryEntry[] {
	const list = isRecord(data) ? data.entries : data;
	if (!Array.isArray(list)) return [];
	const entries: ChangeHistoryEntry[] = [];
	for (const raw of list) {
		if (!isRecord(raw) || typeof raw.changeSetId !== 'string' || typeof raw.appliedAt !== 'number') {
			continue;
		}
		if (raw.status !== 'applied' && raw.status !== 'undone') continue;
		if (!Array.isArray(raw.operations)) continue;
		const operations: ChangeHistoryOperation[] = [];
		for (const op of raw.operations) {
			if (!isRecord(op) || typeof op.type !== 'string' || !OPERATION_TYPES.has(op.type)) continue;
			if (typeof op.path !== 'string') continue;
			operations.push({
				type: op.type as ChangeOperationType,
				path: op.path,
				...(typeof op.newPath === 'string' ? { newPath: op.newPath } : {}),
			});
		}
		const snapshot = raw.status === 'applied' ? parseSnapshot(raw.snapshot) : undefined;
		entries.push({
			changeSetId: raw.changeSetId,
			appliedAt: raw.appliedAt,
			operations,
			status: raw.status,
			...(typeof raw.undoneAt === 'number' ? { undoneAt: raw.undoneAt } : {}),
			...(snapshot ? { snapshot } : {}),
		});
	}
	return entries.sort((a, b) => a.appliedAt - b.appliedAt);
}

/**
 * Applied agent changes with their before-state, so they can be undone after
 * Obsidian restarts. Keeps the newest `maxEntries`; past `maxSnapshotChars`,
 * the oldest entries lose their before-state (they stay listed, without undo).
 */
export class ChangeHistory {
	/** Oldest first. */
	private entries: ChangeHistoryEntry[] = [];
	private storage?: ChangeHistoryStorage;
	private limits: ChangeHistoryLimits;
	private loading: Promise<void> | null = null;
	private saving: Promise<void> = Promise.resolve();
	private listeners = new Set<() => void>();

	constructor(storage?: ChangeHistoryStorage, limits: ChangeHistoryLimits = DEFAULT_HISTORY_LIMITS) {
		this.storage = storage;
		this.limits = limits;
	}

	/** Reads stored entries once; entries recorded before it finishes are kept. */
	load(): Promise<void> {
		this.loading ??= (async () => {
			if (!this.storage) return;
			let stored: ChangeHistoryEntry[] = [];
			try {
				stored = parseHistoryEntries(await this.storage.load());
			} catch {
				stored = [];
			}
			const recorded = new Set(this.entries.map((e) => e.changeSetId));
			this.entries = [...stored.filter((e) => !recorded.has(e.changeSetId)), ...this.entries];
			this.prune();
			this.notify();
		})();
		return this.loading;
	}

	record(changeSet: ChangeSet, snapshot: ChangeSetSnapshot, appliedAt = Date.now()): void {
		this.entries = this.entries.filter((e) => e.changeSetId !== changeSet.id);
		this.entries.push({
			changeSetId: changeSet.id,
			appliedAt,
			operations: changeSet.operations.map((op) => ({
				type: op.type,
				path: op.path,
				...(op.type === 'move' ? { newPath: op.newPath } : {}),
			})),
			status: 'applied',
			snapshot,
		});
		this.prune();
		this.changed();
	}

	get(changeSetId: string): ChangeHistoryEntry | undefined {
		return this.entries.find((e) => e.changeSetId === changeSetId);
	}

	markUndone(changeSetId: string, undoneAt = Date.now()): void {
		const entry = this.get(changeSetId);
		if (!entry) return;
		entry.status = 'undone';
		entry.undoneAt = undoneAt;
		delete entry.snapshot;
		this.changed();
	}

	/** The newest change that can still be undone. */
	lastUndoable(): string | undefined {
		for (let i = this.entries.length - 1; i >= 0; i--) {
			const entry = this.entries[i];
			if (entry?.status === 'applied' && entry.snapshot) return entry.changeSetId;
		}
		return undefined;
	}

	/** Newest first. */
	list(): ChangeHistoryEntry[] {
		return [...this.entries].reverse();
	}

	clear(): void {
		this.entries = [];
		this.changed();
	}

	onChange(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	/** Resolves once every pending write to storage has finished. */
	flush(): Promise<void> {
		return this.saving;
	}

	private prune(): void {
		if (this.entries.length > this.limits.maxEntries) {
			this.entries = this.entries.slice(this.entries.length - this.limits.maxEntries);
		}
		let total = this.entries.reduce((sum, e) => sum + snapshotChars(e.snapshot), 0);
		for (const entry of this.entries) {
			if (total <= this.limits.maxSnapshotChars) break;
			if (!entry.snapshot) continue;
			total -= snapshotChars(entry.snapshot);
			delete entry.snapshot;
		}
	}

	private changed(): void {
		this.notify();
		const storage = this.storage;
		if (!storage) return;
		const entries = this.entries.map((e) => ({ ...e }));
		// Writes run one after another, and the latest one wins. A failed write
		// (reported by the storage) leaves undo working until Obsidian restarts.
		this.saving = this.saving.then(() => storage.save(entries)).catch(() => undefined);
	}

	private notify(): void {
		for (const listener of this.listeners) listener();
	}
}
