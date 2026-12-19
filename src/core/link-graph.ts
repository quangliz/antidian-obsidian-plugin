/**
 * Pure vault link graph algorithms, backlink snippet extraction, and opt-in
 * unlinked mention matching. Zero Obsidian SDK imports.
 */

import type {
	BacklinkContext,
	EmbedLinkItem,
	HubNoteItem,
	InspectLinksParams,
	LinkGraphView,
	NeighborhoodLink,
	OutgoingLinkItem,
	UnlinkedMention,
	UnresolvedLinkItem,
	UnresolvedTargetSummary,
	VaultLinksResult,
} from './types/vault';

export const DEFAULT_LINK_GRAPH_LIMIT = 20;
export const MAX_LINK_GRAPH_LIMIT = 50;
export const MIN_UNLINKED_MENTION_TERM_LENGTH = 3;
export const MAX_UNRESOLVED_REFERENCED_BY = 10;
export const MAX_NEIGHBORHOOD_VIA = 5;
export const SNIPPET_MAX_CHARS = 180;
export const MAX_UNLINKED_SCAN_FILES = 300;
export const MAX_UNLINKED_SCAN_MS = 1500;

export type LinkAdjacencyMap = Record<string, Record<string, number>>;

export interface InspectLinksInput {
	path?: unknown;
	view?: unknown;
	folder?: unknown;
	depth?: unknown;
	includeUnlinkedMentions?: unknown;
	limit?: unknown;
}

export interface ParsedInspectLinksParams extends InspectLinksParams {
	depth: 1 | 2;
	includeUnlinkedMentions: boolean;
	limit: number;
}

export interface HeadingLine {
	heading: string;
	/** 0-based line number. */
	line: number;
}

const VALID_VIEWS = new Set<LinkGraphView>(['unresolved', 'orphans', 'hubs']);
const WORD_CHAR_RE = /[\p{L}\p{N}_]/u;
const ATX_HEADING_RE = /^ {0,3}#{1,6}\s+(.+?)(?:\s+#+)?\s*$/;
const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})/;

export function clampLinkGraphLimit(raw?: number): number {
	if (typeof raw !== 'number' || !Number.isFinite(raw)) {
		return DEFAULT_LINK_GRAPH_LIMIT;
	}
	return Math.min(Math.max(Math.trunc(raw), 1), MAX_LINK_GRAPH_LIMIT);
}

/**
 * Validates and normalizes untrusted model arguments for `inspect_links`.
 * Throws a clear error when mode selection or arguments are malformed.
 */
export function parseInspectLinksParams(
	input: InspectLinksInput,
): ParsedInspectLinksParams {
	const rawPath =
		typeof input?.path === 'string' && input.path.trim()
			? input.path.trim()
			: undefined;

	let view: LinkGraphView | undefined;
	if (input?.view !== undefined && input?.view !== null && input?.view !== '') {
		if (
			typeof input.view !== 'string' ||
			!VALID_VIEWS.has(input.view as LinkGraphView)
		) {
			const label =
				typeof input.view === 'string' ? `"${input.view}"` : typeof input.view;
			throw new Error(
				`Invalid view ${label}. Use "unresolved", "orphans", or "hubs".`,
			);
		}
		view = input.view as LinkGraphView;
	}

	if (rawPath && view) {
		throw new Error('Specify either "path" or "view", not both.');
	}
	if (!rawPath && !view) {
		throw new Error(
			'Specify either "path" (to inspect a note) or "view" ("unresolved", "orphans", or "hubs").',
		);
	}

	const folder =
		typeof input?.folder === 'string' && input.folder.trim()
			? input.folder.trim()
			: undefined;

	let depth: 1 | 2 = 1;
	if (input?.depth !== undefined && input?.depth !== null) {
		if (input.depth !== 1 && input.depth !== 2) {
			throw new Error('depth must be 1 or 2.');
		}
		depth = input.depth;
	}

	const includeUnlinkedMentions = input?.includeUnlinkedMentions === true;
	const limit = clampLinkGraphLimit(
		typeof input?.limit === 'number' ? input.limit : undefined,
	);

	return {
		path: rawPath,
		view,
		folder,
		depth,
		includeUnlinkedMentions,
		limit,
	};
}

export function normalizeFolderPrefix(folder?: string): string {
	return folder
		? folder.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').toLowerCase()
		: '';
}

