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

export interface VaultInspectionService {
	normalizePath(path: string): string;
	isPathWithinVault(path: string): boolean;
	fileExists(path: string): Promise<boolean>;
	getFileMtime(path: string): Promise<number | null>;
	headingExists(path: string, heading: string): Promise<boolean>;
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
	/** Paths of the notes that link to this file (resolved links only). */
	getBacklinks?(path: string): Promise<string[]>;
	/** Inspects note-level or vault-level link graph structure. */
	inspectLinks?(params: InspectLinksParams): Promise<InspectLinksResult | null>;
}
