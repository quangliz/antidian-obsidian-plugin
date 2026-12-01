import { App, MarkdownView, Notice, TFile, normalizePath } from 'obsidian';
import {
	buildResponseNote,
	deriveResponseTitle,
	formatInsertion,
	type ResponseNoteOptions,
} from '../core/sessions/response-note';

/**
 * Finds the user's target MarkdownView even while the Antidian sidebar has focus:
 * prefers the active MarkdownView, then the most recent root/popout leaf, then a
 * Markdown leaf showing the workspace's active file.
 */
function resolveTargetMarkdownView(app: App): MarkdownView | null {
	const active = app.workspace.getActiveViewOfType(MarkdownView);
	if (active) return active;

	const recent = app.workspace.getMostRecentLeaf();
	if (recent?.view instanceof MarkdownView) {
		return recent.view;
	}

	const activeFile = app.workspace.getActiveFile();
	if (activeFile) {
		const matching = app.workspace
			.getLeavesOfType('markdown')
			.map((leaf) => leaf.view)
			.filter(
				(view): view is MarkdownView =>
					view instanceof MarkdownView && view.file?.path === activeFile.path,
			);
		const editable = matching.find((view) => view.getMode() === 'source');
		if (editable) return editable;
		if (matching[0]) return matching[0];
	}

	return null;
}

/**
 * Inserts text at the cursor (replacing any selection) in the active or most
 * recently focused editable Markdown note so native Ctrl+Z undo works.
 * Returns true on success.
 */
export function insertTextIntoActiveNote(app: App, text: string): boolean {
	const formatted = formatInsertion(text);
	if (!formatted) {
		new Notice('Nothing to insert.');
		return false;
	}

	const view = resolveTargetMarkdownView(app);
	if (!view) {
		new Notice('Open a note to insert text.');
		return false;
	}

	if (view.getMode() !== 'source') {
		new Notice('Switch the active note to editing view to insert text.');
		return false;
	}

	view.editor.replaceSelection(formatted);
	const targetName = view.file?.basename;
	new Notice(targetName ? `Inserted into ${targetName}.` : 'Inserted into active note.');
	return true;
}

/**
 * Creates a new standalone Markdown note from an assistant response in the
 * user's default folder for new notes (with collision numbering) and opens it.
 */
export async function createNoteFromResponse(
	app: App,
	markdown: string,
	fallbackPrompt?: string,
	options?: ResponseNoteOptions,
): Promise<TFile | null> {
	const noteBody = buildResponseNote(markdown, options);
	if (!noteBody) {
		new Notice('Nothing to save: the response is empty.');
		return null;
	}

	const activePath = app.workspace.getActiveFile()?.path ?? '';
	const folder = app.fileManager.getNewFileParent(activePath);
	const title = deriveResponseTitle(markdown, fallbackPrompt);
	const prefix = folder.isRoot() ? '' : `${folder.path}/`;
	let path = normalizePath(`${prefix}${title}.md`);
	for (let n = 2; app.vault.getAbstractFileByPath(path); n++) {
		path = normalizePath(`${prefix}${title} ${n}.md`);
	}

	try {
		const file = await app.vault.create(path, noteBody);
		await app.workspace.getLeaf('tab').openFile(file);
		new Notice(`Created note ${file.basename}.`);
		return file;
	} catch (err) {
		new Notice(
			`Could not create note: ${err instanceof Error ? err.message : String(err)}`,
		);
		return null;
	}
}
