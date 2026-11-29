import { App, Notice, TFile } from 'obsidian';
import {
	VAULT_INSTRUCTIONS_TEMPLATE,
	VAULT_INSTRUCTION_FILES,
	pickInstructionFile,
} from '../core/vault-instructions';

/** The vault's root instruction files that exist, with their sizes. */
export function findInstructionFiles(app: App): TFile[] {
	return VAULT_INSTRUCTION_FILES.map((name) => app.vault.getFileByPath(name)).filter(
		(file): file is TFile => file !== null,
	);
}

/** Opens the vault's AGENTS.md (or GEMINI.md), creating AGENTS.md from a template if neither exists. */
export async function openVaultInstructions(app: App): Promise<void> {
	const target = pickInstructionFile(findInstructionFiles(app).map((f) => f.path));
	try {
		const file = target.exists
			? app.vault.getFileByPath(target.path)
			: await app.vault.create(target.path, VAULT_INSTRUCTIONS_TEMPLATE);
		if (file) await app.workspace.getLeaf('tab').openFile(file);
	} catch (err) {
		new Notice(`Could not open ${target.path}: ${err instanceof Error ? err.message : String(err)}`);
	}
}
