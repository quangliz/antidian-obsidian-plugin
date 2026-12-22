import type { App } from 'obsidian';
import type { AvailableCommand } from '../core/models/antigravity-acp';
import { mergeSkillCommands } from '../core/skills/catalog';
import { VaultSkillStore } from '../core/skills/vault-skills';
import { ObsidianSkillStorageAdapter } from './adapters/skill-storage';

/** Listing again sooner than this (as the slash menu opens) reuses the last listing. */
const RELIST_AFTER_MS = 2000;

/**
 * The slash commands every prompt bar, the command palette, and the API
 * offer: `agy`'s list plus the vault's skills as they are on disk, so a skill
 * added or changed in settings can be run at once, without a new conversation.
 */
export class SkillCommandCatalog {
	private readonly store: VaultSkillStore;
	private vaultSkills: AvailableCommand[] = [];
	/** Vault skills listed earlier that are gone now; `agy` may still list them. */
	private readonly removed = new Set<string>();
	private listedAt = 0;
	private listing: Promise<void> | null = null;
	private readonly listeners = new Set<() => void>();

	constructor(
		app: App,
		private readonly agyCommands: () => readonly AvailableCommand[],
		/** Skills that come with Antidian: still there when a vault skill of the same name is deleted. */
		private readonly bundled: readonly string[] = [],
	) {
		this.store = new VaultSkillStore(new ObsidianSkillStorageAdapter(app));
	}

	commands(): AvailableCommand[] {
		return mergeSkillCommands(this.agyCommands(), this.vaultSkills, this.removed);
	}

	/** Reads the vault's skills again; listeners hear of it when the list changed. */
	refresh(): Promise<void> {
		this.listing ??= this.store
			.list()
			.then(({ skills }) => {
				const next = skills.map(({ name, description }) => ({ name, description }));
				for (const skill of this.vaultSkills) {
					if (!next.some((s) => s.name === skill.name) && !this.bundled.includes(skill.name)) this.removed.add(skill.name);
				}
				for (const skill of next) this.removed.delete(skill.name);
				const changed = JSON.stringify(next) !== JSON.stringify(this.vaultSkills);
				this.vaultSkills = next;
				if (changed) this.notify();
			})
			.catch(() => {
				// An unreadable skills folder leaves agy's list as it is.
			})
			.finally(() => {
				this.listedAt = Date.now();
				this.listing = null;
			});
		return this.listing;
	}

	/** `refresh()`, unless the skills were listed a moment ago. */
	refreshIfStale(): void {
		if (Date.now() - this.listedAt >= RELIST_AFTER_MS) void this.refresh();
	}

	/** Called when the list changes: skills on disk, or `agy`'s list (call `notify`). */
	onChange(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	notify(): void {
		for (const listener of this.listeners) listener();
	}
}