export function isPathInFolder(
	notePath: string,
	folderPrefixLower: string,
): boolean {
	if (!folderPrefixLower) return true;
	const lower = notePath.toLowerCase();
	return lower.startsWith(`${folderPrefixLower}/`) || lower === folderPrefixLower;
}

/** Strips any `#heading` or `#^block` subpath from a linktext. */
export function stripLinkSubpath(linktext: string): string {
	const hashIdx = linktext.indexOf('#');
	return (hashIdx >= 0 ? linktext.slice(0, hashIdx) : linktext).trim();
}

export function deduplicateEmbeds(
	embeds: readonly EmbedLinkItem[],
): EmbedLinkItem[] {
	const seen = new Set<string>();
	const result: EmbedLinkItem[] = [];
	for (const embed of embeds) {
		const key = `${embed.link}\0${embed.resolvedPath ?? ''}`;
		if (seen.has(key)) continue;
		seen.add(key);
		result.push(embed);
	}
	return result;
}

/**
 * Extracts sorted resolved and unresolved outgoing links for a single note,
 * excluding self-links and non-positive counts.
 */
export function getNoteOutgoingLinks(
	notePath: string,
	resolvedLinks: LinkAdjacencyMap,
	unresolvedLinks: LinkAdjacencyMap,
): { outgoing: OutgoingLinkItem[]; unresolved: UnresolvedLinkItem[] } {
	const outgoing: OutgoingLinkItem[] = [];
	const resolvedTargets = resolvedLinks[notePath];
	if (resolvedTargets) {
		for (const [targetPath, count] of Object.entries(resolvedTargets)) {
			if (targetPath === notePath || !count || count <= 0) continue;
			outgoing.push({ path: targetPath, count });
		}
	}
	outgoing.sort((a, b) => b.count - a.count || a.path.localeCompare(b.path));

	const unresolved: UnresolvedLinkItem[] = [];
	const unresolvedTargets = unresolvedLinks[notePath];
	if (unresolvedTargets) {
		for (const [target, count] of Object.entries(unresolvedTargets)) {
			if (!target || !count || count <= 0) continue;
			unresolved.push({ target, count });
		}
	}
	unresolved.sort(
		(a, b) => b.count - a.count || a.target.localeCompare(b.target),
	);

	return { outgoing, unresolved };
}

/**
 * Returns all notes with resolved links pointing to `targetPath` (excluding
 * self-links), ranked by link count descending then path ascending.
 */
export function getRankedBacklinks(
	targetPath: string,
	resolvedLinks: LinkAdjacencyMap,
): Array<{ path: string; count: number }> {
	const backlinks: Array<{ path: string; count: number }> = [];
	for (const [sourcePath, targets] of Object.entries(resolvedLinks)) {
		if (sourcePath === targetPath || !targets) continue;
		if (!Object.prototype.hasOwnProperty.call(targets, targetPath)) continue;
		const count = targets[targetPath] ?? 0;
		if (count > 0) {
			backlinks.push({ path: sourcePath, count });
		}
	}
	backlinks.sort((a, b) => b.count - a.count || a.path.localeCompare(b.path));
	return backlinks;
}

function buildIncomingMap(
	resolvedLinks: LinkAdjacencyMap,
): Map<string, Set<string>> {
	const incoming = new Map<string, Set<string>>();
	for (const [sourcePath, targets] of Object.entries(resolvedLinks)) {
		if (!targets) continue;
		for (const [targetPath, count] of Object.entries(targets)) {
			if (targetPath === sourcePath || !count || count <= 0) continue;
			let sources = incoming.get(targetPath);
			if (!sources) {
				sources = new Set<string>();
				incoming.set(targetPath, sources);
			}
			sources.add(sourcePath);
		}
	}
	return incoming;
}

/**
 * Computes the 2-hop neighborhood around `targetPath` (notes reachable in 2
 * undirected hops that are neither `targetPath` nor its direct 1-hop links),
 * ranked by the number of shared 1-hop intermediate notes.
 */
