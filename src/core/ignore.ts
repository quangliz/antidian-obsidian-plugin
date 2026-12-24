/**
 * `.antidianignore`: the files and folders the user keeps from the agent, in a
 * file at the vault root with the syntax of `.gitignore`. Pure; the Obsidian
 * adapter reads the file and everything that hands vault content to the model
 * asks `ignores` first.
 */

import ignore, { type Ignore } from 'ignore';
import type { ActiveContext } from './types/context';
import type { LinkAdjacencyMap } from './link-graph';

/** The rules file, at the vault root. */
export const IGNORE_FILE = '.antidianignore';

/** Hides every file: used when the rules exist but cannot be read. */
export const IGNORE_EVERYTHING = '*';

/** Tells whether a vault path is kept from the agent. */
export interface IgnoreMatcher {
	ignores(path: string): boolean;
}

/**
 * The rules of one version of the file. Matching ignores case, since
 * `private/` and `Private/` are one folder on most desktops, and Unicode form,
 * since macOS may spell accented names in another one than the user typed.
 */
export class IgnoreRules implements IgnoreMatcher {
	private readonly matcher: Ignore;
	/** Answers by path as given: one `inspect_links` asks about every link of the vault. */
	private readonly known = new Map<string, boolean>();

	constructor(text = '') {
		this.matcher = ignore()
			.add(text.replace(/^\uFEFF/, '').normalize('NFC'))
			// Last, so no rule can undo it: the agent neither reads nor edits its own limits.
			.add(`/${IGNORE_FILE}*`);
	}

	ignores(path: string): boolean {
		let ignored = this.known.get(path);
		if (ignored === undefined) {
			ignored = this.matches(path);
			this.known.set(path, ignored);
		}
		return ignored;
	}

	private matches(path: string): boolean {
		const clean = path
			.normalize('NFC')
			.replace(/\\/g, '/')
			.split('/')
			.filter((segment) => segment !== '' && segment !== '.')
			.join('/');
		// Paths that leave the vault are refused elsewhere; the matcher throws on them.
		return ignore.isPathValid(clean) && this.matcher.ignores(clean);
	}
}

/** Most files named in the warning of `describeIgnored`. */
const MAX_NAMED = 3;

/**
 * What the rules hide of `files`, for the settings. `cliFiles` are those `agy`
 * reads itself: the rules cannot keep them from the model, so matching ones get
 * a warning and do not count as hidden.
 */
export function describeIgnored(
	rules: IgnoreMatcher,
	files: readonly string[],
	cliFiles: readonly string[],
): { count: string; warning: string | null } {
	const stillRead = cliFiles.filter((path) => rules.ignores(path));
	const hidden = files.filter((path) => rules.ignores(path) && !stillRead.includes(path)).length;
	const more = stillRead.length - MAX_NAMED;
	const names = stillRead.slice(0, MAX_NAMED).join(', ') + (more > 0 ? `, and ${more} more` : '');
	return {
		count: `Hides ${hidden} of ${files.length} files from the agent.`,
		warning: names
			? `Not hidden: ${names}. The Antigravity CLI reads ${stillRead.length === 1 ? 'this file' : 'these files'} itself, whatever the patterns say.`
			: null,
	};
}

/** A file or folder and where the vault has it. */
export interface VaultPath {
	path: string;
	folder: boolean;
}

/** A file or folder that got another name or place. */
export interface PathRename {
	from: string;
	to: string;
	folder: boolean;
}

/**
 * The rules after `renames`, the way links in notes follow a file: a line that
 * names a renamed file or folder, or something in it, names the new path. Lines
 * that match by wildcard stay as they are. `paths` is the vault after them.
 */
export function followRenames(text: string, renames: readonly PathRename[], paths: readonly VaultPath[]): string {
	return renames.reduce(
		(current, rename) =>
			current
				.split('\n')
				.flatMap((line) => followRename(line, rename, paths, current))
				.join('\n'),
		text,
	);
}

