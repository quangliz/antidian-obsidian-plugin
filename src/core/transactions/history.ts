import type {
	ChangeOperationType,
	ChangeSet,
	ChangeSetSnapshot,
	DiffSummary,
	FileSnapshot,
	MoveSnapshot,
} from '../types/changes';

/**
 * Fast deterministic 64-bit hex hash of text content (pure JS, no Node/Obsidian deps).
 * Used to detect post-apply edits before undoing or redoing a ChangeSet.
 */
export function hashContent(content: string): string {
	let h1 = 0xdeadbeef ^ content.length;
	let h2 = 0x41c6ce57 ^ content.length;
	for (let i = 0; i < content.length; i++) {
		const ch = content.charCodeAt(i);
		h1 = Math.imul(h1 ^ ch, 2654435761);
		h2 = Math.imul(h2 ^ ch, 1597334677);
	}
	h1 =
		Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^
		Math.imul(h2 ^ (h2 >>> 13), 3266489909);
	h2 =
		Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^
		Math.imul(h1 ^ (h1 >>> 13), 3266489909);
	return (
		(h2 >>> 0).toString(16).padStart(8, '0') +
		(h1 >>> 0).toString(16).padStart(8, '0')
	);
}

/** What an applied change did, for the history list. */
export interface ChangeHistoryOperation {
	type: ChangeOperationType;
	path: string;
	newPath?: string;
}

export interface ChangeHistoryEntry {
	changeSetId: string;
	appliedAt: number;
	/**
	 * When the message whose turn made this change was sent (ms), which tells
	 * that turn apart in a reopened conversation. Unset for changes made outside
	 * a chat turn or recorded by older versions.
	 */
	turnStartedAt?: number;
	operations: ChangeHistoryOperation[];
	status: 'applied' | 'undone';
	undoneAt?: number;
	/** Optional aggregate line diff stats (+added / -removed). */
	diffSummary?: DiffSummary;
	/** Before-state for undo; dropped once undone, or when pruned to stay within the size limit. */
	snapshot?: ChangeSetSnapshot;
	/** State captured before undo so an undone change can be redone; dropped once redone or pruned. */
	redoSnapshot?: ChangeSetSnapshot;
}

/** Where the history is kept between restarts (a file in the plugin folder). */
export interface ChangeHistoryStorage {
	load(): Promise<unknown>;
	save(entries: ChangeHistoryEntry[]): Promise<void>;
}

