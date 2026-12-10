import { hashContent } from '../transactions/history';
import { isMap, isScalar, parseDocument, Scalar } from 'yaml';

export const AGENT_SKILLS_ROOT = '.agents/skills';
export const SKILL_FILENAME = 'SKILL.md';

const MAX_NAME_LENGTH = 64;
const MAX_DESCRIPTION_LENGTH = 1024;
const PORTABLE_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const WINDOWS_DEVICE_NAME_PATTERN = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/;
const YAML_RESERVED_WORDS = new Set(['true', 'false', 'null', 'yes', 'no', 'on', 'off']);
const FRONTMATTER_PATTERN =
	/^\uFEFF?---\r?\n((?:[^\n]*\n)*?)---[ \t]*(?:\r?\n|$)([\s\S]*)$/;

export interface VaultSkillInput {
	name: string;
	description: string;
	instructions: string;
}

export interface VaultSkillDocument extends VaultSkillInput {
	path: string;
	directoryPath: string;
	revision: string;
	frontmatterSource: string;
}

export interface VaultSkillDiagnostic {
	folderName: string;
	directoryPath: string;
	message: string;
	repairDraft?: {
		name: string;
		description: string;
		instructions: string;
		revision: string;
	};
}

export interface VaultSkillListResult {
	skills: VaultSkillDocument[];
	diagnostics: VaultSkillDiagnostic[];
}

export interface SkillStoragePort {
	exists(path: string, caseSensitive?: boolean): Promise<boolean>;
	listSubfolders(root: string): Promise<string[]>;
	readFile(path: string): Promise<string | null>;
	writeFile(path: string, content: string): Promise<void>;
	mkdir(path: string): Promise<void>;
	renameFolder(fromPath: string, toPath: string): Promise<void>;
	trashFolder(path: string): Promise<void>;
}

export class VaultSkillValidationError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'VaultSkillValidationError';
	}
}

export class VaultSkillCollisionError extends Error {
	constructor(name: string) {
		super(`A skill named "${name}" already exists.`);
		this.name = 'VaultSkillCollisionError';
	}
}

export class VaultSkillRevisionError extends Error {
	constructor(name: string) {
		super(`Skill "${name}" changed on disk since it was loaded. Refresh and try again.`);
		this.name = 'VaultSkillRevisionError';
	}
}

export function validateSkillName(name: string): string | null {
	if (!name) return 'Skill name is required.';
	if (name.length > MAX_NAME_LENGTH) {
		return `Skill name must be ${MAX_NAME_LENGTH} characters or fewer.`;
	}
	if (!PORTABLE_NAME_PATTERN.test(name)) {
		return 'Use lowercase letters or numbers separated by single hyphens (e.g. weekly-review).';
	}
	if (WINDOWS_DEVICE_NAME_PATTERN.test(name)) {
		return 'Skill name cannot be a Windows reserved device name.';
	}
	if (YAML_RESERVED_WORDS.has(name)) {
		return 'Skill name cannot be a YAML reserved word.';
	}
	return null;
}

export function validateSkillInput(input: VaultSkillInput): void {
	const nameErr = validateSkillName(input.name);
	if (nameErr) throw new VaultSkillValidationError(nameErr);

	const desc = input.description.trim();
	if (!desc) throw new VaultSkillValidationError('Skill description is required.');
	if (input.description.replace(/\r\n/g, '\n').length > MAX_DESCRIPTION_LENGTH) {
		throw new VaultSkillValidationError(
			`Skill description must be ${MAX_DESCRIPTION_LENGTH} characters or fewer.`,
		);
	}
	if (!input.instructions.trim()) {
		throw new VaultSkillValidationError('Skill instructions are required.');
	}
}

export function normalizeSkillInstructions(content: string): string {
	const normalized = content.replace(/\r\n/g, '\n');
	return normalized.trim()
		? normalized.replace(/^(?:[ \t]*\n)+|(?:\n[ \t]*)+$/g, '')
		: '';
}

/** A skill's revision: changes whenever its SKILL.md does (the same hash as undo history). */
function digest(content: string): string {
	return hashContent(content);
}

