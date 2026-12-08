import type {
	ChangeSet,
	ValidationError,
	ValidationResult,
	ValidationWarning,
} from '../types/changes';
import type { VaultInspectionService, VaultService } from '../types/vault';
import { binaryMimeForPath } from '../files';
import { inspectContentGuardrails } from './content-guards';
import { applyOperationToContent } from './overlay';

type ValidatorVault = VaultInspectionService &
	Partial<Pick<VaultService, 'readNote'>>;

export class ChangeSetValidator {
	private inspector: ValidatorVault;

	constructor(inspector: ValidatorVault) {
		this.inspector = inspector;
	}

	async validate(changeSet: ChangeSet): Promise<ValidationResult> {
		const errors: ValidationError[] = [];
		const warnings: ValidationWarning[] = [];
		const seenCreatedPaths = new Set<string>();
		const virtualContents = new Map<string, string | null>();
		const diskMtimeChecked = new Set<string>();
		/** Destination → source of a move earlier in this change set (still on disk at the source). */
		const movedFrom = new Map<string, string>();

		const loadCurrentContent = async (
			normPath: string,
		): Promise<string | null> => {
			if (virtualContents.has(normPath)) {
				return virtualContents.get(normPath) ?? null;
			}
			const readPath = movedFrom.get(normPath) ?? normPath;
			if (this.inspector.readNote) {
				const note = await this.inspector.readNote({ path: readPath });
				const content = note ? note.content : null;
				virtualContents.set(normPath, content);
				return content;
			}
			const exists = await this.inspector.fileExists(readPath);
			const content = exists ? '' : null;
			virtualContents.set(normPath, content);
			return content;
		};

		/** Existence without reading the file (a move may target a large attachment). */
		const isPresent = async (normPath: string): Promise<boolean> => {
			if (virtualContents.has(normPath)) return virtualContents.get(normPath) !== null;
			if (movedFrom.has(normPath)) return true;
			return await this.inspector.fileExists(normPath);
		};

		for (let i = 0; i < changeSet.operations.length; i++) {
			const op = changeSet.operations[i];
			if (!op) continue;

			// 1. Path boundary check
			if (!this.inspector.isPathWithinVault(op.path)) {
				errors.push({
					operationIndex: i,
					path: op.path,
					code: 'path_traversal',
					message: `Path escapes vault boundary: "${op.path}"`,
				});
				continue;
			}

			const normPath = this.inspector.normalizePath(op.path);

			// 2. Duplicate create check
			if (op.type === 'create') {
				if (seenCreatedPaths.has(normPath)) {
					errors.push({
						operationIndex: i,
						path: normPath,
						code: 'operation_conflict',
						message: `Conflicting duplicate create operation for "${normPath}"`,
					});
					continue;
				}
				seenCreatedPaths.add(normPath);
			}

			// 3. Stale base / concurrent edit check (once per file before virtual mutation)
			if (
				op.type !== 'create' &&
				op.baseMtime !== undefined &&
				!diskMtimeChecked.has(normPath)
			) {
				diskMtimeChecked.add(normPath);
				const currentMtime =
					await this.inspector.getFileMtime(normPath);
				if (currentMtime !== null && currentMtime > op.baseMtime) {
					errors.push({
						operationIndex: i,
						path: normPath,
						code: 'stale_base',
						message: `File "${normPath}" was modified after it was read by the agent (stale base).`,
					});
				}
			}

			// 4. Moves check where the file is and where it goes, without reading it
			if (op.type === 'move') {
				const error = await this.checkMove(op.newPath, normPath, isPresent);
				if (error) {
					errors.push({ operationIndex: i, ...error });
					continue;
				}
				const newNorm = this.inspector.normalizePath(op.newPath);
				if (virtualContents.has(normPath)) {
					virtualContents.set(newNorm, virtualContents.get(normPath) ?? null);
				} else {
					movedFrom.set(newNorm, movedFrom.get(normPath) ?? normPath);
				}
				virtualContents.set(normPath, null);
				continue;
			}

			// 5. Validate against running virtual content state
			const currentContent = await loadCurrentContent(normPath);

			// Edits are text: writing one into an image, PDF, zip, etc. would corrupt it.
			// A deleted file is restored on undo from a text copy, so only text files are deleted.
			if (binaryMimeForPath(normPath) || currentContent?.includes('\0')) {
				errors.push({
					operationIndex: i,
					path: normPath,
					code: 'binary_file',
					message: `"${normPath}" is not a text file and cannot be ${op.type === 'delete' ? 'deleted' : 'edited'}.`,
				});
				continue;
			}

			if (op.type === 'delete') {
				if (currentContent === null) {
					errors.push({
						operationIndex: i,
						path: normPath,
						code: 'file_not_found',
						message: `Target file does not exist for delete: "${normPath}"`,
					});
					continue;
				}
				virtualContents.set(normPath, null);
				continue;
			}

			// If inspector does not support readNote (minimal mock), fall back to headingExists for patch-section
			if (
				!this.inspector.readNote &&
				op.type === 'patch-section' &&
				currentContent !== null
			) {
				const hasHeading = await this.inspector.headingExists(
					normPath,
					op.heading,
				);
				if (!hasHeading) {
					errors.push({
						operationIndex: i,
						path: normPath,
						code: 'heading_not_found',
						message: `Heading "${op.heading}" not found in note "${normPath}"`,
					});
				}
				continue;
			}

			const applied = applyOperationToContent(currentContent, op);
			if (!applied.ok) {
				errors.push({
					operationIndex: i,
					path: normPath,
					code: applied.code,
					message: applied.message,
				});
				continue;
			}

			const guard = inspectContentGuardrails(
				normPath,
				currentContent,
				applied.content,
			);
			for (const err of guard.errors) {
				errors.push({ operationIndex: i, ...err });
			}
			for (const warn of guard.warnings) {
				warnings.push({ operationIndex: i, ...warn });
			}
			if (guard.errors.length > 0) {
				continue;
			}

			virtualContents.set(normPath, applied.content);
		}

		return {
			valid: errors.length === 0,
			errors,
			...(warnings.length > 0 ? { warnings } : {}),
		};
	}

	private async checkMove(
		newPath: string,
		normPath: string,
		isPresent: (normPath: string) => Promise<boolean>,
	): Promise<Omit<ValidationError, 'operationIndex'> | null> {
		if (typeof newPath !== 'string' || !newPath.trim()) {
			return { path: normPath, code: 'invalid_content', message: 'A move needs a new path.' };
		}
		if (!this.inspector.isPathWithinVault(newPath)) {
			return {
				path: newPath,
				code: 'path_traversal',
				message: `Path escapes vault boundary: "${newPath}"`,
			};
		}
		const newNorm = this.inspector.normalizePath(newPath);
		if (newNorm === normPath) {
			return {
				path: normPath,
				code: 'invalid_content',
				message: `"${normPath}" is already at that path.`,
			};
		}
		if (!(await isPresent(normPath))) {
			return {
				path: normPath,
				code: 'file_not_found',
				message: `Target file does not exist for move: "${normPath}"`,
			};
		}
		if (await isPresent(newNorm)) {
			return {
				path: newNorm,
				code: 'file_already_exists',
				message: `Cannot move to "${newNorm}": a file already exists there.`,
			};
		}
		return null;
	}
}
