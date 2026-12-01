/**
 * Pure vault taxonomy & discovery aggregation (folders, tags, frontmatter
 * properties). Zero Obsidian SDK imports and zero disk I/O.
 */

import { isPathInFolder, normalizeFolderPrefix } from './link-graph';
import type {
	FolderOverviewItem,
	PropertyOverviewItem,
	PropertySampleValue,
	PropertyValueType,
	TagOverviewItem,
	VaultOverviewParams,
	VaultOverviewResult,
	VaultOverviewSection,
} from './types/vault';

export const DEFAULT_OVERVIEW_DEPTH = 2;
export const MAX_OVERVIEW_DEPTH = 5;
export const DEFAULT_OVERVIEW_LIMIT = 30;
export const MAX_OVERVIEW_LIMIT = 100;
export const MIN_PROPERTY_SAMPLE_NOTES = 2;
export const MAX_PROPERTY_SAMPLES = 8;
export const MAX_PROPERTY_SAMPLE_CHARS = 60;

export const ALL_OVERVIEW_SECTIONS: readonly VaultOverviewSection[] = [
	'folders',
	'tags',
	'properties',
];

const VALID_SECTIONS = new Set<VaultOverviewSection>(ALL_OVERVIEW_SECTIONS);

const ISO_DATE_RE =
	/^(\d{4})-(\d{2})-(\d{2})(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

export interface VaultOverviewInput {
	folder?: unknown;
	depth?: unknown;
	sections?: unknown;
	limit?: unknown;
}

export interface ParsedVaultOverviewParams extends VaultOverviewParams {
	depth: number;
	sections: VaultOverviewSection[];
	limit: number;
}

export interface VaultOverviewNoteInput {
	path: string;
	/** Inline body tags from MetadataCache (with or without leading "#"). */
	inlineTags?: readonly string[];
	/** Raw YAML frontmatter object from MetadataCache. */
	frontmatter?: Record<string, unknown>;
}

export function clampOverviewDepth(raw?: number): number {
	if (typeof raw !== 'number' || !Number.isFinite(raw)) {
		return DEFAULT_OVERVIEW_DEPTH;
	}
	return Math.min(Math.max(Math.trunc(raw), 1), MAX_OVERVIEW_DEPTH);
}

export function clampOverviewLimit(raw?: number): number {
	if (typeof raw !== 'number' || !Number.isFinite(raw)) {
		return DEFAULT_OVERVIEW_LIMIT;
	}
	return Math.min(Math.max(Math.trunc(raw), 1), MAX_OVERVIEW_LIMIT);
}

/**
 * Validates and normalizes untrusted model arguments for `get_vault_overview`.
 * Throws a clear error when `sections` or `depth` is malformed.
 */
export function parseVaultOverviewParams(
	input?: VaultOverviewInput,
): ParsedVaultOverviewParams {
	const folder =
		typeof input?.folder === 'string' && input.folder.trim()
			? input.folder.trim()
			: undefined;

	let depth = DEFAULT_OVERVIEW_DEPTH;
	if (input?.depth !== undefined && input?.depth !== null) {
		if (typeof input.depth !== 'number' || !Number.isFinite(input.depth)) {
			throw new Error(
				`depth must be a number between 1 and ${MAX_OVERVIEW_DEPTH}.`,
			);
		}
		depth = clampOverviewDepth(input.depth);
	}

	let sections: VaultOverviewSection[] = [...ALL_OVERVIEW_SECTIONS];
	if (input?.sections !== undefined && input?.sections !== null) {
		if (!Array.isArray(input.sections) || input.sections.length === 0) {
			throw new Error(
				'sections must be a non-empty array containing "folders", "tags", and/or "properties".',
			);
		}
		const seen = new Set<VaultOverviewSection>();
		const parsedSections: VaultOverviewSection[] = [];
		for (const raw of input.sections) {
			if (
				typeof raw !== 'string' ||
				!VALID_SECTIONS.has(raw as VaultOverviewSection)
			) {
				const label = typeof raw === 'string' ? `"${raw}"` : typeof raw;
				throw new Error(
					`Invalid section ${label}. Use "folders", "tags", or "properties".`,
				);
			}
			const section = raw as VaultOverviewSection;
			if (!seen.has(section)) {
				seen.add(section);
				parsedSections.push(section);
			}
		}
		sections = parsedSections;
	}

	const limit = clampOverviewLimit(
		typeof input?.limit === 'number' ? input.limit : undefined,
	);

	return {
		folder,
		depth,
		sections,
		limit,
	};
}

/** Returns true if any segment of a vault path starts with "." (e.g. .obsidian, .git, .agents, .trash). */
export function isHiddenVaultPath(rawPath: string): boolean {
	const normalized = rawPath.trim().replace(/\\/g, '/');
	if (!normalized) return true;
	const segments = normalized.split('/').filter(Boolean);
	return segments.some((seg) => seg.startsWith('.'));
}

/**
 * Normalizes a single tag token to `#tag` (or `#parent/child`), stripping extra
 * leading `#` and outer `/`, and rejecting empty or whitespace-containing tokens.
 */
export function normalizeTag(raw: string): string | null {
	const trimmed = raw.trim();
	if (!trimmed) return null;
	const withoutHash = trimmed.replace(/^#+/, '');
	const cleaned = withoutHash
		.replace(/^\/+|\/+$/g, '')
		.replace(/\/{2,}/g, '/');
	if (!cleaned || /\s/.test(cleaned)) return null;
	return `#${cleaned}`;
}

function collectFrontmatterTagTokens(value: unknown, out: string[]): void {
	if (typeof value === 'string') {
		for (const token of value.split(/[\s,]+/)) {
			if (token) out.push(token);
		}
		return;
	}
	if (Array.isArray(value)) {
		for (const item of value) {
			if (typeof item === 'string') {
				for (const token of item.split(/[\s,]+/)) {
					if (token) out.push(token);
				}
			}
		}
	}
}

/**
 * Extracts and deduplicates normalized `#tags` from inline MetadataCache tags
 * and YAML frontmatter (`tags` / `tag`, case-insensitive, string or array).
 */
export function extractNoteTags(
	inlineTags?: readonly string[],
	frontmatter?: Record<string, unknown>,
): string[] {
	const seen = new Set<string>();
	const result: string[] = [];

	const add = (raw: string) => {
		const norm = normalizeTag(raw);
		if (!norm) return;
		const key = norm.toLowerCase();
		if (seen.has(key)) return;
		seen.add(key);
		result.push(norm);
	};

	if (inlineTags) {
		for (const raw of inlineTags) {
			if (typeof raw === 'string') add(raw);
		}
	}

	if (frontmatter) {
		const fmTokens: string[] = [];
		for (const [k, v] of Object.entries(frontmatter)) {
			const lower = k.toLowerCase();
			if (lower === 'tags' || lower === 'tag') {
				collectFrontmatterTagTokens(v, fmTokens);
			}
		}
		for (const token of fmTokens) {
			add(token);
		}
	}

	return result;
}

function isIsoDateString(value: string): boolean {
	const match = ISO_DATE_RE.exec(value);
	if (!match) return false;
	const month = Number(match[2]);
	const day = Number(match[3]);
	return month >= 1 && month <= 12 && day >= 1 && day <= 31;
}

/** Infers a concise schema type for a frontmatter property value. */
export function inferPropertyValueType(value: unknown): PropertyValueType {
	if (value === null || value === undefined) return 'null';
	if (typeof value === 'boolean') return 'boolean';
	if (typeof value === 'number') return 'number';
	if (value instanceof Date) return 'date';
	if (Array.isArray(value)) return 'array';
	if (typeof value === 'string') {
		const trimmed = value.trim();
		if (trimmed && isIsoDateString(trimmed)) return 'date';
		return 'string';
	}
	return 'object';
}

function formatScalarCandidate(value: unknown): string | null {
	if (typeof value === 'boolean') return value ? 'true' : 'false';
	if (typeof value === 'number') {
		return Number.isFinite(value) ? String(value) : null;
	}
	if (value instanceof Date) {
		if (Number.isNaN(value.getTime())) return null;
		return value.toISOString().slice(0, 10);
	}
	if (typeof value === 'string') {
		const normalized = value.replace(/\s+/g, ' ').trim();
		return normalized.length > 0 ? normalized : null;
	}
	return null;
}

function truncateSampleValue(value: string): string {
	if (value.length <= MAX_PROPERTY_SAMPLE_CHARS) return value;
	return `${value.slice(0, MAX_PROPERTY_SAMPLE_CHARS - 1).trimEnd()}…`;
}

function pickCanonicalSpelling(counts: Map<string, number>, fallback: string): string {
	let best = fallback;
	let bestCount = -1;
	for (const [spelling, count] of counts.entries()) {
		if (
			count > bestCount ||
			(count === bestCount && spelling.localeCompare(best) < 0)
		) {
			best = spelling;
			bestCount = count;
		}
	}
	return best;
}

interface FolderAcc {
	path: string;
	depth: number;
	directNotes: number;
	recursiveNotes: number;
	childFolders: Set<string>;
}

interface TagAcc {
	directCount: number;
	totalCount: number;
	directSpellings: Map<string, number>;
	fallbackSpelling: string;
}

interface PropertySampleAcc {
	noteCount: number;
	spellings: Map<string, number>;
}

interface PropertyAcc {
	noteCount: number;
	spellings: Map<string, number>;
	typeCounts: Map<PropertyValueType, number>;
	samples: Map<string, PropertySampleAcc>;
}

/**
 * Aggregates folder hierarchy, normalized tag frequencies (with nested rollups),
 * and privacy-safe frontmatter property summaries across a list of vault notes.
 */
export function buildVaultOverview(
	notes: readonly VaultOverviewNoteInput[],
	params?: ParsedVaultOverviewParams | VaultOverviewParams,
): VaultOverviewResult {
	const parsed = parseVaultOverviewParams(params);
	const folderPrefix = normalizeFolderPrefix(parsed.folder);
	const cleanFolder = parsed.folder
		? parsed.folder.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
		: undefined;
	const scopeSegments = folderPrefix ? folderPrefix.split('/') : [];

	const sectionSet = new Set<VaultOverviewSection>(parsed.sections);
	const wantFolders = sectionSet.has('folders');
	const wantTags = sectionSet.has('tags');
	const wantProperties = sectionSet.has('properties');

	let totalNotes = 0;
	let rootNotes = 0;

	const folders = new Map<string, FolderAcc>();
	const tags = new Map<string, TagAcc>();
	const properties = new Map<string, PropertyAcc>();

	const getOrCreateFolder = (
		folderKey: string,
		displayPath: string,
		depth: number,
	): FolderAcc => {
		let acc = folders.get(folderKey);
		if (!acc) {
			acc = {
				path: displayPath,
				depth,
				directNotes: 0,
				recursiveNotes: 0,
				childFolders: new Set<string>(),
			};
			folders.set(folderKey, acc);
		}
		return acc;
	};

	const getOrCreateTag = (tagKey: string, fallbackSpelling: string): TagAcc => {
		let acc = tags.get(tagKey);
		if (!acc) {
			acc = {
				directCount: 0,
				totalCount: 0,
				directSpellings: new Map<string, number>(),
				fallbackSpelling,
			};
			tags.set(tagKey, acc);
		}
		return acc;
	};

	for (const note of notes) {
		const rawPath = note.path.trim().replace(/\\/g, '/').replace(/^\/+/, '');
		if (!rawPath || isHiddenVaultPath(rawPath)) continue;
		if (!isPathInFolder(rawPath, folderPrefix)) continue;

		totalNotes++;

		const pathSegments = rawPath.split('/').filter(Boolean);
		const dirSegments = pathSegments.slice(0, -1);
		const relativeDirSegments = dirSegments.slice(scopeSegments.length);

		if (relativeDirSegments.length === 0) {
			rootNotes++;
		} else if (wantFolders) {
			let prevAcc: FolderAcc | undefined;
			for (let i = 0; i < relativeDirSegments.length; i++) {
				const fullSegs = dirSegments.slice(0, scopeSegments.length + i + 1);
				const displayPath = fullSegs.join('/');
				const folderKey = displayPath.toLowerCase();
				const depth = i + 1;
				const acc = getOrCreateFolder(folderKey, displayPath, depth);
				acc.recursiveNotes++;
				if (i === relativeDirSegments.length - 1) {
					acc.directNotes++;
				}
				if (prevAcc) {
					prevAcc.childFolders.add(folderKey);
				}
				prevAcc = acc;
			}
		}

		if (wantTags) {
			const noteTags = extractNoteTags(note.inlineTags, note.frontmatter);
			const rolledUpKeys = new Map<string, string>();
			for (const tag of noteTags) {
				const exactKey = tag.toLowerCase();
				const exactAcc = getOrCreateTag(exactKey, tag);
				exactAcc.directCount++;
				exactAcc.directSpellings.set(
					tag,
					(exactAcc.directSpellings.get(tag) ?? 0) + 1,
				);

				const parts = tag.slice(1).split('/');
				for (let i = 1; i <= parts.length; i++) {
					const prefixDisplay = `#${parts.slice(0, i).join('/')}`;
					const prefixKey = prefixDisplay.toLowerCase();
					if (!rolledUpKeys.has(prefixKey)) {
						rolledUpKeys.set(prefixKey, prefixDisplay);
					}
				}
			}

			for (const [key, display] of rolledUpKeys.entries()) {
				const acc = getOrCreateTag(key, display);
				acc.totalCount++;
			}
		}

		if (wantProperties && note.frontmatter) {
			const seenKeysInNote = new Set<string>();
			for (const [rawKey, rawVal] of Object.entries(note.frontmatter)) {
				const trimmedKey = rawKey.trim();
				if (!trimmedKey || trimmedKey === 'position') continue;
				const keyLower = trimmedKey.toLowerCase();
				if (seenKeysInNote.has(keyLower)) continue;
				seenKeysInNote.add(keyLower);

				let propAcc = properties.get(keyLower);
				if (!propAcc) {
					propAcc = {
						noteCount: 0,
						spellings: new Map<string, number>(),
						typeCounts: new Map<PropertyValueType, number>(),
						samples: new Map<string, PropertySampleAcc>(),
					};
					properties.set(keyLower, propAcc);
				}

				propAcc.noteCount++;
				propAcc.spellings.set(
					trimmedKey,
					(propAcc.spellings.get(trimmedKey) ?? 0) + 1,
				);

				const valType = inferPropertyValueType(rawVal);
				propAcc.typeCounts.set(
					valType,
					(propAcc.typeCounts.get(valType) ?? 0) + 1,
				);

				// Collect distinct scalar sample candidates per note using FULL
				// exact normalized text before any display truncation.
				const noteCandidates = new Map<string, string>();
				const recordCandidate = (v: unknown) => {
					const scalar = formatScalarCandidate(v);
					if (scalar === null) return;
					const lower = scalar.toLowerCase();
					if (!noteCandidates.has(lower)) {
						noteCandidates.set(lower, scalar);
					}
				};

				if (Array.isArray(rawVal)) {
					for (const item of rawVal) {
						recordCandidate(item);
					}
				} else {
					recordCandidate(rawVal);
				}

				for (const [sampleKey, sampleDisplay] of noteCandidates.entries()) {
					let sampleAcc = propAcc.samples.get(sampleKey);
					if (!sampleAcc) {
						sampleAcc = {
							noteCount: 0,
							spellings: new Map<string, number>(),
						};
						propAcc.samples.set(sampleKey, sampleAcc);
					}
					sampleAcc.noteCount++;
					sampleAcc.spellings.set(
						sampleDisplay,
						(sampleAcc.spellings.get(sampleDisplay) ?? 0) + 1,
					);
				}
			}
		}
	}

	const result: VaultOverviewResult = {
		...(cleanFolder ? { folder: cleanFolder } : {}),
		totalNotes,
		rootNotes,
		sections: parsed.sections,
	};

	if (wantFolders) {
		const eligible: FolderOverviewItem[] = [];
		for (const acc of folders.values()) {
			if (acc.depth <= parsed.depth) {
				eligible.push({
					path: acc.path,
					depth: acc.depth,
					directNotes: acc.directNotes,
					recursiveNotes: acc.recursiveNotes,
					subfolderCount: acc.childFolders.size,
				});
			}
		}
		eligible.sort(
			(a, b) =>
				b.recursiveNotes - a.recursiveNotes ||
				a.depth - b.depth ||
				a.path.localeCompare(b.path),
		);
		const truncated = eligible.length > parsed.limit;
		result.folders = {
			depth: parsed.depth,
			totalFolders: folders.size,
			...(truncated ? { truncated: true } : {}),
			items: eligible.slice(0, parsed.limit),
		};
	}

	if (wantTags) {
		const allTags: TagOverviewItem[] = [];
		for (const acc of tags.values()) {
			const displayTag =
				acc.directSpellings.size > 0
					? pickCanonicalSpelling(acc.directSpellings, acc.fallbackSpelling)
					: acc.fallbackSpelling;
			allTags.push({
				tag: displayTag,
				directCount: acc.directCount,
				totalCount: acc.totalCount,
			});
		}
		allTags.sort(
			(a, b) =>
				b.totalCount - a.totalCount ||
				b.directCount - a.directCount ||
				a.tag.localeCompare(b.tag),
		);
		const truncated = allTags.length > parsed.limit;
		result.tags = {
			totalUniqueTags: allTags.length,
			...(truncated ? { truncated: true } : {}),
			items: allTags.slice(0, parsed.limit),
		};
	}

	if (wantProperties) {
		const allProps: PropertyOverviewItem[] = [];
		for (const [keyLower, acc] of properties.entries()) {
			const key = pickCanonicalSpelling(acc.spellings, keyLower);
			const types = Array.from(acc.typeCounts.entries())
				.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
				.map(([t]) => t);

			const repeated: PropertySampleValue[] = [];
			for (const [sampleKey, sampleAcc] of acc.samples.entries()) {
				if (sampleAcc.noteCount < MIN_PROPERTY_SAMPLE_NOTES) continue;
				const canonical = pickCanonicalSpelling(sampleAcc.spellings, sampleKey);
				repeated.push({
					value: truncateSampleValue(canonical),
					count: sampleAcc.noteCount,
				});
			}
			repeated.sort(
				(a, b) => b.count - a.count || a.value.localeCompare(b.value),
			);

			const samplesTruncated = repeated.length > MAX_PROPERTY_SAMPLES;
			const sampleValues = repeated.slice(0, MAX_PROPERTY_SAMPLES);

			allProps.push({
				key,
				noteCount: acc.noteCount,
				types,
				...(sampleValues.length > 0 ? { sampleValues } : {}),
				...(samplesTruncated ? { samplesTruncated: true } : {}),
			});
		}
		allProps.sort(
			(a, b) => b.noteCount - a.noteCount || a.key.localeCompare(b.key),
		);
		const truncated = allProps.length > parsed.limit;
		result.properties = {
			totalUniqueProperties: allProps.length,
			...(truncated ? { truncated: true } : {}),
			items: allProps.slice(0, parsed.limit),
		};
	}

	return result;
}