// Existing folders can be non-slugs (e.g. mixed case), but must be a single
// portable filesystem segment before any adapter call or path normalization.
function isSafeFolderSegment(name: string): boolean {
	return name.length > 0 && name === name.trim() &&
		!/[\\/<>:"|?*]/.test(name) &&
		!/[. ]$/.test(name) &&
		!Array.from(name).some((char) => char.charCodeAt(0) < 32) &&
		!WINDOWS_DEVICE_NAME_PATTERN.test((name.split('.')[0] ?? '').toLowerCase());
}

function assertSafeFolderSegment(name: string): void {
	if (!isSafeFolderSegment(name)) {
		throw new VaultSkillValidationError('Skill folder name must be a single safe path segment.');
	}
}

function parseFrontmatter(source: string) {
	const doc = parseDocument(source);
	const firstError = doc.errors[0];
	if (firstError) {
		throw new VaultSkillValidationError(`Invalid SKILL.md YAML: ${firstError.message}`);
	}
	if (doc.contents !== null && !isMap(doc.contents)) {
		throw new VaultSkillValidationError('SKILL.md frontmatter must be a YAML mapping.');
	}
	return doc;
}

function readStringField(doc: ReturnType<typeof parseFrontmatter>, key: string): string | undefined {
	const value = doc.get(key, true);
	return isScalar(value) && typeof value.value === 'string' ? value.value : undefined;
}

function setStringField(doc: ReturnType<typeof parseFrontmatter>, key: string, value: string): void {
	const existing = doc.get(key, true);
	const node = isScalar(existing) ? existing : new Scalar(value);
	node.value = value;
	// Let the serializer quote plain string values when needed, and keep line breaks as data.
	node.type = value.includes('\n') ? Scalar.BLOCK_LITERAL : undefined;
	if (node !== existing) doc.set(key, node);
}

export function parseSkillMarkdown(
	raw: string,
	folderName: string,
	root: string = AGENT_SKILLS_ROOT,
): VaultSkillDocument {
	assertSafeFolderSegment(folderName);
	const match = raw.match(FRONTMATTER_PATTERN);
	if (!match) {
		throw new VaultSkillValidationError('SKILL.md must start with YAML frontmatter.');
	}
	const frontmatterSource = match[1] ?? '';
	const parsed = parseFrontmatter(frontmatterSource);
	const name = readStringField(parsed, 'name');
	const description = readStringField(parsed, 'description');
	if (!name) {
		throw new VaultSkillValidationError('SKILL.md frontmatter requires a "name" field.');
	}
	if (name !== folderName) {
		throw new VaultSkillValidationError(
			`Frontmatter name "${name}" must match folder "${folderName}".`,
		);
	}
	if (!description?.trim()) {
		throw new VaultSkillValidationError('SKILL.md frontmatter requires a "description" field.');
	}

	const doc: VaultSkillDocument = {
		name,
		description,
		instructions: normalizeSkillInstructions(match[2] ?? ''),
		path: `${root}/${folderName}/${SKILL_FILENAME}`,
		directoryPath: `${root}/${folderName}`,
		revision: digest(raw),
		frontmatterSource,
	};
	validateSkillInput(doc);
	return doc;
}

export function buildSkillRepairDraft(
	raw: string,
	folderName: string,
): {
	name: string;
	description: string;
	instructions: string;
	revision: string;
} {
	const match = raw.match(FRONTMATTER_PATTERN);
	if (!match) {
		return {
			name: validateSkillName(folderName.toLowerCase()) === null ? folderName.toLowerCase() : '',
			description: '',
			instructions: normalizeSkillInstructions(raw),
			revision: digest(raw),
		};
	}
	const parsed = parseFrontmatter(match[1] ?? '');
	const originalName = readStringField(parsed, 'name') ?? folderName;
	const candidates = [folderName.toLowerCase(), originalName.toLowerCase()];
	return {
		name: candidates.find((candidate) => validateSkillName(candidate) === null) ?? '',
		description: readStringField(parsed, 'description') ?? '',
		instructions: normalizeSkillInstructions(match[2] ?? ''),
		revision: digest(raw),
	};
}

export function serializeSkillMarkdown(input: VaultSkillInput, frontmatterSource = ''): string {
	validateSkillInput(input);
	const doc = parseFrontmatter(frontmatterSource);
	setStringField(doc, 'name', input.name);
	setStringField(doc, 'description', input.description.replace(/\r\n/g, '\n'));
	if (isMap(doc.contents)) doc.contents.flow = false;
	const body = normalizeSkillInstructions(input.instructions);
	return `---\n${doc.toString({ lineWidth: 0 })}---\n${body}\n`;
}

export class VaultSkillStore {
	private readonly storage: SkillStoragePort;
	private readonly root: string;

	private skillDirectory(folderName: string): string {
		assertSafeFolderSegment(folderName);
		return `${this.root}/${folderName}`;
	}

	constructor(storage: SkillStoragePort, root: string = AGENT_SKILLS_ROOT) {
		this.storage = storage;
		this.root = root;
	}

	async list(): Promise<VaultSkillListResult> {
		if (!(await this.storage.exists(this.root))) {
			return { skills: [], diagnostics: [] };
		}
		const folders = (await this.storage.listSubfolders(this.root)).sort((a, b) =>
			a.localeCompare(b),
		);
		const skills: VaultSkillDocument[] = [];
		const diagnostics: VaultSkillDiagnostic[] = [];

		for (const folderName of folders) {
			if (!isSafeFolderSegment(folderName)) {
				diagnostics.push({
					folderName,
					directoryPath: this.root,
					message: 'Unsafe folder name. Rename it manually before managing this skill.',
				});
				continue;
			}
			const dirPath = this.skillDirectory(folderName);
			const filePath = `${dirPath}/${SKILL_FILENAME}`;
			const raw = await this.storage.readFile(filePath);
			if (raw === null) {
				diagnostics.push({
					folderName,
					directoryPath: dirPath,
					message: `Missing ${SKILL_FILENAME}`,
					repairDraft: {
						name: validateSkillName(folderName.toLowerCase()) === null ? folderName.toLowerCase() : '',
						description: '',
						instructions: '',
						revision: digest(''),
					},
				});
				continue;
			}
			try {
				skills.push(parseSkillMarkdown(raw, folderName, this.root));
			} catch (err) {
				diagnostics.push({
					folderName,
					directoryPath: dirPath,
					message: err instanceof Error ? err.message : String(err),
					repairDraft: this.tryBuildRepairDraft(raw, folderName),
				});
			}
		}

		return { skills, diagnostics };
	}

	private tryBuildRepairDraft(raw: string, folderName: string): VaultSkillDiagnostic['repairDraft'] {
		try {
			return buildSkillRepairDraft(raw, folderName);
		} catch (error) {
			// Invalid YAML must be corrected in the source; do not discard its metadata.
			if (error instanceof VaultSkillValidationError) return undefined;
			throw error;
		}
	}

	async create(input: VaultSkillInput): Promise<VaultSkillDocument> {
		validateSkillInput(input);
		const dirPath = this.skillDirectory(input.name);
		if (await this.storage.exists(dirPath)) {
			throw new VaultSkillCollisionError(input.name);
		}
		const content = serializeSkillMarkdown(input);
		const document = parseSkillMarkdown(content, input.name, this.root);
		await this.storage.mkdir(this.root);
		await this.storage.mkdir(dirPath);
		await this.storage.writeFile(`${dirPath}/${SKILL_FILENAME}`, content);
		return document;
	}

	async update(
		previousName: string,
		expectedRevision: string,
		input: VaultSkillInput,
	): Promise<VaultSkillDocument> {
		validateSkillInput(input);
		const prevDir = this.skillDirectory(previousName);
		const prevFile = `${prevDir}/${SKILL_FILENAME}`;
		const raw = await this.storage.readFile(prevFile);
		if (raw === null || digest(raw) !== expectedRevision) {
			throw new VaultSkillRevisionError(previousName);
		}
		const existing = parseSkillMarkdown(raw, previousName, this.root);
		const nextContent = serializeSkillMarkdown(input, existing.frontmatterSource);
		const document = parseSkillMarkdown(nextContent, input.name, this.root);

		await this.writeOrRenameSkillDir(previousName, input.name, nextContent, raw);

		return document;
	}

	async repair(
		folderName: string,
		expectedRevision: string,
		input: VaultSkillInput,
	): Promise<VaultSkillDocument> {
		validateSkillInput(input);
		const prevDir = this.skillDirectory(folderName);
		if (!(await this.storage.exists(prevDir, true))) throw new VaultSkillRevisionError(folderName);
		const prevFile = `${prevDir}/${SKILL_FILENAME}`;
		const raw = await this.storage.readFile(prevFile);
		const currentRev = digest(raw ?? '');
		if (currentRev !== expectedRevision) {
			throw new VaultSkillRevisionError(folderName);
		}
		const yaml = raw?.match(FRONTMATTER_PATTERN)?.[1] ?? '';
		const nextContent = serializeSkillMarkdown(input, yaml);
		const document = parseSkillMarkdown(nextContent, input.name, this.root);
		await this.writeOrRenameSkillDir(folderName, input.name, nextContent, raw);
		return document;
	}

	private async renameSkillFolder(previousName: string, nextName: string): Promise<void> {
		const previous = this.skillDirectory(previousName);
		const next = this.skillDirectory(nextName);
		const caseOnly = previousName.toLowerCase() === nextName.toLowerCase();
		if (await this.storage.exists(next, caseOnly)) {
			throw new VaultSkillCollisionError(nextName);
		}
		if (!caseOnly) {
			await this.storage.renameFolder(previous, next);
			return;
		}
		// Move through a distinct sibling so case-insensitive filesystems update the actual name.
		const temporary = this.skillDirectory(`.antidian-rename-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`);
		if (await this.storage.exists(temporary)) throw new VaultSkillCollisionError(temporary);
		await this.storage.renameFolder(previous, temporary);
		try {
			if (await this.storage.exists(next)) throw new VaultSkillCollisionError(nextName);
			await this.storage.renameFolder(temporary, next);
		} catch (error) {
			try {
				if (await this.storage.exists(previous)) throw new VaultSkillCollisionError(previousName);
				await this.storage.renameFolder(temporary, previous);
			} catch (rollbackError) {
				throw new Error(`Could not finish or roll back the rename. Check "${temporary}" for the original folder. Save error: ${String(error)}. Rollback error: ${String(rollbackError)}`);
			}
			throw error;
		}
	}

	private async writeOrRenameSkillDir(
		previousName: string,
		nextName: string,
		nextContent: string,
		previousContent: string | null,
	): Promise<void> {
		const previous = this.skillDirectory(previousName);
		const next = this.skillDirectory(nextName);
		const renamed = previousName !== nextName;
		if (renamed) await this.renameSkillFolder(previousName, nextName);
		try {
			await this.storage.writeFile(`${next}/${SKILL_FILENAME}`, nextContent);
		} catch (error) {
			if (renamed) {
				try {
					await this.renameSkillFolder(nextName, previousName);
					// Some adapters may have written part of the file before rejecting.
					const originalPath = `${previous}/${SKILL_FILENAME}`;
					if (previousContent !== null && await this.storage.readFile(originalPath) !== previousContent) {
						await this.storage.writeFile(originalPath, previousContent);
					}
				} catch (rollbackError) {
					throw new Error(`Could not safely roll back the save. Check "${previous}" and "${next}". Save error: ${String(error)}. Rollback error: ${String(rollbackError)}`);
				}
			}
			throw error;
		}
	}

	async trash(folderName: string, expectedRevision: string): Promise<void> {
		const dirPath = this.skillDirectory(folderName);
		if (!(await this.storage.exists(dirPath, true))) throw new VaultSkillRevisionError(folderName);
		const raw = await this.storage.readFile(`${dirPath}/${SKILL_FILENAME}`);
		if (digest(raw ?? '') !== expectedRevision) {
			throw new VaultSkillRevisionError(folderName);
		}
		await this.storage.trashFolder(dirPath);
	}
}
