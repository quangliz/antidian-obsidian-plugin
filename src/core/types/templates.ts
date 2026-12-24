/** Settings of Obsidian's core Daily notes plugin. */
export interface DailyNotesConfig {
	enabled: boolean;
	/** Vault folder for new daily notes; empty for the vault root. */
	folder: string;
	/** moment.js format of the note name (may contain `/` for subfolders). */
	format: string;
	/** Vault path of the template for new daily notes, if one is set. */
	template?: string;
}

/** Settings of Obsidian's core Templates plugin. */
export interface TemplatesConfig {
	enabled: boolean;
	/** Vault folder holding the templates, if one is set. */
	folder?: string;
	dateFormat: string;
	timeFormat: string;
}

/** Read-only access to the note settings and files the template tools need. */
export interface NoteTemplateService {
	getDailyNotesConfig(): DailyNotesConfig;
	getTemplatesConfig(): TemplatesConfig;
	/** Formats a `YYYY-MM-DD` date, at the current time of day, with a moment.js format. */
	formatDate(isoDate: string, format: string): string;
	/** Whether the user's `.antidianignore` keeps this path from the agent. */
	isIgnored?(path: string): boolean;
	/** Vault paths of the Markdown files in a folder and its subfolders, without ignored ones. */
	listMarkdownFiles(folder: string): string[];
	/** Whether a file exists at this exact vault path. */
	exists(path: string): boolean;
	/** Text of the file at this exact vault path, or null (also when it is ignored). */
	read(path: string): Promise<string | null>;
}
