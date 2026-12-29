import type {
	AppliedChangeSet,
	ChangeSet,
	ChangeSetSnapshot,
	CurrentFileState,
	DiffSummary,
	FileSnapshot,
	MoveSnapshot,
	MutationService,
	RollbackCheckResult,
	RollbackConflict,
	RollbackOptions,
	RollbackResult,
} from '../types/changes';
import { computeLineDiff } from './diff';
import { FileQueue } from './file-queue';
import { ChangeHistory, hashContent } from './history';
import type { ChangeSetValidator } from './validator';

export interface ApplyOptions {
	diffSummary?: DiffSummary;
	/** When the message whose turn makes this change was sent (see `ChangeHistoryEntry`). */
	turnStartedAt?: number;
}

const MAX_DIFF_SUMMARY_MATRIX = 4_000_000;

async function populateAfterHashes(
	snapshot: ChangeSetSnapshot,
	readCurrentFile: (path: string) => Promise<CurrentFileState>,
): Promise<Map<string, CurrentFileState>> {
	const states = new Map<string, CurrentFileState>();
	const readOnce = async (path: string): Promise<CurrentFileState> => {
		const cached = states.get(path);
		if (cached) return cached;
		const state = await readCurrentFile(path);
		states.set(path, state);
		return state;
	};

	for (const fileSnap of snapshot.files) {
		const state = await readOnce(fileSnap.path);
		fileSnap.afterExisted = state.exists;
		if (state.exists && state.content !== undefined) {
			fileSnap.afterHash = hashContent(state.content);
		} else {
			delete fileSnap.afterHash;
		}
	}

	if (snapshot.moves && snapshot.moves.length > 0) {
		const linkedAfterHashes: Record<string, string> = {};
		for (const fileSnap of snapshot.files) {
			if (fileSnap.afterHash !== undefined) {
				linkedAfterHashes[fileSnap.path] = fileSnap.afterHash;
			}
		}
		const hasLinkedHashes = Object.keys(linkedAfterHashes).length > 0;
		for (const move of snapshot.moves) {
			if (hasLinkedHashes) {
				move.afterHashes = { ...linkedAfterHashes };
			} else {
				delete move.afterHashes;
			}
		}
	}

	return states;
}

function computeSnapshotDiffSummary(
	snapshot: ChangeSetSnapshot,
	afterStates: Map<string, CurrentFileState>,
): DiffSummary | undefined {
	let added = 0;
	let removed = 0;
	for (const fileSnap of snapshot.files) {
		const before = fileSnap.existed ? (fileSnap.content ?? '') : '';
		const afterState = afterStates.get(fileSnap.path);
		const after = afterState?.exists ? (afterState.content ?? '') : '';
		if (before === after) continue;

		const beforeLines = before ? before.split('\n') : [];
		const afterLines = after ? after.split('\n') : [];
		if (beforeLines.length * afterLines.length > MAX_DIFF_SUMMARY_MATRIX) {
			added += afterLines.length;
			removed += beforeLines.length;
			continue;
		}
		for (const line of computeLineDiff(before, after)) {
			if (line.type === 'added') added++;
			else if (line.type === 'removed') removed++;
		}
	}
	return added > 0 || removed > 0 ? { added, removed } : undefined;
}

