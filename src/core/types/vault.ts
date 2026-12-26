import type { NoteFilter } from '../note-filter';

export type SearchMatchType =
	| 'title'
	| 'text'
	| 'heading'
	| 'property'
	| 'link';

export interface SearchResult {
	path: string;
	heading?: string;
	snippet: string;
	score: number;
	matchType: SearchMatchType;
	/** How many places in the file matched, when more than one did. */
	matches?: number;
}

export interface SearchNotesParams {
	query: string;
	limit?: number;
}

export interface ReadNoteParams {
	path: string;
	heading?: string;
}

export interface NoteContent {
	path: string;
	heading?: string;
	content: string;
	mtime?: number;
	isStaged?: boolean;
	/** The requested heading is not in the note: `content` is the whole note. */
	headingNotFound?: boolean;
}

/** A non-text vault file (image, PDF, audio, video, Office document). */
export interface BinaryContent {
	path: string;
	mimeType: string;
	/** Base64-encoded bytes. */
	data: string;
	size: number;
	mtime: number;
}

export interface ListNotesParams extends NoteFilter {
	folder?: string;
	tag?: string;
	sortBy?: 'mtime' | 'name';
	limit?: number;
}

export interface NoteListItem {
	path: string;
	basename: string;
	mtime: number;
	tags?: string[];
	/** Values of the properties the listing filtered on. */
	properties?: Record<string, unknown>;
}

export interface NoteHeading {
	heading: string;
	level: number;
	line: number;
}

export interface NoteOutline {
	path: string;
	headings: NoteHeading[];
	frontmatter?: Record<string, unknown>;
	tags: string[];
	outgoingLinks: string[];
	backlinks: string[];
	mtime?: number;
	charCount: number;
	isStaged?: boolean;
}

export type LinkGraphView = 'unresolved' | 'orphans' | 'hubs';

export interface InspectLinksParams {
	/** Note mode: vault path or note title to inspect links for. */
	path?: string;
	/** Vault/folder mode: link graph health or topology view. */
	view?: LinkGraphView;
	/** Optional folder prefix filter for vault mode or unlinked mention scans. */
	folder?: string;
	/** Note mode: 1 for direct links (default), 2 to include 2-hop neighborhood. */
	depth?: 1 | 2;
	/** Note mode: opt-in scan for unlinked mentions of title/aliases (default false). */
	includeUnlinkedMentions?: boolean;
	/** Maximum items per capped list (default 20, max 50). */
	limit?: number;
}

export interface OutgoingLinkItem {
	path: string;
	count: number;
}

export interface UnresolvedLinkItem {
	target: string;
	count: number;
}

export interface EmbedLinkItem {
	link: string;
	resolvedPath: string | null;
	displayText?: string;
}

export interface BacklinkContext {
	path: string;
	count: number;
	heading?: string;
	/** 1-based line number of the first matching link in the source note. */
	line?: number;
	snippet?: string;
}

export interface NeighborhoodLink {
	path: string;
	/** 1-hop intermediate notes connecting the target note to this 2-hop neighbor. */
	via: string[];
	direction: 'outgoing' | 'incoming' | 'both';
}

export interface UnlinkedMention {
	path: string;
	matchedTerm: string;
	heading?: string;
	/** 1-based line number of the mention. */
	line: number;
	snippet: string;
}

export interface NoteLinksResult {
	mode: 'note';
	path: string;
	outgoing: OutgoingLinkItem[];
	unresolved: UnresolvedLinkItem[];
	embeds: EmbedLinkItem[];
	backlinks: BacklinkContext[];
	totalBacklinks: number;
	backlinksTruncated?: boolean;
	neighborhood?: NeighborhoodLink[];
	neighborhoodTruncated?: boolean;
	unlinkedMentions?: UnlinkedMention[];
	unlinkedMentionsTruncated?: boolean;
}

export interface UnresolvedTargetSummary {
	target: string;
	count: number;
	noteCount: number;
	referencedBy: string[];
}

export interface HubNoteItem {
	path: string;
	inDegree: number;
	outDegree: number;
	totalDegree: number;
}

export type VaultLinksResult =
	| {
			mode: 'vault';
			view: 'unresolved';
			folder?: string;
			totalTargets: number;
			totalOccurrences: number;
			truncated?: boolean;
			items: UnresolvedTargetSummary[];
	  }
	| {
			mode: 'vault';
			view: 'orphans';
			folder?: string;
			totalOrphans: number;
			truncated?: boolean;
			notes: string[];
	  }
	| {
			mode: 'vault';
			view: 'hubs';
			folder?: string;
			totalConnectedNotes: number;
			truncated?: boolean;
			items: HubNoteItem[];
	  };

export type InspectLinksResult = NoteLinksResult | VaultLinksResult;

export type VaultOverviewSection = 'folders' | 'tags' | 'properties';

