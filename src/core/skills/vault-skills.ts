import { createHash } from 'crypto';

export const AGENT_SKILLS_ROOT = '.agents/skills';
export const SKILL_FILENAME = 'SKILL.md';

const MAX_NAME_LENGTH = 64;
const MAX_DESCRIPTION_LENGTH = 1024;
const PORTABLE_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const WINDOWS_DEVICE_NAME_PATTERN = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/;
const YAML_RESERVED_WORDS = new Set(['true', 'false', 'null', 'yes', 'no', 'on', 'off']);
const FRONTMATTER_PATTERN =
	/^\uFEFF?---\r?\n([\s\S]*?)(?:\r?\n|(?<=\r?\n))---[ \t]*(?:\r?\n|$)([\s\S]*)$/;

export interface VaultSkillInput {
	name: string;
	description: string;
	instructions: string;
}

export interface VaultSkillDocument extends VaultSkillInput {
	path: string;
	directoryPath: string;
	revision: string;
	extraFrontmatterLines: string[];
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
	exists(path: string): Promise<boolean>;
	listSubfolders(root: string): Promise<string[]>;
	readFile(path: string): Promise<string | null>;
	writeFile(path: string, content: string): Promise<void>;
	mkdir(path: string): Promise<void>;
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
	if (desc.length > MAX_DESCRIPTION_LENGTH) {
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

function digest(content: string): string {
	return createHash('sha256').update(content, 'utf8').digest('hex');
}

function unquoteYamlScalar(raw: string): string {
	const trimmed = raw.trim();
	if (trimmed.length >= 2) {
		if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
			try {
				const parsed: unknown = JSON.parse(trimmed);
				if (typeof parsed === 'string') return parsed;
			} catch {
				return trimmed.slice(1, -1);
			}
		}
		if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
			return trimmed.slice(1, -1).replace(/''/g, "'");
		}
	}
	return trimmed;
}

function formatYamlScalar(value: string): string {
	if (value.includes('\n')) {
		const indented = value
			.split('\n')
			.map((line) => `  ${line}`)
			.join('\n');
		return `|-\n${indented}`;
	}
	if (
		value === '' ||
		/^[\s"'{[\]*&!|>%@`#?-]/.test(value) ||
		/[:#]|\s$/.test(value) ||
		YAML_RESERVED_WORDS.has(value.toLowerCase()) ||
		/^-?\d+(?:\.\d+)?$/.test(value)
	) {
		return JSON.stringify(value);
	}
	return value;
}

interface ParsedFrontmatterBlocks {
	name?: string;
	description?: string;
	extraLines: string[];
}

function parseSkillFrontmatterLines(yamlSource: string): ParsedFrontmatterBlocks {
	const lines = yamlSource.replace(/\r\n/g, '\n').split('\n');
	let name: string | undefined;
	let description: string | undefined;
	const extraLines: string[] = [];

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i] ?? '';
		const topMatch = line.match(/^([A-Za-z0-9_-]+):(?:\s*(.*))?$/);
		if (!topMatch) {
			if (line.trim()) extraLines.push(line);
			continue;
		}
		const key = topMatch[1]!;
		const rest = topMatch[2] ?? '';
		const blockLines: string[] = [line];

		// Consume indented continuation lines (multiline scalars, lists, nested objects)
		while (i + 1 < lines.length && /^(?:\s+|$)/.test(lines[i + 1] ?? '') && (lines[i + 1] ?? '').trim() !== '') {
			i++;
			blockLines.push(lines[i]!);
		}

		if (key === 'name' || key === 'description') {
			let value = '';
			if (/^[|>][+-]?$/.test(rest.trim()) && blockLines.length > 1) {
				const bodyLines = blockLines.slice(1);
				const minIndent = Math.min(
					...bodyLines.map((l) => l.match(/^\s*/)?.[0].length ?? 0),
				);
				value = bodyLines.map((l) => l.slice(minIndent)).join('\n');
			} else {
				value = unquoteYamlScalar(rest);
			}
			if (key === 'name') name = value;
			else description = value;
		} else {
			extraLines.push(...blockLines);
		}
	}

	return { name, description, extraLines };
}

export function parseSkillMarkdown(
	raw: string,
	folderName: string,
	root: string = AGENT_SKILLS_ROOT,
): VaultSkillDocument {
	const match = raw.match(FRONTMATTER_PATTERN);
	if (!match) {
		throw new VaultSkillValidationError('SKILL.md must start with YAML frontmatter.');
	}
	const parsed = parseSkillFrontmatterLines(match[1] ?? '');
	if (!parsed.name) {
		throw new VaultSkillValidationError('SKILL.md frontmatter requires a "name" field.');
	}
	if (parsed.name !== folderName) {
		throw new VaultSkillValidationError(
			`Frontmatter name "${parsed.name}" must match folder "${folderName}".`,
		);
	}
	if (!parsed.description?.trim()) {
		throw new VaultSkillValidationError('SKILL.md frontmatter requires a "description" field.');
	}

	const doc: VaultSkillDocument = {
		name: parsed.name,
		description: parsed.description.trim(),
		instructions: normalizeSkillInstructions(match[2] ?? ''),
		path: `${root}/${folderName}/${SKILL_FILENAME}`,
		directoryPath: `${root}/${folderName}`,
		revision: digest(raw),
		extraFrontmatterLines: parsed.extraLines,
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
			name: validateSkillName(folderName) === null ? folderName : '',
			description: '',
			instructions: normalizeSkillInstructions(raw),
			revision: digest(raw),
		};
	}
	const parsed = parseSkillFrontmatterLines(match[1] ?? '');
	return {
		name: parsed.name || (validateSkillName(folderName) === null ? folderName : ''),
		description: parsed.description?.trim() ?? '',
		instructions: normalizeSkillInstructions(match[2] ?? ''),
		revision: digest(raw),
	};
}