export interface ChangeHistoryLimits {
	maxEntries: number;
	/** Total characters of snapshot content (undo + redo) kept in history. */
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

function parseAfterHashes(value: unknown): Record<string, string> | undefined {
	if (!isRecord(value)) return undefined;
	const out: Record<string, string> = {};
	for (const [key, hash] of Object.entries(value)) {
		if (typeof hash !== 'string') return undefined;
		out[key] = hash;
	}
	return Object.keys(out).length > 0 ? out : undefined;
}

function parseDiffSummary(value: unknown): DiffSummary | undefined {
	if (!isRecord(value)) return undefined;
	const { added, removed } = value;
	if (
		typeof added !== 'number' ||
		typeof removed !== 'number' ||
		!Number.isFinite(added) ||
		!Number.isFinite(removed) ||
		added < 0 ||
		removed < 0
	) {
		return undefined;
	}
	return { added: Math.floor(added), removed: Math.floor(removed) };
}

function parseSnapshot(value: unknown): ChangeSetSnapshot | undefined {
	if (!isRecord(value) || typeof value.changeSetId !== 'string' || !Array.isArray(value.files)) {
		return undefined;
	}
	const files: FileSnapshot[] = [];
	for (const f of value.files) {
		if (!isRecord(f) || typeof f.path !== 'string' || typeof f.existed !== 'boolean') return undefined;
		if (f.content !== undefined && typeof f.content !== 'string') return undefined;
		if (f.afterHash !== undefined && typeof f.afterHash !== 'string') return undefined;
		if (f.afterExisted !== undefined && typeof f.afterExisted !== 'boolean') return undefined;
		files.push({
			path: f.path,
			existed: f.existed,
			content: f.content,
			...(f.afterHash !== undefined ? { afterHash: f.afterHash } : {}),
			...(f.afterExisted !== undefined ? { afterExisted: f.afterExisted } : {}),
		});
	}
	const moves: MoveSnapshot[] = [];
	if (value.moves !== undefined) {
		if (!Array.isArray(value.moves)) return undefined;
		for (const m of value.moves) {
			if (!isRecord(m) || typeof m.from !== 'string' || typeof m.to !== 'string') return undefined;
			let afterHashes: Record<string, string> | undefined;
			if (m.afterHashes !== undefined) {
				afterHashes = parseAfterHashes(m.afterHashes);
				if (afterHashes === undefined && (!isRecord(m.afterHashes) || Object.keys(m.afterHashes).length > 0)) {
					return undefined;
				}
			}
			moves.push({
				from: m.from,
				to: m.to,
				...(afterHashes ? { afterHashes } : {}),
			});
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
		const redoSnapshot = raw.status === 'undone' ? parseSnapshot(raw.redoSnapshot) : undefined;
		const diffSummary = parseDiffSummary(raw.diffSummary);
		entries.push({
			changeSetId: raw.changeSetId,
			appliedAt: raw.appliedAt,
			...(typeof raw.turnStartedAt === 'number' ? { turnStartedAt: raw.turnStartedAt } : {}),
			operations,
			status: raw.status,
			...(typeof raw.undoneAt === 'number' ? { undoneAt: raw.undoneAt } : {}),
			...(diffSummary ? { diffSummary } : {}),
			...(snapshot ? { snapshot } : {}),
			...(redoSnapshot ? { redoSnapshot } : {}),
		});
	}
	return entries.sort((a, b) => a.appliedAt - b.appliedAt);
}

/**
 * Applied agent changes with their before-state, so they can be undone (and redone)
 * after Obsidian restarts. Keeps the newest `maxEntries`; past `maxSnapshotChars`,
 * the oldest entries lose their snapshots (they stay listed, without undo/redo).
 */
export class ChangeHistory {
	/** Oldest first. */
	private entries: ChangeHistoryEntry[] = [];
	private storage?: ChangeHistoryStorage;
	private limits: ChangeHistoryLimits;
	private loading: Promise<void> | null = null;
	private saving: Promise<void> = Promise.resolve();
	/** A write is queued and has not started yet; later changes ride along with it. */
	private saveQueued = false;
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

	record(
		changeSet: ChangeSet,
		snapshot: ChangeSetSnapshot,
		appliedAt = Date.now(),
		diffSummary?: DiffSummary,
		turnStartedAt?: number,
	): void {
		this.entries = this.entries.filter((e) => e.changeSetId !== changeSet.id);
		this.entries.push({
			changeSetId: changeSet.id,
			appliedAt,
			...(turnStartedAt !== undefined ? { turnStartedAt } : {}),
			operations: changeSet.operations.map((op) => ({
				type: op.type,
				path: op.path,
				...(op.type === 'move' ? { newPath: op.newPath } : {}),
			})),
			status: 'applied',
			...(diffSummary ? { diffSummary } : {}),
			snapshot,
		});
		this.prune();
		this.changed();
	}

	get(changeSetId: string): ChangeHistoryEntry | undefined {
		return this.entries.find((e) => e.changeSetId === changeSetId);
	}

	/** Marks an applied change as undone, optionally keeping a snapshot for Redo. */
	markUndone(
		changeSetId: string,
		redoSnapshotOrUndoneAt?: ChangeSetSnapshot | number,
		undoneAt?: number,
	): void {
		const entry = this.get(changeSetId);
		if (!entry) return;
		const redoSnapshot =
			typeof redoSnapshotOrUndoneAt === 'number'
				? undefined
				: redoSnapshotOrUndoneAt;
		const resolvedUndoneAt =
			typeof redoSnapshotOrUndoneAt === 'number'
				? redoSnapshotOrUndoneAt
				: (undoneAt ?? Date.now());
		entry.status = 'undone';
		entry.undoneAt = resolvedUndoneAt;
		delete entry.snapshot;
		if (redoSnapshot) entry.redoSnapshot = redoSnapshot;
		else delete entry.redoSnapshot;
		this.prune();
		this.changed();
	}

	/** Marks an undone change as re-applied, optionally storing a fresh snapshot for future Undo. */
	markRedone(changeSetId: string, restoredSnapshot?: ChangeSetSnapshot): void {
		const entry = this.get(changeSetId);
		if (!entry) return;
		entry.status = 'applied';
		delete entry.undoneAt;
		delete entry.redoSnapshot;
		if (restoredSnapshot) entry.snapshot = restoredSnapshot;
		else delete entry.snapshot;
		this.prune();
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

	/** The newest undone change that can still be redone. */
	lastRedoable(): string | undefined {
		for (let i = this.entries.length - 1; i >= 0; i--) {
			const entry = this.entries[i];
			if (entry?.status === 'undone' && entry.redoSnapshot) return entry.changeSetId;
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
		let total = this.entries.reduce(
			(sum, e) => sum + snapshotChars(e.snapshot) + snapshotChars(e.redoSnapshot),
			0,
		);
		for (const entry of this.entries) {
			if (total <= this.limits.maxSnapshotChars) break;
			const redoChars = snapshotChars(entry.redoSnapshot);
			if (entry.redoSnapshot && redoChars > 0) {
				total -= redoChars;
				delete entry.redoSnapshot;
			}
			if (total <= this.limits.maxSnapshotChars) break;
			const undoChars = snapshotChars(entry.snapshot);
			if (entry.snapshot && undoChars > 0) {
				total -= undoChars;
				delete entry.snapshot;
			}
		}
	}

	private changed(): void {
		this.notify();
		const storage = this.storage;
		if (!storage) return;
		// Writes run one after another and each saves the whole history, so a
		// burst of changes made while a write is queued or running collapses
		// into one more write of the latest state (no timer: nothing is lost
		// if Obsidian closes right after). A failed write (reported by the
		// storage) leaves undo working until Obsidian restarts.
		if (this.saveQueued) return;
		this.saveQueued = true;
		this.saving = this.saving
			.then(() => {
				this.saveQueued = false;
				return storage.save(this.entries.map((e) => ({ ...e })));
			})
			.catch(() => undefined);
	}

	private notify(): void {
		for (const listener of this.listeners) listener();
	}
}
