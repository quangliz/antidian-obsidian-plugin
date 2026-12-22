import { App, HoverParent } from 'obsidian';
import { FileDiff } from '../../core/types/changes';
import { parseAskQuestionOutcome } from '../../core/models/elicitation';
import { parseHeading } from '../../core/tools/results';
import { renderFileDiff } from './diff-lines';
import { bindNoteLink } from './note-link';

/** What the detail renderer needs to know about one tool call. */
export interface ToolDetailInput {
	toolName: string;
	status: 'running' | 'done' | 'error';
	args?: Record<string, unknown>;
	output?: unknown;
	error?: string;
	/** The staged change's diff, attached once the turn's ChangeSet is diffed. */
	fileDiff?: FileDiff;
	/** Search tools already list their sources under the row. */
	sourceCount: number;
}

export interface ToolDetailOptions {
	app: App;
	hoverParent?: HoverParent;
	showRaw: boolean;
	/** Draws a staged change's diff; defaults to the +/- line view. */
	renderDiff?: (el: HTMLElement, fileDiff: FileDiff) => void;
}

type Renderer = (el: HTMLElement) => void;

const PREVIEW_CHARS = 160;
const MAX_LIST_ITEMS = 8;
const RAW_MAX_CHARS = 4000;

const MUTATING_TOOLS = new Set([
	'create_note',
	'edit_note',
	'patch_note',
	'replace_block',
	'append_note',
	'update_frontmatter',
	'move_note',
	'delete_note',
]);

/* ------------------------------------------------------------------ */
/* Untrusted-data helpers: tool args and outputs are model/tool data. */
/* ------------------------------------------------------------------ */

const isRecord = (v: unknown): v is Record<string, unknown> =>
	typeof v === 'object' && v !== null && !Array.isArray(v);

const str = (v: unknown): string | undefined =>
	typeof v === 'string' ? v : undefined;

const num = (v: unknown): number | undefined =>
	typeof v === 'number' && Number.isFinite(v) ? v : undefined;

const truncate = (text: string, max: number): string =>
	text.length > max ? `${text.slice(0, max).trimEnd()}…` : text;

const formatValue = (v: unknown): string => {
	if (typeof v === 'string') return v;
	try {
		return JSON.stringify(v) ?? String(v);
	} catch {
		return String(v);
	}
};

