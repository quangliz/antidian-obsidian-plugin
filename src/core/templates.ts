/**
 * Pure helpers for Obsidian's core Daily notes and Templates plugins: which
 * date a request means, where its daily note lives, and how a core template's
 * `{{title}}`, `{{date}}`, and `{{time}}` variables are filled in.
 */

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

function toIsoDate(d: Date): string {
	const pad = (n: number) => String(n).padStart(2, '0');
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * Resolves `today`, `yesterday`, `tomorrow`, a signed day offset such as `-3`,
 * or a `YYYY-MM-DD` date (local time) to `YYYY-MM-DD`; null when unrecognized.
 */
export function resolveDateInput(input: string | undefined, now: Date = new Date()): string | null {
	const value = (input ?? 'today').trim().toLowerCase();
	const offsets: Record<string, number> = { today: 0, yesterday: -1, tomorrow: 1 };
	let offset = offsets[value];
	if (offset === undefined && /^[+-]\d{1,4}$/.test(value)) offset = Number(value);
	if (offset !== undefined) {
		const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
		return toIsoDate(d);
	}
	const m = ISO_DATE.exec(value);
	if (!m) return null;
	const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
	// Rejects dates such as 2026-02-31, which Date would roll over.
	return toIsoDate(d) === value ? value : null;
}

/** Joins a folder and a formatted note name into a `.md` vault path. */
export function dailyNotePath(folder: string, formattedName: string): string {
	const dir = folder.trim().replace(/^\/+|\/+$/g, '');
	const name = formattedName.replace(/^\/+/, '');
	return `${dir ? `${dir}/` : ''}${name}.md`;
}

/** A template path as settings store it, with `.md` added when missing. */
export function withMarkdownExtension(path: string): string {
	const trimmed = path.trim().replace(/^\/+/, '');
	return /\.md$/i.test(trimmed) ? trimmed : `${trimmed}.md`;
}

export interface TemplateVariables {
	title: string;
	dateFormat: string;
	timeFormat: string;
	/** Formats the target date (at the current time) with a moment.js format. */
	format: (pattern: string) => string;
}

/**
 * Fills in core Templates variables: `{{title}}`, `{{date}}`, `{{time}}`, and
 * `{{date:FORMAT}}` / `{{time:FORMAT}}`. Anything else, including Templater's
 * `<% %>` tags, is left as written.
 */
export function renderCoreTemplate(text: string, vars: TemplateVariables): string {
	return text.replace(
		/\{\{\s*(title|date|time)\s*(?::([^}]*))?\}\}/gi,
		(_match, name: string, pattern: string | undefined) => {
			const key = name.toLowerCase();
			if (key === 'title') return vars.title;
			const fmt = pattern?.trim() || (key === 'date' ? vars.dateFormat : vars.timeFormat);
			return vars.format(fmt);
		},
	);
}

/** Whether a template uses Templater syntax, which only Templater can run. */
export function usesTemplaterSyntax(text: string): boolean {
	return /<%[\s\S]*?%>/.test(text);
}

/** Finds a template by path, file name, or name without `.md`, case-insensitively. */
export function matchTemplate(templates: readonly string[], name: string): string | undefined {
	const wanted = name.trim().toLowerCase().replace(/\.md$/, '');
	if (!wanted) return undefined;
	const base = (p: string) => p.slice(p.lastIndexOf('/') + 1).replace(/\.md$/i, '').toLowerCase();
	return (
		templates.find((p) => p.toLowerCase().replace(/\.md$/, '') === wanted) ??
		templates.find((p) => base(p) === wanted)
	);
}