/** The line, or lines, to put in place of `line`; `text` is all the rules. */
function followRename(line: string, rename: PathRename, paths: readonly VaultPath[], text: string): string[] {
	const parts = /^(\uFEFF?)(!?)(\/?)(.*?)(\/?)(\s*)$/.exec(line);
	if (!parts) return [line];
	const [, bom = '', not = '', root = '', body = '', foldersOnly = '', end = ''] = parts;
	if (!body || (!not && !root && body.startsWith('#'))) return [line];

	const segments = body.split('/');
	const from = rename.from.split('/');
	const to = rename.to.split('/');
	// Without a slash before its end, a pattern matches the name in any folder.
	const byName = !root && segments.length === 1;
	const named = byName ? from.slice(-1) : from;
	if (!named.every((name, i) => sameName(literalSegment(segments[i]), name))) return [line];

	const rest = segments.slice(named.length);
	if (rest.length === 0 && !rename.folder) {
		if (foldersOnly) return [line];
		// Only the user can move a hidden file. The agent can move a visible one, which must not change what a line hides.
		if (!not && !new IgnoreRules(text).ignores(rename.from)) return [line];
	}

	const write = (pattern: string[], lead: string) => {
		const written = pattern.map((name) => name.replace(/[\\*[]/g, '\\$&')).join('/');
		return `${not}${lead || (/^[!#]/.test(written) ? '\\' : '')}${written}${rest.length ? `/${rest.join('/')}` : ''}${foldersOnly}${end}`;
	};
	const fullPath = () => write(to, root || (to.length + rest.length === 1 ? '/' : ''));
	if (!byName) return [bom + fullPath()];

	const newName = to.slice(-1);
	const isNamed = (name: string | undefined) =>
		paths.some(
			({ path, folder }) =>
				path !== rename.to && (folder || !foldersOnly) && sameName(path.split('/').pop(), name),
		);
	if (sameName(named[0], newName[0])) return [line];
	// As Obsidian shortens links: the name alone if nothing else has it. An exception never lets in more than its file.
	const followed = not || isNamed(newName[0]) ? fullPath() : write(newName, '');
	return isNamed(named[0]) ? [line, followed] : [bom + followed];
}

/** The name a pattern segment stands for; undefined if it has wildcards. A `?` stands for itself, as in a pasted name. */
function literalSegment(segment: string | undefined): string | undefined {
	const literal = segment?.replace(/\\(.)/g, '');
	return literal === undefined || /[*[]/.test(literal) ? undefined : segment?.replace(/\\(.)/g, '$1');
}

function sameName(a: string | undefined, b: string | undefined): boolean {
	return a !== undefined && b !== undefined && a.normalize('NFC').toLowerCase() === b.normalize('NFC').toLowerCase();
}

/** What the model is told when it names a path the rules match (whether or not the file exists). */
export function ignoredPathMessage(path: string): string {
	return `"${path}" is excluded by the vault's ${IGNORE_FILE}: the user keeps it from you. Don't look for its content another way or work around it; say so if the task needs it.`;
}

/** The link map without links from or to ignored files. */
export function withoutIgnoredLinks(links: LinkAdjacencyMap, rules: IgnoreMatcher): LinkAdjacencyMap {
	const visible: LinkAdjacencyMap = {};
	for (const [source, targets] of Object.entries(links)) {
		if (rules.ignores(source)) continue;
		const all = Object.entries(targets ?? {});
		const kept = all.filter(([target]) => !rules.ignores(target));
		visible[source] = kept.length === all.length ? targets : Object.fromEntries(kept);
	}
	return visible;
}

/**
 * The context without anything from ignored files. An ignored open file is
 * still named in `ignoredFile`, for the composer to say why it is left out.
 */
export function withoutIgnoredContext(context: ActiveContext, rules: IgnoreMatcher): ActiveContext {
	const { activeFile, canvasSelection, excalidrawSelection } = context;
	const visible: ActiveContext = {
		...context,
		openFiles: context.openFiles?.filter((path) => !rules.ignores(path)),
	};
	if (activeFile && rules.ignores(activeFile)) {
		visible.ignoredFile = activeFile;
		visible.activeFile = undefined;
		visible.selection = undefined;
		visible.cursor = undefined;
	}
	if (canvasSelection && rules.ignores(canvasSelection.canvasPath)) visible.canvasSelection = undefined;
	if (excalidrawSelection && rules.ignores(excalidrawSelection.filePath)) visible.excalidrawSelection = undefined;
	return visible;
}