const plural = (n: number, word: string): string =>
	`${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;

/* ------------------------------------------------------------------ */
/* Building blocks                                                     */
/* ------------------------------------------------------------------ */

function meta(el: HTMLElement, text: string): void {
	el.createDiv({ cls: 'antidian-tool-detail-meta', text });
}

function noteList(
	el: HTMLElement,
	paths: string[],
	opts: ToolDetailOptions,
	label = (p: string) => p.replace(/\.md$/, '').split('/').pop() || p,
): void {
	const list = el.createDiv({ cls: 'antidian-tool-detail-list' });
	for (const path of paths.slice(0, MAX_LIST_ITEMS)) {
		const item = list.createSpan({
			cls: 'antidian-tool-detail-note',
			text: label(path),
		});
		bindNoteLink(opts.app, item, { path, hoverParent: opts.hoverParent });
	}
	if (paths.length > MAX_LIST_ITEMS) {
		list.createSpan({
			cls: 'antidian-tool-detail-context',
			text: `+${paths.length - MAX_LIST_ITEMS} more`,
		});
	}
}

function rawData(el: HTMLElement, input: ToolDetailInput): void {
	const pre = el.createEl('pre', { cls: 'antidian-tool-detail-raw' });
	const payload: Record<string, unknown> = { args: input.args ?? {} };
	if (input.output !== undefined) payload.output = input.output;
	let text: string;
	try {
		text = JSON.stringify(payload, null, 2);
	} catch {
		text = '(tool data could not be serialized)';
	}
	pre.setText(truncate(text, RAW_MAX_CHARS));
}

/* ------------------------------------------------------------------ */
/* Per-tool summaries                                                  */
/* ------------------------------------------------------------------ */

/**
 * A staged edit shows its real diff (from the ChangeSet diff, attached when
 * the reply finishes); this is the one place changes are reviewed.
 */
function mutationDetail(input: ToolDetailInput, opts: ToolDetailOptions): Renderer | null {
	const output = isRecord(input.output) ? input.output : undefined;
	if (output?.blockedByPlanMode) {
		return (el) => meta(el, 'Not staged: Plan mode is read-only.');
	}
	const fileDiff = input.fileDiff;
	if (!fileDiff) return null;
	return (el) => (opts.renderDiff ? opts.renderDiff(el, fileDiff) : renderFileDiff(el, fileDiff));
}

/** Detail for read/list tools, from their output (only once finished). */
function resultDetail(input: ToolDetailInput, opts: ToolDetailOptions): Renderer | null {
	if (input.status !== 'done') return null;
	const output = input.output;
	// If no result was saved (e.g. replayed turn without stored output),
	// keep the row compact without an expand button.
	if (output === undefined) return null;

	switch (input.toolName) {
		case 'read_note':
			// Plain reads don't need an expandable detail panel; errors and raw
			// debug mode are still handled by buildToolDetail.
			return null;
		case 'get_note_outline': {
			if (!isRecord(output)) return null;
			// `## Heading (line 3)` strings; turns saved before were objects.
			const headings = Array.isArray(output.headings)
				? output.headings
						.map(parseHeading)
						.filter((h): h is NonNullable<ReturnType<typeof parseHeading>> => h !== null)
				: [];
			const tags = Array.isArray(output.tags) ? output.tags.length : 0;
			const links = Array.isArray(output.outgoingLinks) ? output.outgoingLinks.length : 0;
			const backlinks = Array.isArray(output.backlinks) ? output.backlinks.length : 0;
			return (el) => {
				meta(
					el,
					[
						plural(headings.length, 'heading'),
						plural(num(output.charCount) ?? 0, 'char'),
						plural(tags, 'tag'),
						plural(links, 'link'),
						plural(backlinks, 'backlink'),
					].join(' · '),
				);
				const list = el.createDiv({ cls: 'antidian-tool-detail-outline' });
				for (const h of headings.slice(0, 12)) {
					const level = Math.min(Math.max(h.level, 1), 6);
					const item = list.createDiv({
						cls: 'antidian-tool-detail-outline-item',
						text: h.heading,
					});
					item.setCssProps({ '--antidian-outline-level': String(level - 1) });
				}
				if (headings.length > 12) {
					list.createDiv({
						cls: 'antidian-tool-detail-context',
						text: `+${headings.length - 12} more`,
					});
				}
			};
		}
		case 'get_vault_overview': {
			if (!isRecord(output)) return null;
			const totalNotes = num(output.totalNotes) ?? 0;
			const foldersRec = isRecord(output.folders) ? output.folders : undefined;
			const tagsRec = isRecord(output.tags) ? output.tags : undefined;
			const propsRec = isRecord(output.properties) ? output.properties : undefined;

			const summaryParts = [plural(totalNotes, 'note')];
			if (foldersRec) {
				summaryParts.push(plural(num(foldersRec.totalFolders) ?? 0, 'folder'));
			}
			if (tagsRec) {
				summaryParts.push(plural(num(tagsRec.totalUniqueTags) ?? 0, 'tag'));
			}
			if (propsRec) {
				const propCount = num(propsRec.totalUniqueProperties) ?? 0;
				summaryParts.push(
					`${propCount.toLocaleString()} ${propCount === 1 ? 'property' : 'properties'}`,
				);
			}

			const chips: string[] = [];
			const folderItems = Array.isArray(foldersRec?.items)
				? foldersRec.items.filter(isRecord)
				: [];
			const tagItems = Array.isArray(tagsRec?.items)
				? tagsRec.items.filter(isRecord)
				: [];
			const propItems = Array.isArray(propsRec?.items)
				? propsRec.items.filter(isRecord)
				: [];

			for (const f of folderItems.slice(0, 4)) {
				const p = str(f.path);
				const c = num(f.recursiveNotes);
				if (p && c !== undefined) chips.push(`${p} (${c})`);
			}
			for (const t of tagItems.slice(0, 4)) {
				const tag = str(t.tag);
				const c = num(t.totalCount);
				if (tag && c !== undefined) chips.push(`${tag} (${c})`);
			}
			for (const p of propItems.slice(0, 4)) {
				const key = str(p.key);
				const c = num(p.noteCount);
				if (key && c !== undefined) chips.push(`${key} (${c})`);
			}

			return (el) => {
				meta(el, summaryParts.join(' · '));
				if (chips.length > 0) {
					const list = el.createDiv({ cls: 'antidian-tool-detail-list' });
					for (const chip of chips.slice(0, MAX_LIST_ITEMS)) {
						list.createSpan({
							cls: 'antidian-tool-detail-context',
							text: chip,
						});
					}
				}
			};
		}
		case 'list_notes': {
			const notes = Array.isArray(output)
				? output.filter(isRecord).map((n) => str(n.path)).filter((p): p is string => !!p)
				: [];
			return (el) => {
				meta(el, notes.length ? plural(notes.length, 'note') : 'No notes matched');
				if (notes.length) noteList(el, notes, opts);
			};
		}
		case 'inspect_links': {
			if (output === null) {
				return (el) => meta(el, 'Note not found');
			}
			if (!isRecord(output)) return null;
			if (output.mode === 'note') {
				const outgoing = Array.isArray(output.outgoing)
					? output.outgoing.filter(isRecord)
					: [];
				const unresolved = Array.isArray(output.unresolved)
					? output.unresolved.filter(isRecord)
					: [];
				const embeds = Array.isArray(output.embeds)
					? output.embeds.filter(isRecord)
					: [];
				const backlinks = Array.isArray(output.backlinks)
					? output.backlinks.filter(isRecord)
					: [];
				const totalBacklinks = num(output.totalBacklinks) ?? backlinks.length;
				const neighborhood = Array.isArray(output.neighborhood)
					? output.neighborhood.length
					: undefined;
				const unlinked = Array.isArray(output.unlinkedMentions)
					? output.unlinkedMentions.length
					: undefined;

				const summary = [
					plural(outgoing.length, 'link'),
					...(unresolved.length > 0
						? [`${unresolved.length.toLocaleString()} unresolved`]
						: []),
					...(embeds.length > 0 ? [plural(embeds.length, 'embed')] : []),
					plural(totalBacklinks, 'backlink'),
					...(neighborhood !== undefined
						? [plural(neighborhood, '2-hop neighbor')]
						: []),
					...(unlinked !== undefined
						? [plural(unlinked, 'unlinked mention')]
						: []),
				].join(' · ');

				const backlinkPaths = backlinks
					.map((b) => str(b.path))
					.filter((p): p is string => !!p);
				const outgoingPaths = outgoing
					.map((o) => str(o.path))
					.filter((p): p is string => !!p);
				const displayPaths = backlinkPaths.length > 0 ? backlinkPaths : outgoingPaths;

				return (el) => {
					meta(el, summary);
					if (displayPaths.length > 0) noteList(el, displayPaths, opts);
				};
			}
			if (output.mode === 'vault') {
				if (output.view === 'unresolved') {
					const totalTargets = num(output.totalTargets) ?? 0;
					const totalOccurrences = num(output.totalOccurrences) ?? 0;
					const items = Array.isArray(output.items)
						? output.items.filter(isRecord)
						: [];
					return (el) => {
						meta(
							el,
							totalTargets
								? `${plural(totalTargets, 'unresolved link')} · ${plural(totalOccurrences, 'reference')}`
								: 'No unresolved links',
						);
						if (items.length > 0) {
							const list = el.createDiv({ cls: 'antidian-tool-detail-list' });
							for (const item of items.slice(0, MAX_LIST_ITEMS)) {
								const target = str(item.target);
								if (!target) continue;
								const count = num(item.count) ?? 1;
								list.createSpan({
									cls: 'antidian-tool-detail-context',
									text: `${target} (${count})`,
								});
							}
							if (items.length > MAX_LIST_ITEMS) {
								list.createSpan({
									cls: 'antidian-tool-detail-context',
									text: `+${items.length - MAX_LIST_ITEMS} more`,
								});
							}
						}
					};
				}
				if (output.view === 'orphans') {
					const totalOrphans = num(output.totalOrphans) ?? 0;
					const notes = Array.isArray(output.notes)
						? output.notes.filter((p): p is string => typeof p === 'string' && !!p)
						: [];
					return (el) => {
						meta(
							el,
							totalOrphans
								? plural(totalOrphans, 'orphan note')
								: 'No orphan notes',
						);
						if (notes.length > 0) noteList(el, notes, opts);
					};
				}
				if (output.view === 'hubs') {
					const items = Array.isArray(output.items)
						? output.items.filter(isRecord)
						: [];
					const paths = items
						.map((i) => str(i.path))
						.filter((p): p is string => !!p);
					const totalConnected = num(output.totalConnectedNotes) ?? paths.length;
					return (el) => {
						meta(
							el,
							paths.length > 0
								? plural(totalConnected, 'connected note')
								: 'No connected notes',
						);
						if (paths.length > 0) noteList(el, paths, opts);
					};
				}
			}
			return null;
		}
		case 'search_notes':
		case 'web_search':
		case 'search_web':
			// Sources are listed under the row; only an empty result needs saying.
			return input.sourceCount === 0 ? (el) => meta(el, 'No results') : null;
		case 'list_skills': {
			const skills = Array.isArray(output) ? output.filter(isRecord) : [];
			return (el) => {
				if (!skills.length) {
					meta(el, 'No skills');
					return;
				}
				for (const skill of skills.slice(0, MAX_LIST_ITEMS)) {
					const row = el.createDiv({ cls: 'antidian-tool-detail-skill' });
					row.createSpan({ cls: 'antidian-tool-detail-prop-key', text: str(skill.name) ?? '' });
					row.createSpan({
						cls: 'antidian-tool-detail-context',
						text: truncate(str(skill.description) ?? '', PREVIEW_CHARS),
					});
				}
			};
		}
		case 'load_skill': {
			if (!isRecord(output) || output.error) return null;
			const description = str(output.description);
			return description ? (el) => meta(el, truncate(description, PREVIEW_CHARS * 2)) : null;
		}
		case 'ask_question': {
			const outcome = parseAskQuestionOutcome(input.args, output);
			if (!outcome) return null;
			if (outcome.action === 'decline') {
				return (el) => meta(el, 'Skipped by user');
			}
			if (outcome.action === 'cancel') {
				return (el) => meta(el, 'Cancelled');
			}
			if (outcome.answers.length === 0) return null;
			return (el) => {
				const list = el.createDiv({ cls: 'antidian-question-summary-list' });
				for (const item of outcome.answers) {
					const row = list.createDiv({ cls: 'antidian-question-summary-row' });
					row.createDiv({
						cls: 'antidian-question-summary-q',
						text: item.question,
					});
					row.createDiv({
						cls: 'antidian-question-summary-a',
						text: item.answer,
					});
				}
			};
		}
		default:
			return null;
	}
}