export function computeTwoHopNeighborhood(
	targetPath: string,
	resolvedLinks: LinkAdjacencyMap,
	limit = DEFAULT_LINK_GRAPH_LIMIT,
): { neighborhood: NeighborhoodLink[]; truncated: boolean } {
	const cappedLimit = clampLinkGraphLimit(limit);
	const incomingMap = buildIncomingMap(resolvedLinks);

	const direct = new Set<string>([targetPath]);
	const oneHop = new Set<string>();

	const outTargets = resolvedLinks[targetPath];
	if (outTargets) {
		for (const [t, count] of Object.entries(outTargets)) {
			if (t !== targetPath && count > 0) {
				oneHop.add(t);
				direct.add(t);
			}
		}
	}
	const inSources = incomingMap.get(targetPath);
	if (inSources) {
		for (const s of inSources) {
			if (s !== targetPath) {
				oneHop.add(s);
				direct.add(s);
			}
		}
	}

	const twoHop = new Map<
		string,
		{ via: Set<string>; hasOutgoing: boolean; hasIncoming: boolean }
	>();

	const record = (
		neighborPath: string,
		midPath: string,
		dir: 'outgoing' | 'incoming',
	) => {
		if (direct.has(neighborPath)) return;
		let entry = twoHop.get(neighborPath);
		if (!entry) {
			entry = { via: new Set<string>(), hasOutgoing: false, hasIncoming: false };
			twoHop.set(neighborPath, entry);
		}
		entry.via.add(midPath);
		if (dir === 'outgoing') entry.hasOutgoing = true;
		else entry.hasIncoming = true;
	};

	for (const mid of oneHop) {
		const midOut = resolvedLinks[mid];
		if (midOut) {
			for (const [n, count] of Object.entries(midOut)) {
				if (n !== mid && count > 0) {
					record(n, mid, 'outgoing');
				}
			}
		}
		const midIn = incomingMap.get(mid);
		if (midIn) {
			for (const s of midIn) {
				if (s !== mid) {
					record(s, mid, 'incoming');
				}
			}
		}
	}

	const ranked = Array.from(twoHop.entries()).map(([path, entry]) => {
		const direction: NeighborhoodLink['direction'] =
			entry.hasOutgoing && entry.hasIncoming
				? 'both'
				: entry.hasOutgoing
					? 'outgoing'
					: 'incoming';
		return {
			path,
			viaCount: entry.via.size,
			via: Array.from(entry.via).sort().slice(0, MAX_NEIGHBORHOOD_VIA),
			direction,
		};
	});

	ranked.sort(
		(a, b) => b.viaCount - a.viaCount || a.path.localeCompare(b.path),
	);

	const truncated = ranked.length > cappedLimit;
	const neighborhood: NeighborhoodLink[] = ranked
		.slice(0, cappedLimit)
		.map(({ path, via, direction }) => ({ path, via, direction }));

	return { neighborhood, truncated };
}

function countDistinctPositiveTargets(
	targets: Record<string, number> | undefined,
	excludeSelf?: string,
): number {
	if (!targets) return 0;
	let count = 0;
	for (const [target, n] of Object.entries(targets)) {
		if (excludeSelf && target === excludeSelf) continue;
		if (n > 0) count++;
	}
	return count;
}

export interface BuildVaultLinksOptions {
	view: LinkGraphView;
	folder?: string;
	limit?: number;
	notePaths: readonly string[];
	resolvedLinks: LinkAdjacencyMap;
	unresolvedLinks: LinkAdjacencyMap;
}

/**
 * Pure vault/folder link-graph summary for `unresolved`, `orphans`, or `hubs`.
 */
