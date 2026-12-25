/**
 * What the agent is told about the `antidian-vault` tools, as part of its
 * system prompt. `agy` lists MCP tools to the model by name only and keeps
 * their descriptions and schemas in files the model has to read first (an
 * extra model call), so each tool's arguments are given here instead.
 * `test/tool-guide.test.mjs` checks every signature against the tool's schema.
 */

export interface ToolGuideEntry {
	/** One or more call forms, e.g. `read_note(path, heading?)`; `?` marks an optional argument. */
	forms: string[];
	/** When to use it, in a few words. */
	use: string;
}

export const VAULT_TOOL_ENTRIES: ToolGuideEntry[] = [
	{ forms: ['get_vault_overview(folder?, depth?, sections?, limit?)'], use: 'folders, tags, and property keys and values' },
	{
		forms: ['list_notes(folder?, tag?, where?, hasProperties?, modifiedAfter?, modifiedBefore?, sortBy?, limit?)'],
		use: 'notes by metadata, e.g. `where: {"status": "draft"}`, dates as YYYY-MM-DD',
	},
	{ forms: ['search_notes(query, limit?)'], use: 'text search, best match per file' },
	{ forms: ['get_note_outline(path)'], use: 'headings, properties, tags, and links; use it before reading a long note' },
	{ forms: ['read_note(path, heading?)'], use: 'any file, a whole note or one section; also images, PDFs, audio, video, and Office documents' },
	{
		forms: ['inspect_links(path?, view?, folder?, depth?, includeUnlinkedMentions?, limit?)'],
		use: 'a note\'s links and backlinks, or `view`: "unresolved", "orphans", or "hubs"',
	},
	{ forms: ['get_daily_note(date?)'], use: 'a daily note\'s path, and its starting text if it doesn\'t exist yet' },
	{ forms: ['get_template(name?, title?, date?)'], use: 'list templates, or one filled in (neither tool writes)' },
	{
		forms: ['replace_block(path, oldText, newText)', 'replace_block(path, edits)'],
		use: 'exact-text edits; `edits: [{oldText, newText}, ...]` makes several in one call',
	},
	{ forms: ['patch_note(path, heading, content)'], use: 'replace a heading\'s section' },
	{ forms: ['append_note(path, content, heading?)'], use: 'add at the end of a note or of a section' },
	{ forms: ['update_frontmatter(path, set?, remove?)'], use: 'set properties (an object) or remove them (a list of keys)' },
	{ forms: ['create_note(path, content)'], use: 'a new file; check first that it doesn\'t exist' },
	{ forms: ['edit_note(path, content)'], use: 'rewrite a whole file you have read in full, only when smaller edits won\'t do' },
	{ forms: ['move_note(path, newPath)'], use: 'rename or move; links update (never copy and delete)' },
	{ forms: ['delete_note(path)'], use: 'to the trash, only when the user asks' },
	{
		forms: ['read_conversation(conversationId, beforeTurn?)'],
		use: 'an earlier conversation the user mentioned, latest turns first; for older ones pass the result\'s `fromTurn` as `beforeTurn`',
	},
];

export const VAULT_TOOL_GUIDE = VAULT_TOOL_ENTRIES.map(
	(e) => `  - ${e.forms.map((f) => `\`${f}\``).join(' or ')}: ${e.use}`,
).join('\n');
