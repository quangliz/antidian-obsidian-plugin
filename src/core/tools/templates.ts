import {
	dailyNotePath,
	matchTemplate,
	renderCoreTemplate,
	resolveDateInput,
	usesTemplaterSyntax,
	withMarkdownExtension,
} from '../templates';
import { ignoredPathMessage } from '../ignore';
import type { NoteTemplateService } from '../types/templates';
import type { Tool, ToolContext } from './index';

const DATE_DESCRIPTION =
	'"today" (default), "yesterday", "tomorrow", a day offset such as "-3" or "+7", or a date as YYYY-MM-DD';

/** Most templates listed at once. */
const MAX_LISTED_TEMPLATES = 100;

export interface DailyNoteResult {
	date: string;
	path: string;
	exists: boolean;
	/** Set when the note does not exist: the text Obsidian would start it with. */
	initialContent?: string;
	templatePath?: string;
	usesTemplater?: boolean;
	dailyNotesEnabled: boolean;
	hint: string;
}

export function createGetDailyNoteTool(
	service: NoteTemplateService,
	now: () => Date = () => new Date(),
): Tool<{ date?: string }, DailyNoteResult | { error: string }> {
	return {
		name: 'get_daily_note',
		description:
			"Find the daily note for a date, using the folder, name format, and template set in Obsidian's Daily notes plugin. Returns its path and whether it exists. When it does not exist, also returns the text Obsidian would start it with (template filled in), so you can create it with create_note at that path. Read an existing one with read_note.",
		schema: {
			type: 'object',
			properties: {
				date: { type: 'string', description: `Which day: ${DATE_DESCRIPTION}` },
			},
		},
		execute: async (input, ctx?: ToolContext) => {
			const date = resolveDateInput(input?.date, now());
			if (!date) return { error: `Unrecognized date "${String(input?.date)}". Use ${DATE_DESCRIPTION}.` };
			const config = service.getDailyNotesConfig();
			const format = config.format.trim() || 'YYYY-MM-DD';
			const name = service.formatDate(date, format);
			const path = dailyNotePath(config.folder, name);
			if (service.isIgnored?.(path)) return { error: ignoredPathMessage(path) };
			const exists = service.exists(path);
			const result: DailyNoteResult = {
				date,
				path,
				exists,
				dailyNotesEnabled: config.enabled,
				hint: exists
					? 'Read it with read_note before editing it.'
					: 'It does not exist yet. Create it with create_note at this path, starting from initialContent, only if the user wants it created.',
			};
			if (!exists && config.template?.trim()) {
				const templatePath = withMarkdownExtension(config.template);
				const text = await service.read(templatePath);
				if (text !== null) {
					const templates = service.getTemplatesConfig();
					result.templatePath = templatePath;
					result.initialContent = renderCoreTemplate(text, {
						title: name.slice(name.lastIndexOf('/') + 1),
						dateFormat: templates.dateFormat,
						timeFormat: templates.timeFormat,
						format: (pattern) => service.formatDate(date, pattern),
					});
					result.usesTemplater = usesTemplaterSyntax(text);
					if (result.usesTemplater) {
						result.hint +=
							' The template has Templater tags (<% %>), which only Templater can run: fill in what they would produce, or leave them for the user.';
					}
				}
			}
			if (!exists && result.initialContent === undefined) result.initialContent = '';
			if (exists) ctx?.recordContext?.({ path, reason: 'Daily note' });
			return result;
		},
	};
}

export type TemplateResult =
	| { templatesFolder: string; templates: string[]; truncated: boolean }
	| { path: string; content: string; usesTemplater: boolean; hint: string }
	| { error: string };

export function createGetTemplateTool(
	service: NoteTemplateService,
	now: () => Date = () => new Date(),
): Tool<{ name?: string; title?: string; date?: string }, TemplateResult> {
	return {
		name: 'get_template',
		description:
			"Use the user's note templates from Obsidian's Templates plugin. Without `name`, lists the templates. With `name`, returns that template with {{title}}, {{date}}, and {{time}} filled in, ready to pass to create_note, append_note, or patch_note.",
		schema: {
			type: 'object',
			properties: {
				name: {
					type: 'string',
					description: 'Template name or path, as listed (e.g. "Meeting" or "Templates/Meeting.md")',
				},
				title: {
					type: 'string',
					description: 'Title of the note the template is for, used for {{title}}',
				},
				date: { type: 'string', description: `Date used for {{date}} and {{time}}: ${DATE_DESCRIPTION}` },
			},
		},
		execute: async (input) => {
			const config = service.getTemplatesConfig();
			const folder = config.folder?.trim().replace(/^\/+|\/+$/g, '');
			if (!folder) {
				return {
					error: config.enabled
						? 'No template folder is set in Obsidian\'s Templates settings.'
						: "Obsidian's Templates plugin is turned off, so there are no templates to use.",
				};
			}
			const templates = service.listMarkdownFiles(folder).sort((a, b) => a.localeCompare(b));
			const name = typeof input?.name === 'string' ? input.name : '';
			if (!name.trim()) {
				return {
					templatesFolder: folder,
					templates: templates.slice(0, MAX_LISTED_TEMPLATES),
					truncated: templates.length > MAX_LISTED_TEMPLATES,
				};
			}
			const path = matchTemplate(templates, name);
			if (!path) return { error: `No template named "${name}" in ${folder}/. Call get_template without a name to list them.` };
			const date = resolveDateInput(input?.date, now());
			if (!date) return { error: `Unrecognized date "${String(input?.date)}". Use ${DATE_DESCRIPTION}.` };
			const text = (await service.read(path)) ?? '';
			const usesTemplater = usesTemplaterSyntax(text);
			return {
				path,
				content: renderCoreTemplate(text, {
					title: typeof input?.title === 'string' ? input.title : '',
					dateFormat: config.dateFormat,
					timeFormat: config.timeFormat,
					format: (pattern) => service.formatDate(date, pattern),
				}),
				usesTemplater,
				hint: usesTemplater
					? 'The template has Templater tags (<% %>), which only Templater can run: fill in what they would produce, or leave them for the user.'
					: 'Write this content with create_note, append_note, or patch_note.',
			};
		},
	};
}
