/**
 * Vault instructions: `agy` loads `AGENTS.md` / `GEMINI.md` from its working
 * directory (the vault) and rules from `.agents/rules/` at the start of every
 * conversation, so Antidian only helps the user find and edit them; it never
 * sends them itself, which would duplicate them.
 */

/** Root files `agy` reads as always-on rules, in the order Antidian opens them. */
export const VAULT_INSTRUCTION_FILES = ['AGENTS.md', 'GEMINI.md'] as const;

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
