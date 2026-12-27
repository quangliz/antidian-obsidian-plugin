import { promises as fsp } from 'fs';
import * as path from 'path';
import {
	type CustomizationFile,
	type CustomizationReader,
	findExecutableCustomizations,
} from '../core/workspace-customizations';

/**
 * Finds the hook, plugin, and MCP files the Antigravity CLI would load, with
 * the same file access the CLI has (Node only, no Obsidian import).
 *
 * Obsidian's vault adapter cannot do this. It rewrites names (a no-break space
 * becomes a space, letters are composed), so a plugin folder with such a name
 * looks missing, and it does not reach outside the vault, while the CLI also
 * reads the folders of the Git repository the vault is in.
 */

const isMissing = (error: unknown): boolean => {
	const code = (error as { code?: string } | null)?.code;
	return code === 'ENOENT' || code === 'ENOTDIR';
};

/** Whether something is there. What cannot be checked counts, so the user is asked. */
async function exists(target: string): Promise<boolean> {
	try {
		await fsp.stat(target);
		return true;
	} catch (error) {
		return !isMissing(error);
	}
}

/** Reads `folder` by the exact names on disk. */
export function folderCustomizationReader(folder: string): CustomizationReader {
	const at = (relative: string): string => path.join(folder, relative);
	return {
		exists: (relative) => exists(at(relative)),
		listFolders: async (relative) =>
			(await fsp.readdir(at(relative), { withFileTypes: true }))
				// A link can point to a folder.
				.filter((entry) => !entry.isFile())
				.map((entry) => `${relative}/${entry.name}`),
		read: (relative) => fsp.readFile(at(relative), 'utf8'),
	};
}

/**
 * The folders the CLI may load customizations from when it runs in `vault`:
 * the vault, and every folder above it up to the outermost one with a `.git`.
 * Which of several nested repositories the CLI settles on is up to the CLI, so
 * all of them count: asking about one too many is better than missing one.
 */
export async function customizationFolders(vault: string): Promise<string[]> {
	const folders = new Set([vault]);
	const starts = [path.resolve(vault)];
	try {
		// The CLI may see the vault through its real path rather than a link to it.
		const real = await fsp.realpath(vault);
		if (real !== starts[0]) starts.push(real);
	} catch {
		// The given path is all there is to go by.
	}
	for (const start of starts) {
		let above: string[] = [];
		for (let at = path.dirname(start), from = start; at !== from; from = at, at = path.dirname(at)) {
			above.push(at);
			if (!(await exists(path.join(at, '.git')))) continue;
			for (const folder of above) folders.add(folder);
			above = [];
		}
	}
	return [...folders];
}

/** Every executable customization for `vault`: vault-relative paths, and absolute ones outside it. */
export async function findWorkspaceCustomizations(vault: string): Promise<CustomizationFile[]> {
	const found: CustomizationFile[] = [];
	for (const folder of await customizationFolders(vault)) {
		const files = await findExecutableCustomizations(folderCustomizationReader(folder));
		for (const file of files) {
			found.push(folder === vault ? file : { ...file, path: path.join(folder, file.path) });
		}
	}
	return found;
}