export function serializeSkillMarkdown(
	input: VaultSkillInput,
	extraFrontmatterLines: readonly string[] = [],
): string {
	validateSkillInput(input);
	const normalizedDesc = input.description.trim();
	const normalizedBody = normalizeSkillInstructions(input.instructions);
	const fmLines = [
		...extraFrontmatterLines.filter((l) => l.trim().length > 0),
		`name: ${formatYamlScalar(input.name)}`,
		`description: ${formatYamlScalar(normalizedDesc)}`,
	];
	return `---\n${fmLines.join('\n')}\n---\n${normalizedBody}\n`;
}

export class VaultSkillStore {
	private readonly storage: SkillStoragePort;
	private readonly root: string;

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
			const dirPath = `${this.root}/${folderName}`;
			const filePath = `${dirPath}/${SKILL_FILENAME}`;
			const raw = await this.storage.readFile(filePath);
			if (raw === null) {
				diagnostics.push({
					folderName,
					directoryPath: dirPath,
					message: `Missing ${SKILL_FILENAME}`,
					repairDraft: {
						name: validateSkillName(folderName) === null ? folderName : '',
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
					repairDraft: buildSkillRepairDraft(raw, folderName),
				});
			}
		}

		return { skills, diagnostics };
	}

	async create(input: VaultSkillInput): Promise<VaultSkillDocument> {
		validateSkillInput(input);
		const dirPath = `${this.root}/${input.name}`;
		if (await this.storage.exists(dirPath)) {
			throw new VaultSkillCollisionError(input.name);
		}
		await this.storage.mkdir(this.root);
		await this.storage.mkdir(dirPath);
		const content = serializeSkillMarkdown(input);
		await this.storage.writeFile(`${dirPath}/${SKILL_FILENAME}`, content);
		return parseSkillMarkdown(content, input.name, this.root);
	}

	async update(
		previousName: string,
		expectedRevision: string,
		input: VaultSkillInput,
	): Promise<VaultSkillDocument> {
		validateSkillInput(input);
		const prevDir = `${this.root}/${previousName}`;
		const prevFile = `${prevDir}/${SKILL_FILENAME}`;
		const raw = await this.storage.readFile(prevFile);
		if (raw === null || digest(raw) !== expectedRevision) {
			throw new VaultSkillRevisionError(previousName);
		}
		const existing = parseSkillMarkdown(raw, previousName, this.root);
		const nextContent = serializeSkillMarkdown(input, existing.extraFrontmatterLines);

		if (input.name !== previousName) {
			const nextDir = `${this.root}/${input.name}`;
			if (await this.storage.exists(nextDir)) {
				throw new VaultSkillCollisionError(input.name);
			}
			await this.storage.mkdir(nextDir);
			await this.storage.writeFile(`${nextDir}/${SKILL_FILENAME}`, nextContent);
			await this.storage.trashFolder(prevDir);
		} else {
			await this.storage.writeFile(prevFile, nextContent);
		}

		return parseSkillMarkdown(nextContent, input.name, this.root);
	}

	async repair(
		folderName: string,
		expectedRevision: string,
		input: VaultSkillInput,
	): Promise<VaultSkillDocument> {
		validateSkillInput(input);
		const prevDir = `${this.root}/${folderName}`;
		const prevFile = `${prevDir}/${SKILL_FILENAME}`;
		const raw = await this.storage.readFile(prevFile);
		const currentRev = digest(raw ?? '');
		if (currentRev !== expectedRevision) {
			throw new VaultSkillRevisionError(folderName);
		}
		const extraLines = raw
			? parseSkillFrontmatterLines(raw.match(FRONTMATTER_PATTERN)?.[1] ?? '').extraLines
			: [];
		const nextContent = serializeSkillMarkdown(input, extraLines);

		if (input.name !== folderName) {
			const nextDir = `${this.root}/${input.name}`;
			if (await this.storage.exists(nextDir)) {
				throw new VaultSkillCollisionError(input.name);
			}
			await this.storage.mkdir(nextDir);
			await this.storage.writeFile(`${nextDir}/${SKILL_FILENAME}`, nextContent);
			await this.storage.trashFolder(prevDir);
		} else {
			await this.storage.writeFile(prevFile, nextContent);
		}
		return parseSkillMarkdown(nextContent, input.name, this.root);
	}

	async trash(folderName: string, expectedRevision: string): Promise<void> {
		const dirPath = `${this.root}/${folderName}`;
		const raw = await this.storage.readFile(`${dirPath}/${SKILL_FILENAME}`);
		if (digest(raw ?? '') !== expectedRevision) {
			throw new VaultSkillRevisionError(folderName);
		}
		await this.storage.trashFolder(dirPath);
	}
}