async function inspectSnapshot(
	snapshot: ChangeSetSnapshot,
	readCurrentFile: (path: string) => Promise<CurrentFileState>,
	mode: 'rollback' | 'redo',
): Promise<RollbackCheckResult> {
	const conflicts: RollbackConflict[] = [];
	const seenKeys = new Set<string>();
	const checkedHashPaths = new Set<string>();
	const states = new Map<string, CurrentFileState>();
	const afterLabel = mode === 'redo' ? 'undo' : 'this change';

	const readOnce = async (path: string): Promise<CurrentFileState> => {
		const cached = states.get(path);
		if (cached) return cached;
		const state = await readCurrentFile(path);
		states.set(path, state);
		return state;
	};

	const addConflict = (conflict: RollbackConflict): void => {
		const key = `${conflict.path}\0${conflict.reason}`;
		if (seenKeys.has(key)) return;
		seenKeys.add(key);
		conflicts.push(conflict);
	};

	// 1. Check moves in reverse order (matching rollback execution order)
	if (snapshot.moves && snapshot.moves.length > 0) {
		const virtualExists = new Map<string, boolean>();
		const existsAt = async (path: string): Promise<boolean> => {
			const cached = virtualExists.get(path);
			if (cached !== undefined) return cached;
			const state = await readOnce(path);
			virtualExists.set(path, state.exists);
			return state.exists;
		};

		for (const move of [...snapshot.moves].reverse()) {
			const toExists = await existsAt(move.to);
			if (!toExists) {
				addConflict({
					path: move.to,
					reason: 'move_target_missing',
					message: `"${move.to}" was moved or deleted after ${afterLabel}.`,
				});
			}
			const fromExists = await existsAt(move.from);
			if (fromExists) {
				addConflict({
					path: move.from,
					reason: 'move_origin_occupied',
					message: `A file already exists at "${move.from}".`,
				});
			}
			if (toExists && !fromExists) {
				virtualExists.set(move.to, false);
				virtualExists.set(move.from, true);
			}
		}
	}

	// 2. Check each file snapshot against its expected post-change state
	for (const fileSnap of snapshot.files) {
		const hasHash = fileSnap.afterHash !== undefined;
		const expectsMissing = fileSnap.afterExisted === false;
		if (!hasHash && !expectsMissing) continue;

		checkedHashPaths.add(fileSnap.path);
		const state = await readOnce(fileSnap.path);

		if (expectsMissing) {
			if (state.exists) {
				addConflict({
					path: fileSnap.path,
					reason: 'recreated',
					message: `"${fileSnap.path}" was created after ${afterLabel}.`,
				});
			}
			continue;
		}

		if (!state.exists) {
			addConflict({
				path: fileSnap.path,
				reason: 'deleted',
				message: `"${fileSnap.path}" was deleted or moved after ${afterLabel}.`,
			});
		} else if (
			state.content !== undefined &&
			hashContent(state.content) !== fileSnap.afterHash
		) {
			addConflict({
				path: fileSnap.path,
				reason: 'modified',
				message: `"${fileSnap.path}" was modified after ${afterLabel}.`,
			});
		}
	}

	// 3. Check any additional post-move hashes recorded on MoveSnapshot.afterHashes
	if (snapshot.moves) {
		for (const move of snapshot.moves) {
			if (!move.afterHashes) continue;
			for (const [path, expectedHash] of Object.entries(move.afterHashes)) {
				if (checkedHashPaths.has(path)) continue;
				checkedHashPaths.add(path);
				const state = await readOnce(path);
				if (!state.exists) {
					addConflict({
						path,
						reason: 'deleted',
						message: `"${path}" was deleted or moved after ${afterLabel}.`,
					});
				} else if (
					state.content !== undefined &&
					hashContent(state.content) !== expectedHash
				) {
					addConflict({
						path,
						reason: 'modified',
						message: `"${path}" was modified after ${afterLabel}.`,
					});
				}
			}
		}
	}

	return {
		canRollback: conflicts.length === 0,
		conflicts,
	};
}

async function captureInverseSnapshot(
	snapshot: ChangeSetSnapshot,
	readCurrentFile: (path: string) => Promise<CurrentFileState>,
): Promise<ChangeSetSnapshot> {
	const files: FileSnapshot[] = [];
	for (const fileSnap of snapshot.files) {
		const current = await readCurrentFile(fileSnap.path);
		files.push({
			path: fileSnap.path,
			existed: current.exists,
			...(current.exists && current.content !== undefined
				? { content: current.content }
				: {}),
		});
	}

	const moves: MoveSnapshot[] | undefined =
		snapshot.moves && snapshot.moves.length > 0
			? [...snapshot.moves].reverse().map((m) => ({
					from: m.to,
					to: m.from,
			  }))
			: undefined;

	return {
		changeSetId: snapshot.changeSetId,
		createdAt: Date.now(),
		files,
		...(moves ? { moves } : {}),
	};
}

