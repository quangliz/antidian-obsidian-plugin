import type { MutationCall } from '../tools';
import type { ChangeOperation, ChangeSet, FileDiff, ValidationError } from '../types/changes';
import type { VaultService } from '../types/vault';
import type { ChangeSetApplicator } from './applicator';
import type { ChangeSetDiffGenerator } from './diff';
import { FileQueue } from './file-queue';
import type { ChangeStagingManager } from './index';
import type { ChangeSetValidator } from './validator';
import { assessChangeRisk, type ChangeRisk } from './risk';

/** What the user is asked to approve: exactly one staged operation. */
export interface ApprovalRequest {
	callId: string;
	toolName: string;
	operation: ChangeOperation;
	diff: FileDiff;
	/** Set when Auto mode asks because the change is risky (see `assessChangeRisk`). */
	risk?: ChangeRisk;
}

export type ApprovalDecision = 'approve' | 'reject';

export type ApprovalHandler = (request: ApprovalRequest) => Promise<ApprovalDecision>;

export interface MutationReviewOptions {
	/**
	 * `auto` approves valid changes without asking; `ask` calls `requestApproval`.
	 * Read again right before each change is applied, so a getter follows the user's switch.
	 */
	readonly mode: 'ask' | 'auto';
	requestApproval?: ApprovalHandler;
	/**
	 * Auto mode: still ask before risky changes (see `assessChangeRisk`). On unless `false`.
	 */
	readonly confirmRisky?: boolean;
	/** When the turn's message was sent (ms), kept with each change so a rewind finds it again. */
	readonly turnStartedAt?: number;
	/** Keep stale-base checks accurate after a file is changed mid-turn. */
	recordReadMtime?: (path: string, mtime: number, whole?: boolean) => void;
	/**
	 * When the model last read a file in this session, by its resolved path.
	 * Fills in the base of a change whose tool spelled the path differently
	 * ("Foo" for "Projects/Foo.md").
	 */
	getReadMtime?: (path: string) => number | undefined;
	/** The same, for files the model has seen all of: with it, `edit_note` needs such a read first. */
	getWholeReadMtime?: (path: string) => number | undefined;
	/**
	 * Ask mode: receives the final output (applied / rejected / failed) once the
	 * user decides. `review` has already returned a pending output by then.
	 */
	onDecided?: (callId: string, output: unknown) => void;
}

/** A decided change the model has not been told about yet. */
export interface ReviewDecision {
	changeId: string;
	toolName: string;
	path: string;
	outcome: 'applied' | 'rejected' | 'failed';
	/** Why a change was approved but not applied. */
	detail?: string;
}

export interface MutationGateDeps {
	staging: ChangeStagingManager;
	validator: ChangeSetValidator;
	diffGenerator: ChangeSetDiffGenerator;
	applicator: ChangeSetApplicator;
	vault: Pick<VaultService, 'readNote' | 'normalizePath' | 'resolveFilePath'>;
	/** Shared by every conversation, so their changes to one file wait for each other too. */
	queue?: FileQueue;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
	typeof v === 'object' && v !== null && !Array.isArray(v);

const PENDING_MESSAGE =
	"Shown to the user for approval; it is not in the vault yet. Don't retry it or edit this file again until it is decided. Continue with other work or finish your answer, saying the change awaits the user's approval. The decision is reported in a later tool result or with the user's next message.";

/**
 * Reviews each staged mutation as soon as its tool call stages it: validate,
 * diff, get a decision, then apply it (so later reads see it) or discard it.
 * Auto mode decides before the tool returns. Ask mode returns a pending output
 * at once (agy's MCP client times out after about a minute without a reply)
 * and reports the user's decision later through `takeReviewNotes`.
 */
export class MutationGate {
	private deps: MutationGateDeps;
	/** Normalized path → id of its change awaiting the user's decision. */
	private awaiting = new Map<string, string>();
	private decisions: ReviewDecision[] = [];
	private queue: FileQueue;

	constructor(deps: MutationGateDeps) {
		this.deps = deps;
		this.queue = deps.queue ?? new FileQueue();
	}

