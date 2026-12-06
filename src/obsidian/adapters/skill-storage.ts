import type { App } from 'obsidian';
import type { SkillStoragePort } from '../../core/skills/vault-skills';

export class ObsidianSkillStorageAdapter implements SkillStoragePort {
	constructor(private readonly app: App) {}

	async exists(path: string): Promise<boolean> {
		return this.app.vault.adapter.exists(path);
	}

	async listSubfolders(root: string): Promise<string[]> {
		try {
			const listing = await this.app.vault.adapter.list(root);
			return listing.folders
				.map((full) => full.slice(root.length).replace(/^\/+/, ''))
				.filter((name) => name.length > 0 && !name.includes('/') && !name.startsWith('.'));
		} catch {
			return [];
		}
	}

	async readFile(path: string): Promise<string | null> {
		try {
			if (!(await this.app.vault.adapter.exists(path))) return null;
			return await this.app.vault.adapter.read(path);
		} catch {
			return null;
		}
	}

	async writeFile(path: string, content: string): Promise<void> {
		await this.app.vault.adapter.write(path, content);
	}

	async mkdir(path: string): Promise<void> {
		if (!(await this.app.vault.adapter.exists(path))) {
			await this.app.vault.adapter.mkdir(path);
		}
	}

	async renameFolder(fromPath: string, toPath: string): Promise<void> {
		await this.app.vault.adapter.rename(fromPath, toPath);
	}

	async trashFolder(path: string): Promise<void> {
		const adapter = this.app.vault.adapter as unknown as {
			trashLocal?: (p: string) => Promise<void>;
		};
		if (typeof adapter.trashLocal === 'function') {
			await adapter.trashLocal(path);
			return;
		}
		throw new Error('Moving skill folder to trash is not supported on this platform.');
	}
}
