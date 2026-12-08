import { normalizePath, type App } from 'obsidian';
import type { SkillStoragePort } from '../../core/skills/vault-skills';

export class ObsidianSkillStorageAdapter implements SkillStoragePort {
	constructor(private readonly app: App) {}

	async exists(path: string, caseSensitive = false): Promise<boolean> {
		return this.app.vault.adapter.exists(normalizePath(path), caseSensitive);
	}

	async listSubfolders(root: string): Promise<string[]> {
		const normalizedRoot = normalizePath(root);
		const prefix = `${normalizedRoot}/`;
		const listing = await this.app.vault.adapter.list(normalizedRoot);
		return listing.folders
			.filter((path) => path.startsWith(prefix))
			.map((path) => path.slice(prefix.length))
			.filter((name) => name.length > 0 && !name.includes('/') && !name.startsWith('.'));
	}

	async readFile(path: string): Promise<string | null> {
		const normalized = normalizePath(path);
		if (!(await this.app.vault.adapter.exists(normalized))) return null;
		return this.app.vault.adapter.read(normalized);
	}

	async writeFile(path: string, content: string): Promise<void> {
		await this.app.vault.adapter.write(normalizePath(path), content);
	}

	async mkdir(path: string): Promise<void> {
		const normalized = normalizePath(path);
		if (!(await this.app.vault.adapter.exists(normalized))) {
			await this.app.vault.adapter.mkdir(normalized);
		}
	}

	async renameFolder(fromPath: string, toPath: string): Promise<void> {
		await this.app.vault.adapter.rename(normalizePath(fromPath), normalizePath(toPath));
	}

	async trashFolder(path: string): Promise<void> {
		const adapter = this.app.vault.adapter;
		const normalized = normalizePath(path);
		if (!(await adapter.trashSystem(normalized))) {
			await adapter.trashLocal(normalized);
		}
	}
}
