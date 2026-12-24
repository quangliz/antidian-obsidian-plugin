import { App, moment } from 'obsidian';
import { IgnoreRules, type IgnoreMatcher } from '../../core/ignore';
import type {
	DailyNotesConfig,
	NoteTemplateService,
	TemplatesConfig,
} from '../../core/types/templates';

/** The part of Obsidian's (untyped) core plugin registry read here. */
interface InternalPluginRegistry {
	getPluginById?(id: string): { enabled?: boolean; instance?: { options?: unknown } } | null;
}

function corePluginOptions(app: App, id: string): { enabled: boolean; options: Record<string, unknown> } {
	const registry = (app as unknown as { internalPlugins?: InternalPluginRegistry }).internalPlugins;
	const plugin = registry?.getPluginById?.(id);
	const options = plugin?.instance?.options;
	return {
		enabled: plugin?.enabled === true,
		options: options && typeof options === 'object' ? (options as Record<string, unknown>) : {},
	};
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/** Reads Daily notes and Templates settings and their files through Obsidian's APIs. */
export class ObsidianNoteTemplateService implements NoteTemplateService {
	constructor(
		private readonly app: App,
		private readonly ignored: IgnoreMatcher = new IgnoreRules(),
	) {}

	isIgnored(path: string): boolean {
		return this.ignored.ignores(path);
	}

	getDailyNotesConfig(): DailyNotesConfig {
		const { enabled, options } = corePluginOptions(this.app, 'daily-notes');
		return {
			enabled,
			folder: text(options.folder),
			format: text(options.format) || 'YYYY-MM-DD',
			template: text(options.template) || undefined,
		};
	}

	getTemplatesConfig(): TemplatesConfig {
		const { enabled, options } = corePluginOptions(this.app, 'templates');
		return {
			enabled,
			folder: text(options.folder) || undefined,
			dateFormat: text(options.dateFormat) || 'YYYY-MM-DD',
			timeFormat: text(options.timeFormat) || 'HH:mm',
		};
	}

	formatDate(isoDate: string, format: string): string {
		const time = moment().format('HH:mm:ss');
		return moment(`${isoDate} ${time}`, 'YYYY-MM-DD HH:mm:ss').format(format);
	}

	listMarkdownFiles(folder: string): string[] {
		const prefix = `${folder}/`;
		return this.app.vault
			.getMarkdownFiles()
			.map((f) => f.path)
			.filter((p) => p.startsWith(prefix) && !this.isIgnored(p));
	}

	exists(path: string): boolean {
		return this.app.vault.getFileByPath(path) !== null;
	}

	async read(path: string): Promise<string | null> {
		const file = this.isIgnored(path) ? null : this.app.vault.getFileByPath(path);
		return file ? this.app.vault.cachedRead(file) : null;
	}
}