export function buildVaultLinksResult(
	options: BuildVaultLinksOptions,
): VaultLinksResult {
	const limit = clampLinkGraphLimit(options.limit);
	const folderPrefix = normalizeFolderPrefix(options.folder);
	const cleanFolder = options.folder
		? options.folder.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
		: undefined;
	const scopedNotes = options.notePaths.filter((p) =>
		isPathInFolder(p, folderPrefix),
	);

	if (options.view === 'unresolved') {
		const byTarget = new Map<string, { count: number; sources: Set<string> }>();
		let totalOccurrences = 0;

		for (const sourcePath of scopedNotes) {
			const targets = options.unresolvedLinks[sourcePath];
			if (!targets) continue;
			for (const [target, count] of Object.entries(targets)) {
				if (!target || !count || count <= 0) continue;
				totalOccurrences += count;
				let entry = byTarget.get(target);
				if (!entry) {
					entry = { count: 0, sources: new Set<string>() };
					byTarget.set(target, entry);
				}
				entry.count += count;
				entry.sources.add(sourcePath);
			}
		}

		const allItems: UnresolvedTargetSummary[] = Array.from(
			byTarget.entries(),
		).map(([target, entry]) => ({
			target,
			count: entry.count,
			noteCount: entry.sources.size,
			referencedBy: Array.from(entry.sources)
				.sort()
				.slice(0, MAX_UNRESOLVED_REFERENCED_BY),
		}));

		allItems.sort(
			(a, b) =>
				b.count - a.count ||
				b.noteCount - a.noteCount ||
				a.target.localeCompare(b.target),
		);

		const truncated = allItems.length > limit;
		return {
			mode: 'vault',
			view: 'unresolved',
			...(cleanFolder ? { folder: cleanFolder } : {}),
			totalTargets: allItems.length,
			totalOccurrences,
			...(truncated ? { truncated: true } : {}),
			items: allItems.slice(0, limit),
		};
	}

	const incomingMap = buildIncomingMap(options.resolvedLinks);

	if (options.view === 'orphans') {
		const orphans: string[] = [];
		for (const notePath of scopedNotes) {
			const inDeg = incomingMap.get(notePath)?.size ?? 0;
			if (inDeg > 0) continue;
			const outResolved = countDistinctPositiveTargets(
				options.resolvedLinks[notePath],
				notePath,
			);
			if (outResolved > 0) continue;
			const outUnresolved = countDistinctPositiveTargets(
				options.unresolvedLinks[notePath],
			);
			if (outUnresolved > 0) continue;
			orphans.push(notePath);
		}
		orphans.sort((a, b) => a.localeCompare(b));
		const truncated = orphans.length > limit;
		return {
			mode: 'vault',
			view: 'orphans',
			...(cleanFolder ? { folder: cleanFolder } : {}),
			totalOrphans: orphans.length,
			...(truncated ? { truncated: true } : {}),
			notes: orphans.slice(0, limit),
		};
	}

	// view === 'hubs'
	const hubs: HubNoteItem[] = [];
	for (const notePath of scopedNotes) {
		const inDegree = incomingMap.get(notePath)?.size ?? 0;
		const outDegree = countDistinctPositiveTargets(
			options.resolvedLinks[notePath],
			notePath,
		);
		const totalDegree = inDegree + outDegree;
		if (totalDegree > 0) {
			hubs.push({ path: notePath, inDegree, outDegree, totalDegree });
		}
	}
	hubs.sort(
		(a, b) =>
			b.totalDegree - a.totalDegree ||
			b.inDegree - a.inDegree ||
			a.path.localeCompare(b.path),
	);
	const truncated = hubs.length > limit;
	return {
		mode: 'vault',
		view: 'hubs',
		...(cleanFolder ? { folder: cleanFolder } : {}),
		totalConnectedNotes: hubs.length,
		...(truncated ? { truncated: true } : {}),
		items: hubs.slice(0, limit),
	};
}

/** Finds the end line index (exclusive) of leading YAML frontmatter, or 0 if none. */
export function findFrontmatterEndLine(lines: readonly string[]): number {
	if (lines.length === 0 || lines[0]?.trim() !== '---') return 0;
	for (let i = 1; i < lines.length; i++) {
		const trimmed = lines[i]?.trim();
		if (trimmed === '---' || trimmed === '...') {
			return i + 1;
		}
	}
	return 0;
}

/** Checks if a line closes an active fenced code block. */
function isFenceClose(line: string, fenceChar: string, fenceLen: number): boolean {
	const match = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
	if (!match) return false;
	const marker = match[1];
	return !!marker && marker[0] === fenceChar && marker.length >= fenceLen;
}

/** Extracts ATX markdown headings while ignoring YAML frontmatter and code fences. */
export function extractMarkdownHeadings(lines: readonly string[]): HeadingLine[] {
	const headings: HeadingLine[] = [];
	const startLine = findFrontmatterEndLine(lines);
	let fenceChar = '';
	let fenceLen = 0;

	for (let i = startLine; i < lines.length; i++) {
		const line = lines[i] ?? '';
		if (fenceChar) {
			if (isFenceClose(line, fenceChar, fenceLen)) {
				fenceChar = '';
				fenceLen = 0;
			}
			continue;
		}
		const fenceMatch = FENCE_OPEN_RE.exec(line);
		if (fenceMatch && fenceMatch[1]) {
			fenceChar = fenceMatch[1][0] ?? '';
			fenceLen = fenceMatch[1].length;
			continue;
		}
		const headingMatch = ATX_HEADING_RE.exec(line);
		if (headingMatch && headingMatch[1]) {
			headings.push({ heading: headingMatch[1].trim(), line: i });
		}
	}
	return headings;
}

