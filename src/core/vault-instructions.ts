/**
 * Vault instructions: `agy` loads `AGENTS.md` / `GEMINI.md` from its working
 * directory (the vault) and rules from `.agents/rules/` at the start of every
 * conversation, so Antidian only helps the user find and edit them; it never
 * sends them itself, which would duplicate them.
 */

import { CUSTOMIZATION_ROOTS } from './workspace-customizations';

/** Root files `agy` reads as always-on rules, in the order Antidian opens them. */
export const VAULT_INSTRUCTION_FILES = ['AGENTS.md', 'GEMINI.md'] as const;

/** Folders at the vault root whose rules, skills, and settings `agy` reads. */
const AGENT_FOLDERS: readonly string[] = CUSTOMIZATION_ROOTS;

/**
 * Whether a vault path holds instructions the agent follows: an instruction file
 * at the root or in a folder, or anything in `.agents/`. The root ones are
 * matched in any case, since `agents.md` is the same file on most computers.
 */
export function isAgentInstructionPath(path: string): boolean {
	const segments = path
		.trim()
		.replace(/\\/g, '/')
		.split('/')
		.filter((s) => s.length > 0 && s !== '.');
	const name = segments[segments.length - 1];
	if (!name) return false;
	if (AGENT_FOLDERS.includes(segments[0]!.toLowerCase())) return true;
	const files: readonly string[] = VAULT_INSTRUCTION_FILES;
	return segments.length === 1
		? files.some((file) => file.toLowerCase() === name.toLowerCase())
		: files.includes(name);
}

/** `agy` cuts each rule file to this many bytes, on a line boundary. */
export const RULE_FILE_LIMIT_BYTES = 24_000;

export const VAULT_INSTRUCTIONS_TEMPLATE = `# Vault instructions

<!--
The agent reads this file at the start of every conversation in this vault.
Write how you want it to work here, for example:
- how the vault is organized and where new notes go
- naming, linking, and property conventions
- the language and tone of notes you write together
Keep it short: files over 24 KB are cut off.
-->
`;

/** The instructions file to open: the first one that exists, else a new `AGENTS.md`. */
export function pickInstructionFile(existing: readonly string[]): { path: string; exists: boolean } {
	const found = VAULT_INSTRUCTION_FILES.find((name) => existing.includes(name));
	return found ? { path: found, exists: true } : { path: VAULT_INSTRUCTION_FILES[0], exists: false };
}

/** What the settings row says about the vault's instruction files. */
export function describeInstructionFiles(files: readonly { path: string; bytes: number }[]): string {
	if (files.length === 0) {
		return 'No AGENTS.md or GEMINI.md at the vault root yet. Create one to tell the agent how to work in this vault.';
	}
	const parts = files.map((f) =>
		f.bytes > RULE_FILE_LIMIT_BYTES
			? `${f.path} is ${Math.ceil(f.bytes / 1000)} KB; only the first 24 KB is read`
			: `${f.path} is read at the start of every conversation`,
	);
	return `${parts.join('. ')}.`;
}

/**
 * Instruction files of the folders holding a note, outermost first, so inner
 * folders can refine outer ones. `agy` reads them only from its working
 * directory (the vault root) and its parents, never from folders inside it.
 * The vault root is left out: `agy` loads that one itself.
 */
export function folderInstructionCandidates(notePath: string): string[] {
	const parts = notePath.split('/').filter(Boolean);
	parts.pop();
	const out: string[] = [];
	for (let i = 1; i <= parts.length; i++) {
		const folder = parts.slice(0, i).join('/');
		if (folder.startsWith('.')) continue;
		for (const name of VAULT_INSTRUCTION_FILES) out.push(`${folder}/${name}`);
	}
	return out;
}

/** Cuts a rule file to the size `agy` reads, on a line boundary, as `agy` does. */
export function truncateRuleFile(content: string): string {
	if (content.length <= RULE_FILE_LIMIT_BYTES) return content;
	const cut = content.slice(0, RULE_FILE_LIMIT_BYTES);
	const lastBreak = cut.lastIndexOf('\n');
	return `${lastBreak > 0 ? cut.slice(0, lastBreak) : cut}\n…(cut off at 24 KB)`;
}