/** Unknown tools: the arguments are the best summary available. */
function fallbackDetail(input: ToolDetailInput): Renderer | null {
	const entries = Object.entries(input.args ?? {}).filter(([k]) => k !== 'path');
	if (entries.length === 0) return null;
	return (el) => {
		const box = el.createDiv({ cls: 'antidian-tool-detail-props' });
		for (const [key, value] of entries) {
			box.createSpan({ cls: 'antidian-tool-detail-prop-key', text: key });
			box.createSpan({ text: truncate(formatValue(value), PREVIEW_CHARS) });
		}
	};
}

const KNOWN_TOOLS = new Set([
	...MUTATING_TOOLS,
	'read_note',
	'get_note_outline',
	'inspect_links',
	'get_vault_overview',
	'get_daily_note',
	'get_template',
	'list_notes',
	'search_notes',
	'web_search',
	'search_web',
	'list_skills',
	'load_skill',
	'ask_question',
]);

/**
 * Returns a renderer for the row's detail panel, or null when there is
 * nothing worth showing (the row then isn't expandable).
 */
export function buildToolDetail(
	input: ToolDetailInput,
	opts: ToolDetailOptions,
): Renderer | null {
	const isMutation = MUTATING_TOOLS.has(input.toolName);
	const summary = input.error
		? null
		: isMutation
			? mutationDetail(input, opts)
			: KNOWN_TOOLS.has(input.toolName)
				? resultDetail(input, opts)
				: fallbackDetail(input);
	if (!input.error && !summary && !opts.showRaw) return null;

	return (el) => {
		if (input.error) {
			el.createDiv({ cls: 'antidian-tool-detail-error', text: input.error });
		}
		summary?.(el);
		if (opts.showRaw) rawData(el, input);
	};
}

