export interface BlockReplaceEdit {
	oldText: string;
	newText: string;
}

export type ChangeOperation = (
	| {
			type: 'create';
			path: string;
			content: string;
			baseMtime?: number;
	  }
	| {
			type: 'patch-section';
			path: string;
			heading: string;
			content: string;
			baseMtime?: number;
	  }
	| {
			type: 'edit';
			path: string;
			content: string;
			baseMtime?: number;
	  }
	| {
			type: 'replace-block';
			path: string;
			oldText?: string;
			newText?: string;
			edits?: BlockReplaceEdit[];
			baseMtime?: number;
	  }
	| {
			type: 'append';
			path: string;
			content: string;
			heading?: string;
			baseMtime?: number;
	  }
	| {
			type: 'update-frontmatter';
			path: string;
			set?: Record<string, unknown>;
			remove?: string[];
			baseMtime?: number;
	  }
	| {
			/** Move or rename a file; Obsidian updates links to it per the user's settings. */
			type: 'move';
			path: string;
			newPath: string;
			baseMtime?: number;
	  }
	| {
			/** Move a text file to the trash (per the user's Obsidian trash setting). */
			type: 'delete';
			path: string;
			baseMtime?: number;
	  }
) & {
	/** Assigned by ChangeStagingManager.stage; identifies the op across UI and review. */
	id?: string;
};

export type ChangeOperationType = ChangeOperation['type'];

export interface ChangeSet {
	id: string;
	operations: ChangeOperation[];
	createdAt: number;
	status: 'staged' | 'applied' | 'rejected' | 'rolled_back';
}

export type ValidationErrorCode =
	| 'path_traversal'
	| 'file_already_exists'
	| 'file_not_found'
	| 'heading_not_found'
	| 'operation_conflict'
	| 'stale_base'
	| 'invalid_content'
	| 'target_not_found'
	| 'ambiguous_match'
	| 'binary_file';

export interface ValidationError {
	operationIndex: number;
	path: string;
	code: ValidationErrorCode;
	message: string;
}

export type ValidationWarningCode = 'dropped_block_ids' | 'unclosed_code_fence';

export interface ValidationWarning {
	operationIndex: number;
	path: string;
	code: ValidationWarningCode;
	message: string;
}

export interface ValidationResult {
	valid: boolean;
	errors: ValidationError[];
	/** Non-blocking structural warnings surfaced to the model in tool output. */
	warnings?: ValidationWarning[];
}

export type DiffLineType = 'context' | 'added' | 'removed';

export interface DiffLine {
	type: DiffLineType;
	content: string;
	oldLineNumber?: number;
	newLineNumber?: number;
}

export interface DiffHunk {
	header?: string;
	lines: DiffLine[];
}

export interface FileDiff {
	path: string;
	operationType: ChangeOperationType;
	heading?: string;
	oldContent: string;
	newContent: string;
	hunks: DiffHunk[];
	additions: number;
	deletions: number;
	/**
	 * 1-based line in the before-file where `oldContent` starts. Set for
	 * snippet diffs (single-edit `replace-block`, `patch-section`), whose hunk line numbers
	 * count from the snippet; omitted (= 1) for full-file diffs (including multi-hunk `replace-block`).
	 */
	oldStartLine?: number;
	/** `move`: where the file goes. */
	newPath?: string;
	/** `move` / `delete`: how many notes link to the file. */
	linkingNotes?: number;
}

export interface ChangeSetDiff {
	changeSetId: string;
	files: FileDiff[];
	totalAdditions: number;
	totalDeletions: number;
}

export interface AppliedOperation {
	operation: ChangeOperation;
	appliedAt: number;
	previousContent?: string;
}

export interface AppliedChangeSet {
	id: string;
	appliedAt: number;
	operations: AppliedOperation[];
}

export interface DiffSummary {
	added: number;
	removed: number;
}

export interface FileSnapshot {
	path: string;
	content?: string;
	existed: boolean;
	/** Deterministic hash of file content right after the change was applied. */
	afterHash?: string;
	/** Whether the file existed right after the change was applied (`false` for delete or undone create). */
	afterExisted?: boolean;
}

/** A file moved by the change set; rollback moves it back before restoring `files`. */
export interface MoveSnapshot {
	from: string;
	to: string;
	/** Deterministic post-move content hashes keyed by vault path (e.g., link-rewritten notes). */
	afterHashes?: Record<string, string>;
}

export interface ChangeSetSnapshot {
	changeSetId: string;
	createdAt: number;
	files: FileSnapshot[];
	moves?: MoveSnapshot[];
}

export type RollbackConflictReason =
	| 'modified'
	| 'deleted'
	| 'recreated'
	| 'move_target_missing'
	| 'move_origin_occupied';

export interface RollbackConflict {
	path: string;
	reason: RollbackConflictReason;
	message: string;
}

export interface RollbackCheckResult {
	canRollback: boolean;
	conflicts: RollbackConflict[];
}

export interface RollbackOptions {
	force?: boolean;
}

export interface RollbackResult {
	success: boolean;
	/** False when blocked by conflicts (without `force: true`) or when restoration failed. */
	rolledBack?: boolean;
	restoredCount: number;
	errors: string[];
	conflicts?: RollbackConflict[];
}

export interface CurrentFileState {
	exists: boolean;
	/** Present for existing text files; omitted when missing or binary. */
	content?: string;
}

export interface MutationService {
	apply(changeSet: ChangeSet): Promise<AppliedChangeSet>;
	captureSnapshot(changeSet: ChangeSet): Promise<ChangeSetSnapshot>;
	rollback(snapshot: ChangeSetSnapshot): Promise<RollbackResult>;
	/** Reads a file's current existence and text content for conflict checks and redo snapshots. */
	readCurrentFile?(path: string): Promise<CurrentFileState>;
}