export function findEnclosingHeading(
	headings: readonly HeadingLine[],
	lineIndex0: number,
): string | undefined {
	let current: string | undefined;
	for (const h of headings) {
		if (h.line <= lineIndex0) {
			current = h.heading;
		} else {
			break;
		}
	}
	return current;
}

/**
 * Formats a single-line snippet, centering around `matchStart` when the line
 * exceeds `maxChars`.
 */
export function buildLineSnippet(
	line: string,
	matchStart?: number,
	matchLength = 0,
	maxChars = SNIPPET_MAX_CHARS,
): string {
	const trimmed = line.trim();
	if (trimmed.length <= maxChars) return trimmed;

	if (matchStart !== undefined && matchStart >= 0) {
		const leadingWs = line.length - line.trimStart().length;
		const relStart = Math.max(0, matchStart - leadingWs);
		const relEnd = Math.min(trimmed.length, relStart + Math.max(matchLength, 1));
		const half = Math.floor((maxChars - (relEnd - relStart)) / 2);
		let start = Math.max(0, relStart - Math.max(half, 20));
		let end = Math.min(trimmed.length, start + maxChars);
		if (end === trimmed.length) {
			start = Math.max(0, end - maxChars);
		}
		const prefix = start > 0 ? '…' : '';
		const suffix = end < trimmed.length ? '…' : '';
		return `${prefix}${trimmed.slice(start, end).trim()}${suffix}`;
	}

	return `${trimmed.slice(0, maxChars).trimEnd()}…`;
}

export interface ExtractBacklinkContextOptions {
	content: string;
	headings?: readonly HeadingLine[];
	/** 0-based line number of the link occurrence from MetadataCache. */
	matchLine?: number;
	/** 0-based column offset of the link occurrence from MetadataCache. */
	matchCol?: number;
	/** Frontmatter property key if the link only appears in YAML frontmatter. */
	frontmatterKey?: string;
	/** Raw link text from frontmatter if applicable. */
	frontmatterOriginal?: string;
	/** Fallback target path/basename when MetadataCache positions are unavailable. */
	targetPath?: string;
	targetBasename?: string;
}

/**
 * Extracts enclosing heading, 1-based line number, and trimmed snippet for a
 * backlink source note.
 */
export function extractBacklinkContext(
	options: ExtractBacklinkContextOptions,
): Pick<BacklinkContext, 'heading' | 'line' | 'snippet'> {
	const lines = options.content.split(/\r?\n/);
	const headings = options.headings ?? extractMarkdownHeadings(lines);

	if (
		options.matchLine !== undefined &&
		options.matchLine >= 0 &&
		options.matchLine < lines.length
	) {
		const rawLine = lines[options.matchLine] ?? '';
		const heading = findEnclosingHeading(headings, options.matchLine);
		const snippet = buildLineSnippet(rawLine, options.matchCol);
		return {
			...(heading ? { heading } : {}),
			line: options.matchLine + 1,
			...(snippet ? { snippet } : {}),
		};
	}

	if (options.frontmatterKey) {
		const fmEnd = findFrontmatterEndLine(lines);
		const keyLower = options.frontmatterKey.toLowerCase();
		const targetLower = options.frontmatterOriginal?.toLowerCase();
		for (let i = 1; i < fmEnd; i++) {
			const rawLine = lines[i] ?? '';
			const lower = rawLine.toLowerCase();
			if (
				(targetLower && lower.includes(targetLower)) ||
				lower.trimStart().startsWith(`${keyLower}:`)
			) {
				return {
					line: i + 1,
					snippet: buildLineSnippet(rawLine),
				};
			}
		}
		return {
			snippet: buildLineSnippet(
				options.frontmatterOriginal
					? `${options.frontmatterKey}: ${options.frontmatterOriginal}`
					: options.frontmatterKey,
			),
		};
	}

	// Fallback body scan when no MetadataCache position was supplied.
	const candidates = [
		options.targetPath?.replace(/\.md$/i, ''),
		options.targetPath,
		options.targetBasename,
	]
		.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
		.map((v) => v.toLowerCase());

	if (candidates.length > 0) {
		const startLine = findFrontmatterEndLine(lines);
		let fenceChar = '';
		let fenceLen = 0;

		for (let i = startLine; i < lines.length; i++) {
			const rawLine = lines[i] ?? '';
			if (fenceChar) {
				if (isFenceClose(rawLine, fenceChar, fenceLen)) {
					fenceChar = '';
					fenceLen = 0;
				}
				continue;
			}
			const fenceMatch = FENCE_OPEN_RE.exec(rawLine);
			if (fenceMatch && fenceMatch[1]) {
				fenceChar = fenceMatch[1][0] ?? '';
				fenceLen = fenceMatch[1].length;
				continue;
			}
			const lower = rawLine.toLowerCase();
			for (const cand of candidates) {
				const wikiIdx = lower.indexOf(`[[${cand}`);
				if (wikiIdx >= 0) {
					const heading = findEnclosingHeading(headings, i);
					return {
						...(heading ? { heading } : {}),
						line: i + 1,
						snippet: buildLineSnippet(rawLine, wikiIdx, cand.length + 4),
					};
				}
				const mdIdx = lower.indexOf(`(${cand}`);
				if (mdIdx >= 0) {
					const heading = findEnclosingHeading(headings, i);
					return {
						...(heading ? { heading } : {}),
						line: i + 1,
						snippet: buildLineSnippet(rawLine, mdIdx, cand.length + 2),
					};
				}
			}
		}
	}

	return {};
}