	async review(call: MutationCall, opts: MutationReviewOptions): Promise<unknown> {
		const output = call.output;
		if (!isRecord(output) || output.staged !== true) return output;
		const changeSetId = output.changeSetId;
		const operationId = output.operationId;
		if (typeof changeSetId !== 'string' || typeof operationId !== 'string') {
			return output;
		}

		// No reviewer in ask mode: leave it staged for a later review.
		if (opts.mode === 'ask' && !opts.requestApproval) return output;

		// Take the op out of the turn's ChangeSet; it is decided on its own now.
		const operation = this.deps.staging.removeOperation(changeSetId, operationId);
		if (!operation) return output;

		// The file the change hits, however the model spelled its path. A new note is at the path it names.
		const path =
			(operation.type === 'create' ? null : this.deps.vault.resolveFilePath?.(operation.path)) ??
			this.deps.vault.normalizePath(operation.path);
		// What the model had read when it made the call, before any change ahead in the queue.
		if (operation.type === 'edit' && opts.getWholeReadMtime) {
			operation.baseMtime = opts.getWholeReadMtime(path);
		} else if (operation.type !== 'create') {
			operation.baseMtime ??= opts.getReadMtime?.(path);
		}

		// The model can call several tools at once. Each change to a file is checked
		// and written before the next one is, or the last write would undo the others.
		return this.queue.run(path, () =>
			this.reviewOperation(call, operation, path, `${changeSetId}:${operationId}`, opts),
		);
	}

	private async reviewOperation(
		call: MutationCall,
		operation: ChangeOperation,
		path: string,
		changeId: string,
		opts: MutationReviewOptions,
	): Promise<unknown> {
		if (this.awaiting.has(path)) {
			return {
				applied: false,
				error: `"${path}" has an earlier change waiting for the user's decision; this change was discarded. Don't edit this file again until that change is decided.`,
			};
		}

		if (opts.getReadMtime && operation.type !== 'create') {
			if (operation.type !== 'edit') {
				// It is worked out from the file as it is now, so this session's own
				// change ahead in the queue does not make it stale.
				const readMtime = opts.getReadMtime(path);
				if (readMtime !== undefined && readMtime > (operation.baseMtime ?? 0)) {
					operation.baseMtime = readMtime;
				}
			} else if (
				// A whole-file rewrite needs a read of the whole file to compare against, or it
				// would silently replace what the model has not seen: an outline is not enough.
				operation.baseMtime === undefined &&
				this.deps.vault.resolveFilePath?.(operation.path)
			) {
				return {
					applied: false,
					error: `Read all of "${path}" with read_note before replacing it with edit_note: you have not seen the whole note as it is now. Prefer replace_block or patch_note for partial edits.`,
				};
			}
		}

		const single: ChangeSet = {
			id: changeId,
			operations: [operation],
			createdAt: Date.now(),
			status: 'staged',
		};

		const validation = await this.deps.validator.validate(single);
		if (!validation.valid) {
			return {
				applied: false,
				error: `Change is invalid and was discarded: ${formatErrors(validation.errors)}`,
			};
		}
		// From here on the change names the very file it hits: the user approves that
		// path, and a second note of the same name cannot take its place meanwhile.
		if (operation.type !== 'create') operation.path = path;

		const diff = (await this.deps.diffGenerator.generate(single)).files[0];
		if (!diff) {
			return { applied: false, error: 'Could not compute a diff for this change.' };
		}

		let risk: ChangeRisk | undefined;
		if (opts.mode === 'auto') {
			risk =
				opts.confirmRisky === false || !opts.requestApproval
					? undefined
					: assessChangeRisk(operation, diff, path);
			if (!risk) return this.apply(single, path, diff, opts);
		}

		// Ask mode (or a risky Auto-mode change): ask now, answer the tool call
		// without waiting for the user.
		this.awaiting.set(path, single.id);
		void this.decide(call, single, path, diff, opts, risk).then((output) =>
			opts.onDecided?.(call.callId, output),
		);
		return {
			pendingApproval: true,
			_diff: diff,
			...(risk ? { needsConfirmation: risk.summary } : {}),
			message: risk
				? `Auto mode asks the user before this kind of change (it ${risk.summary}). ${PENDING_MESSAGE}`
				: PENDING_MESSAGE,
		};
	}

