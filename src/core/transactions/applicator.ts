import type {
	AppliedChangeSet,
	ChangeSet,
	ChangeSetSnapshot,
	MutationService,
	RollbackResult,
} from '../types/changes';
import { ChangeHistory } from './history';
import type { ChangeSetValidator } from './validator';

export class ChangeSetApplicator {
	private mutationService: MutationService;
	private validator?: ChangeSetValidator;
	/** Applied change sets and their before-state; kept between restarts when it has storage. */
	readonly history: ChangeHistory;

	constructor(
		mutationService: MutationService,
		validator?: ChangeSetValidator,
		history: ChangeHistory = new ChangeHistory(),
	) {
		this.mutationService = mutationService;
		this.validator = validator;
		this.history = history;
	}

	async apply(changeSet: ChangeSet): Promise<AppliedChangeSet> {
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
		this.history.record(changeSet, snapshot, applied.appliedAt);
		return applied;
	}

	async rollback(changeSetId: string): Promise<RollbackResult> {
		const entry = this.history.get(changeSetId);
		if (entry?.status === 'undone') {
			throw new Error('This change was already undone.');
		}
		const snapshot = entry?.snapshot;
		if (!snapshot) {
			throw new Error(`No before-state snapshot found for ChangeSet ${changeSetId}`);
		}

		const result = await this.mutationService.rollback(snapshot);
		if (result.success) this.history.markUndone(changeSetId);
		return result;
	}

	getLastUndoableChangeSetId(): string | undefined {
		return this.history.lastUndoable();
	}

	async rollbackLast(): Promise<{
		changeSetId: string;
		result: RollbackResult;
	} | null> {
		const id = this.getLastUndoableChangeSetId();
		if (!id) return null;
		const result = await this.rollback(id);
		return { changeSetId: id, result };
	}

	getSnapshot(changeSetId: string): ChangeSetSnapshot | undefined {
		return this.history.get(changeSetId)?.snapshot;
	}
}
