/**
 * Executable workspace customizations: `agy` loads lifecycle hooks and agent
 * plugins from `.agents/` (and its spelling variants) in its working
 * directory, which for Antidian is the vault. Hooks run shell commands and
 * plugins can start MCP servers as local processes, with no prompt from
 * `agy` and outside Antidian's tool permissions. A vault someone else made or
 * synced could carry them, so Antidian lists them and asks before a session
 * starts.
 */

import { hashContent } from './transactions/history';

/** Customization roots `agy` discovers in its working directory. */
export const CUSTOMIZATION_ROOTS = ['.agents', '.agent', '_agents', '_agent'] as const;

/** Files at a customization root that run commands or point to code that does. */
export const ROOT_EXECUTABLE_FILES = ['hooks.json', 'plugins.json', 'mcp_config.json'] as const;

/** Files in a `plugins/<name>/` folder that run commands. */
export const PLUGIN_EXECUTABLE_FILES = ['hooks.json', 'mcp_config.json', 'mcp.json'] as const;

/**
 * Whether a vault path names a file `agy` runs code from: a hook, plugin, or
 * MCP file at a customization root, or anything in its `plugins/` folder. The
 * agent must not write these: what it wrote would run on the user's computer
 * once the user trusts the vault's hooks again. Case is ignored, since
 * `.Agents/hooks.json` is the same file on a case-insensitive file system.
 */
export function isExecutableCustomizationPath(path: string): boolean {
	const segments = path
		.trim()
		.replace(/\\/g, '/')
		.split('/')
		.filter((s) => s.length > 0 && s !== '.')
		.map((s) => s.toLowerCase());
	const [root, second] = segments;
	if (!root || !second || !(CUSTOMIZATION_ROOTS as readonly string[]).includes(root)) {
		return false;
	}
	if (segments.length === 2) {
		return (ROOT_EXECUTABLE_FILES as readonly string[]).includes(second);
	}
	return second === 'plugins';
}

/** Read-only access to vault-relative paths, implemented by the Obsidian adapter. */
export interface CustomizationReader {
	exists(path: string): Promise<boolean>;
	/** Vault-relative paths of the folders directly inside `path`. */
	listFolders(path: string): Promise<string[]>;
	read(path: string): Promise<string>;
}

export interface CustomizationFile {
	path: string;
	content: string;
}

/** Most plugin folders inspected per root, so a huge folder cannot stall a session start. */
const MAX_PLUGIN_FOLDERS = 100;

/** Finds the hook, plugin, and MCP files `agy` would load from the vault, sorted by path. */
export async function findExecutableCustomizations(
	reader: CustomizationReader,
): Promise<CustomizationFile[]> {
	const found: CustomizationFile[] = [];
	const readIfPresent = async (path: string): Promise<void> => {
		if (!(await reader.exists(path))) return;
		let content = '';
		try {
			content = await reader.read(path);
		} catch {
			// Unreadable still counts: agy may read it where we cannot.
		}
		found.push({ path, content });
	};

	for (const root of CUSTOMIZATION_ROOTS) {
		if (!(await reader.exists(root))) continue;
		for (const name of ROOT_EXECUTABLE_FILES) {
			await readIfPresent(`${root}/${name}`);
		}
		const pluginsDir = `${root}/plugins`;
		if (!(await reader.exists(pluginsDir))) continue;
		let plugins: string[] = [];
		try {
			plugins = await reader.listFolders(pluginsDir);
		} catch {
			plugins = [];
		}
		for (const plugin of plugins.slice(0, MAX_PLUGIN_FOLDERS)) {
			for (const name of PLUGIN_EXECUTABLE_FILES) {
				await readIfPresent(`${plugin}/${name}`);
			}
		}
	}
	return found.sort((a, b) => a.path.localeCompare(b.path));
}

/** A fingerprint of the files' paths and contents; any change asks again. */
export function fingerprintCustomizations(files: readonly CustomizationFile[]): string {
	return hashContent(
		files
			.map((f) => `${f.path}\u0000${f.content}`)
			.sort()
			.join('\u0001'),
	);
}

/** What the trust dialog says each file does. */
export function describeCustomizationFile(path: string): string {
	const name = path.slice(path.lastIndexOf('/') + 1);
	if (name === 'hooks.json') return `${path}: runs shell commands during conversations`;
	if (name === 'plugins.json') return `${path}: loads agent plugins from other folders`;
	return `${path}: can start local programs as tool servers`;
}

/** Whether a stored trust decision still covers these files. */
export function isCustomizationTrusted(
	files: readonly CustomizationFile[],
	trustedFingerprint: string | null | undefined,
): boolean {
	if (files.length === 0) return true;
	return trustedFingerprint === fingerprintCustomizations(files);
}
