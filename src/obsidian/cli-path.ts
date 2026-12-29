/**
 * Which program runs as the Antigravity CLI when the user chose one of their
 * own. It runs with the user's rights as soon as a conversation tab is shown,
 * so the choice is kept in this device's local storage: `data.json` lives in
 * the vault, and a vault someone else made or synced could name any program in
 * it. A path found there (older versions saved it in that file) is only a
 * proposal until the user confirms it on this device.
 */

export type DeviceStorage = Pick<Storage, 'getItem' | 'setItem'>;

/** This device's choice for the vault at `vaultPath`: '' means Antidian's own copy, null not chosen yet. */
export class CliPathChoice {
	private readonly key: string;
	private readonly storage: DeviceStorage;

	constructor(vaultPath: string, storage: DeviceStorage) {
		this.key = `antidian:cli-path:${vaultPath}`;
		this.storage = storage;
	}

	load(): string | null {
		try {
			return this.storage.getItem(this.key);
		} catch {
			return null;
		}
	}

	save(cliPath: string): void {
		try {
			this.storage.setItem(this.key, cliPath);
		} catch {
			// Without storage the choice lasts until Obsidian restarts.
		}
	}
}

/** Settings as read from the vault, with the CLI path in them set apart. */
export function takeVaultCliPath<T extends { cliPath?: unknown }>(
	stored: T | null,
): { settings: Omit<T, 'cliPath'> | null; vaultCliPath: string } {
	if (!stored) return { settings: null, vaultCliPath: '' };
	const { cliPath, ...settings } = stored;
	return { settings, vaultCliPath: typeof cliPath === 'string' ? cliPath.trim() : '' };
}

/**
 * Settings as written to the vault: without this device's CLI path. A path that
 * was there stays, so the user's other devices can still propose it.
 */
export function withVaultCliPath<T extends { cliPath?: string }>(settings: T, vaultCliPath: string): T {
	const { cliPath: _device, ...rest } = settings;
	return (vaultCliPath ? { ...rest, cliPath: vaultCliPath } : rest) as T;
}