export interface VaultOverviewParams {
	/** Optional folder prefix to scope the overview (e.g. "Projects" or "Daily"). */
	folder?: string;
	/** Maximum folder depth relative to scope root (default 2, max 5). */
	depth?: number;
	/** Sections to include (default: ['folders', 'tags', 'properties']). */
	sections?: VaultOverviewSection[];
	/** Maximum entries returned per section (default 30, max 100). */
	limit?: number;
}

export interface FolderOverviewItem {
	/** Full vault folder path (usable directly with list_notes / get_vault_overview). */
	path: string;
	/** Depth relative to the overview scope (1 for immediate child folder). */
	depth: number;
	/** Notes directly inside this folder (not in nested subfolders). */
	directNotes: number;
	/** Total notes in this folder and all nested subfolders (including beyond depth cap). */
	recursiveNotes: number;
	/** Number of immediate child subfolders containing markdown notes. */
	subfolderCount: number;
}

export interface TagOverviewItem {
	/** Normalized tag with leading "#" (e.g. "#project/web"). */
	tag: string;
	/** Distinct notes carrying this exact tag. */
	directCount: number;
	/** Distinct notes carrying this tag or any nested child tag (e.g. #project includes #project/web). */
	totalCount: number;
}

export type PropertyValueType =
	| 'string'
	| 'number'
	| 'boolean'
	| 'date'
	| 'array'
	| 'object'
	| 'null';

export interface PropertySampleValue {
	/** Privacy-safe repeated scalar value (capped at 60 characters). */
	value: string;
	/** Number of distinct notes carrying this value (>= 2). */
	count: number;
}

export interface PropertyOverviewItem {
	/** Frontmatter property key name. */
	key: string;
	/** Distinct notes defining this property key. */
	noteCount: number;
	/** Observed value types sorted by frequency descending. */
	types: PropertyValueType[];
	/** Low-cardinality scalar values repeating across >= 2 notes (max 8 values, <= 60 chars each). */
	sampleValues?: PropertySampleValue[];
	/** True when more than the maximum number of repeated sample values existed. */
	samplesTruncated?: boolean;
}

export interface VaultOverviewResult {
	/** Scoped folder path when `folder` was provided. */
	folder?: string;
	/** Total markdown notes in scope. */
	totalNotes: number;
	/** Notes directly at the scope root (outside any child subfolder). */
	rootNotes: number;
	/** Sections included in this response. */
	sections: VaultOverviewSection[];
	folders?: {
		depth: number;
		totalFolders: number;
		truncated?: boolean;
		items: FolderOverviewItem[];
	};
	tags?: {
		totalUniqueTags: number;
		truncated?: boolean;
		items: TagOverviewItem[];
	};
	properties?: {
		totalUniqueProperties: number;
		truncated?: boolean;
		items: PropertyOverviewItem[];
	};
}

export interface VaultInspectionService {
	normalizePath(path: string): string;
	isPathWithinVault(path: string): boolean;
	/**
	 * Whether the user's `.antidianignore` keeps this path from the agent. Such a
	 * file reads as missing everywhere else in this service.
	 */
	isIgnored?(path: string): boolean;
	/** Whether `path` names a file, also as a link such as "Foo" for "Projects/Foo.md". */
	fileExists(path: string): Promise<boolean>;
	/**
	 * Whether something is at exactly this path. A new or moved file needs this:
	 * a note of the same name in another folder is not in its way.
	 */
	isPathTaken?(path: string): boolean;
	getFileMtime(path: string): Promise<number | null>;
	headingExists(path: string, heading: string): Promise<boolean>;
	/**
	 * The vault path of the existing file a write to `path` changes (`path` may
	 * be a link such as "Foo"), or null when there is none. Without it, paths are
	 * only normalized.
	 */
	resolveFilePath?(path: string): string | null;
}

export interface VaultMutationService {
	createNote(path: string, content: string): Promise<void>;
	patchSection(path: string, heading: string, content: string): Promise<void>;
}

export interface VaultService
	extends VaultInspectionService,
		VaultMutationService {
	searchNotes(params: SearchNotesParams): Promise<SearchResult[]>;
	readNote(params: ReadNoteParams): Promise<NoteContent | null>;
	/** Reads a non-text file; null when the path is missing or a text file. */
	readBinary?(path: string): Promise<BinaryContent | null>;
	listNotes?(params?: ListNotesParams): Promise<NoteListItem[]>;
	getNoteOutline?(path: string): Promise<NoteOutline | null>;
	/**
	 * Paths of the notes that link to this file (resolved links only), ignored
	 * ones too: a move rewrites their links, which the user approves. The model may get their number, never the paths.
	 */
	getBacklinks?(path: string): Promise<string[]>;
	/** Inspects note-level or vault-level link graph structure. */
	inspectLinks?(params: InspectLinksParams): Promise<InspectLinksResult | null>;
	/** Summarizes vault/folder taxonomy (folders, tags, frontmatter properties) with zero disk I/O. */
	getVaultOverview?(params?: VaultOverviewParams): Promise<VaultOverviewResult>;
}
