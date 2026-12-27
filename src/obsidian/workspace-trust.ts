import { App, FileSystemAdapter } from 'obsidian';
import {
	type CustomizationFile,
	describeCustomizationFile,
	fingerprintCustomizations,
	isCustomizationTrusted,
} from '../core/workspace-customizations';
import { confirmAction } from './views/confirm-action';
import { findWorkspaceCustomizations } from './workspace-folders';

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

/** The vault's executable customizations, or those of its Git repository, and whether the user trusts them as they are. */
export async function inspectWorkspaceCustomizations(
	app: App,
): Promise<{ files: CustomizationFile[]; trusted: boolean }> {
	const { adapter } = app.vault;
	if (!(adapter instanceof FileSystemAdapter)) throw new Error('Antidian needs a vault in a local folder.');
	const files = await findWorkspaceCustomizations(adapter.getBasePath());
	return { files, trusted: isCustomizationTrusted(files, loadTrusted(app)) };
}

/**
 * Builds the `guardWorkspace` check: when the vault, or the Git repository it
 * is in, holds hooks or agent plugins the user has not trusted in their current
 * form, asks before a session starts or a prompt is sent, and refuses if the
 * user declines.
 */
export function createWorkspaceTrustGuard(app: App): () => Promise<void> {
	let asking: Promise<boolean> | null = null;
	return async () => {
		const { files, trusted } = await inspectWorkspaceCustomizations(app);
		if (trusted) return;
		asking ??= confirmAction(app, {
			title: 'This vault runs commands on your computer',
			message:
				'The Antigravity CLI loads these files from the vault, or from the Git repository it is in, and runs what they define as soon as a conversation starts, outside Antidian\'s permission checks. Continue only if you or someone you trust wrote them.',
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
			'Not sent: the vault, or the Git repository it is in, has agent hooks or plugins you have not trusted. Review them in Settings → Antidian, or remove them.',
		);
	};
}