/** Every file that restoring a snapshot can write. */
function snapshotPaths(snapshot: ChangeSetSnapshot | undefined): string[] {
	return [
		...(snapshot?.files ?? []).map((file) => file.path),
		...(snapshot?.moves ?? []).flatMap((move) => [move.from, move.to]),
	];
}

export class ChangeSetApplicator {
	private mutationService: MutationService;
	private validator?: ChangeSetValidator;
	/** Applied change sets and their before-state; kept between restarts when it has storage. */
	readonly history: ChangeHistory;
	/** The queue the mutation gates write in, so undo and redo wait for an edit being written. */
	private queue: FileQueue;

	constructor(
		mutationService: MutationService,
		validator?: ChangeSetValidator,
		history: ChangeHistory = new ChangeHistory(),
		queue: FileQueue = new FileQueue(),
	) {
		this.mutationService = mutationService;
		this.validator = validator;
		this.history = history;
		this.queue = queue;
	}

	async apply(
		changeSet: ChangeSet,
		options?: ApplyOptions,
	): Promise<AppliedChangeSet> {
		if (this.validator) {
			const validation = await this.validator.validate(changeSet);
			if (!validation.valid) {
				const msgs = validation.errors
					.map((e) => `[${e.code}] ${e.message}`)
					.join(', ');
				throw new Error(`ChangeSet validation failed: ${msgs}`);
			}
		}

		// 1. Capture before-state snapshot before any file modification
		const snapshot = await this.mutationService.captureSnapshot(changeSet);

		// 2. Apply the operations to vault
		const applied = await this.mutationService.apply(changeSet);
		// The user may have saved the file after the snapshot. Undo goes back to what the
		// write replaced. Later operations build on the first, so they are no baseline.
		const first = applied.operations[0];
		const baseline = snapshot.files[0];
		if (first?.previousContent !== undefined && first.operation.type !== 'move' && baseline?.existed) {
			baseline.content = first.previousContent;
		}

		// 3. Capture post-apply content hashes (including link-rewritten notes after moves)
		let afterStates: Map<string, CurrentFileState> | undefined;
		if (this.mutationService.readCurrentFile) {
			afterStates = await populateAfterHashes(
				snapshot,
				this.mutationService.readCurrentFile.bind(this.mutationService),
			);
		}

		const diffSummary =
			options?.diffSummary ??
			(afterStates ? computeSnapshotDiffSummary(snapshot, afterStates) : undefined);

		this.history.record(changeSet, snapshot, applied.appliedAt, diffSummary, options?.turnStartedAt);
		return applied;
	}

	async inspectRollback(changeSetId: string): Promise<RollbackCheckResult> {
		const entry = this.history.get(changeSetId);
		if (!entry || entry.status === 'undone' || !entry.snapshot) {
			return { canRollback: false, conflicts: [] };
		}
		if (!this.mutationService.readCurrentFile) {
			return { canRollback: true, conflicts: [] };
		}
		return inspectSnapshot(
			entry.snapshot,
			this.mutationService.readCurrentFile.bind(this.mutationService),
			'rollback',
		);
	}

	async rollback(
		changeSetId: string,
		options?: RollbackOptions,
	): Promise<RollbackResult> {
		const paths = snapshotPaths(this.history.get(changeSetId)?.snapshot);
		return this.queue.run(paths, () => this.rollbackNow(changeSetId, options));
	}