/**
 * Collects searchable title + alias terms for unlinked mention detection.
 * Skips terms shorter than 3 chars, deduplicates case-insensitively, and sorts
 * longest-first so more specific names match first.
 */
export function collectMentionTerms(
	basename: string,
	aliases?: readonly string[],
): string[] {
	const seen = new Set<string>();
	const terms: string[] = [];
	const candidates = [basename, ...(aliases ?? [])];

	for (const raw of candidates) {
		if (typeof raw !== 'string') continue;
		const cleaned = raw.trim();
		if (cleaned.length < MIN_UNLINKED_MENTION_TERM_LENGTH) continue;
		const key = cleaned.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		terms.push(cleaned);
	}

	terms.sort((a, b) => b.length - a.length || a.localeCompare(b));
	return terms;
}

/**
 * Masks inline code spans, wikilinks/embeds, markdown links/images, and URLs
 * with equal-length spaces so character offsets remain 1-to-1 with `line`.
 */
export function maskMarkdownLine(line: string): string {
	// Split by UTF-16 code units so indices match `string.length`, `indexOf`, and regex `.index`.
	const chars = line.split('');

	const maskRange = (start: number, end: number) => {
		for (let i = start; i < end && i < chars.length; i++) {
			chars[i] = ' ';
		}
	};

	// 1. Mask inline code spans (`...`, ``...``, etc.) using exact backtick-run matching.
	let idx = 0;
	while (idx < line.length) {
		if (line[idx] !== '`') {
			idx++;
			continue;
		}
		let runLen = 0;
		while (idx + runLen < line.length && line[idx + runLen] === '`') {
			runLen++;
		}
		const opener = '`'.repeat(runLen);
		let searchFrom = idx + runLen;
		let closeIdx = -1;
		while (searchFrom < line.length) {
			const pos = line.indexOf(opener, searchFrom);
			if (pos === -1) break;
			const beforeOk = pos === 0 || line[pos - 1] !== '`';
			const afterOk =
				pos + runLen >= line.length || line[pos + runLen] !== '`';
			if (beforeOk && afterOk) {
				closeIdx = pos + runLen;
				break;
			}
			searchFrom = pos + 1;
		}
		if (closeIdx !== -1) {
			maskRange(idx, closeIdx);
			idx = closeIdx;
		} else {
			idx += runLen;
		}
	}

	const afterCode = chars.join('');

	// 2. Mask wikilinks / wiki-embeds: [[...]] and ![[...]]
	const wikiRe = /!?\[\[[^\]]+\]\]/g;
	for (const m of afterCode.matchAll(wikiRe)) {
		if (m.index !== undefined) {
			maskRange(m.index, m.index + m[0].length);
		}
	}

	const afterWiki = chars.join('');

	// 3. Mask markdown links / images: [text](url) and ![alt](url)
	const mdLinkRe = /!?\[[^\]]*\]\([^)\n]*\)/g;
	for (const m of afterWiki.matchAll(mdLinkRe)) {
		if (m.index !== undefined) {
			maskRange(m.index, m.index + m[0].length);
		}
	}

	const afterMdLink = chars.join('');

	// 4. Mask autolinks (<https://...>) and bare URLs (https://...)
	const urlRe = /<https?:\/\/[^>\s]+>|https?:\/\/[^\s)>]+/gi;
	for (const m of afterMdLink.matchAll(urlRe)) {
		if (m.index !== undefined) {
			maskRange(m.index, m.index + m[0].length);
		}
	}

	return chars.join('');
}

