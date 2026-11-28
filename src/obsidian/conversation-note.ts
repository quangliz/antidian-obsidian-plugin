import { App, Notice, TFile, normalizePath } from 'obsidian';
import {
	buildConversationNote,
	conversationFileName,
	conversationTitle,
} from '../core/sessions/export';
import type { AntidianView } from './views/antidian-view';

/**
 * Saves the open conversation as a note in the user's default folder for new
 * notes, and opens it. Returns the note, or null when there was nothing to save.
 */
export async function saveConversationNote(app: App, view: AntidianView): Promise<TFile | null> {
	const exported = view.getConversationExport();
	if (!exported) {
		new Notice('Nothing to save yet: start a conversation first.');
		return null;
	}
	const { input } = exported;

	// Link only files that still exist, by their real path.
	for (const turn of input.turns) {
		turn.notes = (turn.notes ?? [])
			.map((path) => {
				const file =
					app.vault.getFileByPath(normalizePath(path)) ??
					app.metadataCache.getFirstLinkpathDest(path.replace(/\.md$/i, ''), '');
				return file?.path;
			})
			.filter((path): path is string => Boolean(path));
	}

	const folder = app.fileManager.getNewFileParent(app.workspace.getActiveFile()?.path ?? '');
	const name = conversationFileName(conversationTitle(exported.title, input.turns), input.savedAt);
	const prefix = folder.isRoot() ? '' : `${folder.path}/`;
	let path = normalizePath(`${prefix}${name}`);
	for (let n = 2; app.vault.getAbstractFileByPath(path); n++) {
		path = normalizePath(`${prefix}${name.replace(/\.md$/, ` ${n}.md`)}`);
	}

	try {
		const file = await app.vault.create(path, buildConversationNote(input));
		await app.workspace.getLeaf('tab').openFile(file);
		new Notice(`Saved conversation to ${file.basename}.`);
		return file;
	} catch (err) {
		new Notice(`Could not save the conversation: ${err instanceof Error ? err.message : String(err)}`);
		return null;
	}
}
