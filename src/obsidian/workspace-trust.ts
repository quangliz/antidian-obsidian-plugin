import { App, normalizePath } from 'obsidian';
import {
	type CustomizationFile,
	type CustomizationReader,
	describeCustomizationFile,
	findExecutableCustomizations,
	fingerprintCustomizations,
	isCustomizationTrusted,
} from '../core/workspace-customizations';
import { confirmAction } from './views/confirm-action';

/**
 * Reads the vault's dot-folders through the adapter: Obsidian's file index
 * leaves out hidden folders such as `.agents/`.
 */
export function vaultCustomizationReader(app: App): CustomizationReader {
	const adapter = app.vault.adapter;
	return {
		exists: (path) => adapter.exists(normalizePath(path)),
		listFolders: async (path) => (await adapter.list(normalizePath(path))).folders,
		read: (path) => adapter.read(normalizePath(path)),
	};
}

/**
 * The decision is kept in this device's local storage, not in the plugin's
 * `data.json`: that file lives in the vault, so a vault could ship one that
 * already trusts its own hooks.
 */
function trustKey(app: App): string {
	return `antidian:trusted-customizations:${app.vault.getName()}:${app.vault.adapter.getName()}`;
}

function loadTrusted(app: App): string | null {
	try {
		return window.localStorage.getItem(trustKey(app));
	} catch {
		return null;
	}
}

export function saveTrusted(app: App, fingerprint: string | null): void {
	try {
		if (fingerprint) window.localStorage.setItem(trustKey(app), fingerprint);
		else window.localStorage.removeItem(trustKey(app));
	} catch {
		// Without storage the user is asked again next time.
	}
}

/** The vault's executable customizations and whether the user trusts them as they are. */
export async function inspectWorkspaceCustomizations(
	app: App,
): Promise<{ files: CustomizationFile[]; trusted: boolean }> {
	const files = await findExecutableCustomizations(vaultCustomizationReader(app));
	return { files, trusted: isCustomizationTrusted(files, loadTrusted(app)) };
}

/**
 * Builds the `guardWorkspace` check: when the vault holds hooks or agent
 * plugins the user has not trusted in their current form, asks before a
 * session starts or a prompt is sent, and refuses if the user declines.
 */
export function createWorkspaceTrustGuard(app: App): () => Promise<void> {
	let asking: Promise<boolean> | null = null;
	return async () => {
		const { files, trusted } = await inspectWorkspaceCustomizations(app);
		if (trusted) return;
		asking ??= confirmAction(app, {
			title: 'This vault runs commands on your computer',
			message:
				'The Antigravity CLI loads these files from the vault and runs what they define as soon as a conversation starts, outside Antidian\'s permission checks. Continue only if you or someone you trust wrote them.',
			details: files.map((f) => describeCustomizationFile(f.path)),
			cta: 'Trust and continue',
			tone: 'warning',
		}).finally(() => {
			asking = null;
		});
		if (await asking) {
			saveTrusted(app, fingerprintCustomizations(files));
			return;
		}
		throw new Error(
			'Not sent: the vault has agent hooks or plugins you have not trusted. Review them in Settings → Antidian, or remove them from the vault.',
		);
	};
}