	private async rollbackNow(
		changeSetId: string,
		options?: RollbackOptions,
	): Promise<RollbackResult> {
		const entry = this.history.get(changeSetId);
		if (entry?.status === 'undone') {
			throw new Error('This change was already undone.');
		}
		const snapshot = entry?.snapshot;
		if (!snapshot) {
			throw new Error(`No before-state snapshot found for ChangeSet ${changeSetId}`);
		}

		if (!options?.force) {
			const check = await this.inspectRollback(changeSetId);
			if (check.conflicts.length > 0) {
				return {
					success: false,
					rolledBack: false,
					restoredCount: 0,
					errors: check.conflicts.map((c) => c.message),
					conflicts: check.conflicts,
				};
			}
		}

		const readCurrent = this.mutationService.readCurrentFile?.bind(
			this.mutationService,
		);
		const redoSnapshot = readCurrent
			? await captureInverseSnapshot(snapshot, readCurrent)
			: undefined;

		const rawResult = await this.mutationService.rollback(snapshot);
		if (rawResult.success) {
			if (redoSnapshot && readCurrent) {
				await populateAfterHashes(redoSnapshot, readCurrent);
			}
			this.history.markUndone(changeSetId, redoSnapshot);
		}
		return {
			...rawResult,
			rolledBack: rawResult.success,
		};
	}

	async inspectRedo(changeSetId: string): Promise<RollbackCheckResult> {
		const entry = this.history.get(changeSetId);
		if (!entry || entry.status !== 'undone' || !entry.redoSnapshot) {
			return { canRollback: false, conflicts: [] };
		}
		if (!this.mutationService.readCurrentFile) {
			return { canRollback: true, conflicts: [] };
		}
		return inspectSnapshot(
			entry.redoSnapshot,
			this.mutationService.readCurrentFile.bind(this.mutationService),
			'redo',
		);
	}

	async redo(
		changeSetId: string,
		options?: RollbackOptions,
	): Promise<RollbackResult> {
		const paths = snapshotPaths(this.history.get(changeSetId)?.redoSnapshot);
		return this.queue.run(paths, () => this.redoNow(changeSetId, options));
	}

	private async redoNow(
		changeSetId: string,
		options?: RollbackOptions,
	): Promise<RollbackResult> {
		const entry = this.history.get(changeSetId);
		if (entry?.status === 'applied') {
			throw new Error('This change is already applied.');
		}
		const redoSnapshot = entry?.redoSnapshot;
		if (!redoSnapshot) {
			throw new Error(`No redo snapshot found for ChangeSet ${changeSetId}`);
		}

		if (!options?.force) {
			const check = await this.inspectRedo(changeSetId);
			if (check.conflicts.length > 0) {
				return {
					success: false,
					rolledBack: false,
					restoredCount: 0,
					errors: check.conflicts.map((c) => c.message),
					conflicts: check.conflicts,
				};
			}
		}

		const readCurrent = this.mutationService.readCurrentFile?.bind(
			this.mutationService,
		);
		const restoredSnapshot = readCurrent
			? await captureInverseSnapshot(redoSnapshot, readCurrent)
			: undefined;

		const rawResult = await this.mutationService.rollback(redoSnapshot);
		if (rawResult.success) {
			if (restoredSnapshot && readCurrent) {
				await populateAfterHashes(restoredSnapshot, readCurrent);
			}
			this.history.markRedone(changeSetId, restoredSnapshot);
		}
		return {
			...rawResult,
			rolledBack: rawResult.success,
		};
	}

	getLastUndoableChangeSetId(): string | undefined {
		return this.history.lastUndoable();
	}

	async rollbackLast(options?: RollbackOptions): Promise<{
		changeSetId: string;
		result: RollbackResult;
	} | null> {
		const id = this.getLastUndoableChangeSetId();
		if (!id) return null;
		const result = await this.rollback(id, options);
		return { changeSetId: id, result };
	}

	getSnapshot(changeSetId: string): ChangeSetSnapshot | undefined {
		return this.history.get(changeSetId)?.snapshot;
	}
}