function isWordChar(ch: string | undefined): boolean {
	return ch !== undefined && WORD_CHAR_RE.test(ch);
}

/**
 * Finds the first word-boundary match for any term in `maskedLine` (matching
 * case-insensitively without regex backtracking).
 */
function findTermInMaskedLine(
	maskedLineLower: string,
	terms: readonly { original: string; lower: string; startsWord: boolean; endsWord: boolean }[],
): { term: string; index: number; length: number } | null {
	for (const term of terms) {
		let from = 0;
		while (from <= maskedLineLower.length - term.lower.length) {
			const idx = maskedLineLower.indexOf(term.lower, from);
			if (idx === -1) break;
			const prevChar = idx > 0 ? maskedLineLower[idx - 1] : undefined;
			const nextChar =
				idx + term.lower.length < maskedLineLower.length
					? maskedLineLower[idx + term.lower.length]
					: undefined;
			const leftOk = !term.startsWord || !isWordChar(prevChar);
			const rightOk = !term.endsWord || !isWordChar(nextChar);
			if (leftOk && rightOk) {
				return { term: term.original, index: idx, length: term.lower.length };
			}
			from = idx + 1;
		}
	}
	return null;
}

/**
 * Scans a note's markdown content for the first unlinked mention of any term in
 * `terms`, skipping YAML frontmatter, fenced code blocks, inline code,
 * wikilinks, markdown links, and URLs.
 */
export function findFirstUnlinkedMention(
	content: string,
	terms: readonly string[],
): Omit<UnlinkedMention, 'path'> | null {
	const prepared = terms
		.filter((t) => t.trim().length >= MIN_UNLINKED_MENTION_TERM_LENGTH)
		.map((original) => {
			const lower = original.toLowerCase();
			return {
				original,
				lower,
				startsWord: isWordChar(lower[0]),
				endsWord: isWordChar(lower[lower.length - 1]),
			};
		});
	if (prepared.length === 0) return null;

	// Masking only turns characters into spaces, so any space-free piece of a
	// term that matches after masking is also in the raw text. A line (or
	// note) lacking each term's longest such piece can't match: skip it cheaply.
	const needles = prepared.map((term) =>
		term.lower.split(/\s+/).reduce((a, b) => (b.length > a.length ? b : a), ''),
	);
	const containsTerm = (textLower: string) =>
		needles.some((needle) => textLower.includes(needle));
	if (!containsTerm(content.toLowerCase())) return null;

	const lines = content.split(/\r?\n/);
	const startLine = findFrontmatterEndLine(lines);
	let fenceChar = '';
	let fenceLen = 0;
	let currentHeading: string | undefined;

	for (let i = startLine; i < lines.length; i++) {
		const rawLine = lines[i] ?? '';
		if (fenceChar) {
			if (isFenceClose(rawLine, fenceChar, fenceLen)) {
				fenceChar = '';
				fenceLen = 0;
			}
			continue;
		}
		const fenceMatch = FENCE_OPEN_RE.exec(rawLine);
		if (fenceMatch && fenceMatch[1]) {
			fenceChar = fenceMatch[1][0] ?? '';
			fenceLen = fenceMatch[1].length;
			continue;
		}

		const headingMatch = ATX_HEADING_RE.exec(rawLine);
		if (headingMatch && headingMatch[1]) {
			currentHeading = headingMatch[1].trim();
		}

		if (!containsTerm(rawLine.toLowerCase())) continue;
		const maskedLower = maskMarkdownLine(rawLine).toLowerCase();
		const hit = findTermInMaskedLine(maskedLower, prepared);
		if (hit) {
			return {
				matchedTerm: hit.term,
				...(currentHeading ? { heading: currentHeading } : {}),
				line: i + 1,
				snippet: buildLineSnippet(rawLine, hit.index, hit.length),
			};
		}
	}

	return null;
}