	/**
	 * Notes on decisions the model has not seen yet (each is reported once), plus,
	 * with `includeAwaiting`, the files whose changes still await the user.
	 */
	takeReviewNotes(options?: { includeAwaiting?: boolean }): string | undefined {
		const lines = this.decisions.splice(0).map(formatDecision);
		if (lines.length > 0) lines.unshift('Decisions on earlier changes:');
		if (options?.includeAwaiting && this.awaiting.size > 0) {
			const paths = [...this.awaiting.keys()].map((p) => `\`${p}\``).join(', ');
			lines.push(`Still waiting for the user's decision: ${paths}.`);
		}
		return lines.length > 0 ? lines.join('\n') : undefined;
	}

	/** Drops decisions not yet reported (the session they belong to has ended). */
	forgetDecisions(): void {
		this.decisions = [];
	}

	private async decide(
		call: MutationCall,
		single: ChangeSet,
		path: string,
		diff: FileDiff,
		opts: MutationReviewOptions,
		risk?: ChangeRisk,
	): Promise<unknown> {
		const record = (outcome: ReviewDecision['outcome'], detail?: string) =>
			this.decisions.push({ changeId: single.id, toolName: call.toolName, path, outcome, detail });
		try {
			let decision: ApprovalDecision;
			try {
				decision = await opts.requestApproval!({
					callId: call.callId,
					toolName: call.toolName,
					operation: single.operations[0]!,
					diff,
					...(risk ? { risk } : {}),
				});
			} catch {
				decision = 'reject';
			}

			if (decision === 'reject') {
				record('rejected');
				return {
					applied: false,
					rejectedByUser: true,
					_diff: diff,
					message:
						'The user rejected this change; it was not applied. Do not retry the same edit unless asked — ask the user what they want instead.',
				};
			}

			return await this.queue.run(path, async () => {
				// The note may have changed while the user was deciding.
				const validation = await this.deps.validator.validate(single);
				if (!validation.valid) {
					const detail = `the note changed before it was approved: ${formatErrors(validation.errors)}`;
					record('failed', detail);
					return { applied: false, _diff: diff, error: `Approved but not applied: ${detail}` };
				}

				const output = await this.apply(single, path, diff, opts, true);
				if (isRecord(output) && output.applied === true) record('applied');
				else record('failed', isRecord(output) ? String(output.error) : undefined);
				return output;
			});
		} finally {
			this.awaiting.delete(path);
		}
	}

	private async apply(
		single: ChangeSet,
		path: string,
		diff: FileDiff,
		opts: MutationReviewOptions,
		approvedByUser = false,
	): Promise<Record<string, unknown>> {
		try {
			const diffSummary =
				diff.additions > 0 || diff.deletions > 0
					? { added: diff.additions, removed: diff.deletions }
					: undefined;
			await this.deps.applicator.apply(single, {
				...(diffSummary ? { diffSummary } : {}),
				...(opts.turnStartedAt !== undefined ? { turnStartedAt: opts.turnStartedAt } : {}),
			});
		} catch (err) {
			return {
				applied: false,
				_diff: diff,
				error: `Approved but failed to apply: ${err instanceof Error ? err.message : String(err)}`,
			};
		}

		// The file changed: refresh its read mtime so later edits aren't flagged stale.
		const operation = single.operations[0]!;
		const after = await this.deps.vault.readNote({ path: operation.path }).catch(() => null);
		if (after?.mtime !== undefined) {
			// The model wrote all of it, or had seen the rest and knows what it changed.
			const whole =
				operation.type === 'create' ||
				operation.type === 'edit' ||
				opts.getWholeReadMtime?.(path) !== undefined;
			opts.recordReadMtime?.(after.path, after.mtime, whole);
		}

		return {
			applied: true,
			appliedChangeSetId: single.id,
			autoApproved: !approvedByUser,
			_diff: diff,
			// `applied: true` says it all to the model; the user's approval is reported in a review note.
			...(approvedByUser ? { message: 'The user approved this change and it has been applied to the vault.' } : {}),
		};
	}
}

function formatDecision(d: ReviewDecision): string {
	const what = `\`${d.toolName}\` on \`${d.path}\``;
	if (d.outcome === 'applied') return `- ${what}: approved and applied.`;
	if (d.outcome === 'rejected') {
		return `- ${what}: rejected by the user, not applied. Don't retry it unless asked.`;
	}
	return `- ${what}: approved but not applied (${d.detail ?? 'unknown error'}).`;
}

function formatErrors(errors: ValidationError[]): string {
	return errors.map((e) => `[${e.code}] ${e.message}`).join('; ');
}
