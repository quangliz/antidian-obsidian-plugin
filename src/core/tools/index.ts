import { extractOfficeText, isOfficeMime } from '../office';
import { parseNoteFilter, type NoteFilter, type NoteFilterInput } from '../note-filter';
import { parseInspectLinksParams, type InspectLinksInput } from '../link-graph';
import {
	buildVaultOverview,
	parseVaultOverviewParams,
	type VaultOverviewInput,
} from '../vault-overview';
import type {
	VaultService,
	SearchNotesParams,
	ReadNoteParams,
	NoteContent,
	BinaryContent,
	ListNotesParams,
	InspectLinksResult,
	VaultOverviewResult,
} from '../types/vault';
import type { ActiveContext, ContextReference } from '../types/context';
import type { BlockReplaceEdit } from '../types/changes';
import {
	compactOutline,
	toListedNote,
	toSearchHit,
	withoutEmptyLists,
	type WithoutEmptyLists,
	type ListedNote,
	type OutlineResult,
	type SearchHit,
} from './results';
import {
	MAX_MULTI_BLOCK_EDITS,
	type ChangeStagingManager,
	type StagedVaultOverlay,
} from '../transactions';

export type HarnessPermissionMode = 'ask' | 'plan' | 'auto';

export interface ToolContext {
	context?: ActiveContext;
	permissionMode?: HarnessPermissionMode;
	/** Aborted when the user cancels/interrupts the active turn. */
	signal?: AbortSignal;
	recordContext?: (ref: ContextReference) => void;
	/** `whole`: the model gets all of the file, not only its outline or a section. */
	recordReadMtime?: (path: string, mtime: number, whole?: boolean) => void;
	getReadMtime?: (path: string) => number | undefined;
	/**
	 * Per-call review of a staged mutation (human-in-the-loop in `ask` mode,
	 * automatic in `auto`). Receives the tool's output and returns the output
	 * the model should see instead.
	 */
	reviewMutation?: (call: MutationCall) => Promise<unknown>;
	/** Decisions on earlier changes the model has not been told about yet. */
	takeReviewNotes?: () => string | undefined;
	/**
	 * The title of a conversation the user mentioned with `@` (so `read_conversation`
	 * may read it), or undefined when they did not mention it.
	 */
	canReadConversation?: (conversationId: string) => string | undefined;
	[key: string]: unknown;
}

export interface MutationCall {
	callId: string;
	toolName: string;
	toolArgs: Record<string, unknown>;
	output: unknown;
}

export interface Tool<I = unknown, O = unknown> {
	name: string;
	description: string;
	schema: Record<string, unknown>;
	mutates?: boolean;
	execute(input: I, ctx?: ToolContext): Promise<O>;
}

/**
 * A tool result that carries a file. `info` is the JSON the model and the UI
 * see; the bytes go to the model as a separate MCP content block.
 */
export class FileToolResult {
	readonly info: Record<string, unknown>;
	readonly file: Pick<BinaryContent, 'path' | 'mimeType' | 'data'>;

	constructor(
		info: Record<string, unknown>,
		file: Pick<BinaryContent, 'path' | 'mimeType' | 'data'>,
	) {
		this.info = info;
		this.file = file;
	}
}

export interface ToolDeclaration {
	name: string;
	description: string;
	parameters: Record<string, unknown>;
}

export class ToolRegistry {
	private tools = new Map<string, Tool>();
	private readonly beforeCall?: () => Promise<void>;

	/** `beforeCall` runs before every call of a registered tool. */
	constructor(beforeCall?: () => Promise<void>) {
		this.beforeCall = beforeCall;
	}

	register<I, O>(tool: Tool<I, O>): this {
		const { beforeCall } = this;
		this.tools.set(
			tool.name,
			beforeCall
				? {
						...tool,
						execute: async (input: I, ctx?: ToolContext) => {
							await beforeCall();
							return tool.execute(input, ctx);
						},
					}
				: tool,
		);
		return this;
	}

	unregister(name: string): boolean {
		return this.tools.delete(name);
	}

	get(name: string): Tool | undefined {
		return this.tools.get(name);
	}

	getAll(): Tool[] {
		return Array.from(this.tools.values());
	}

	getDeclarations(): ToolDeclaration[] {
		return this.getAll().map((t) => ({
			name: t.name,
			description: t.description,
			parameters: t.schema,
		}));
	}
}

/** `list_notes` arguments as the model sends them (dates as strings). */
export type ListNotesInput = Omit<ListNotesParams, keyof NoteFilter> & NoteFilterInput;

export function createGetVaultOverviewTool(
	vaultService: VaultService,
): Tool<VaultOverviewInput, VaultOverviewResult> {
	return {
		name: 'get_vault_overview',
		mutates: false,
		description:
			'Get a fast, zero-disk-read taxonomy overview of the vault (or a subfolder): folder hierarchy with direct/recursive note counts, normalized tag frequencies with nested tag rollups, and discovered frontmatter property keys with observed value types and repeated low-cardinality sample values. Use this to understand large or unfamiliar vaults before filtering with list_notes or updating frontmatter.',
		schema: {
			type: 'object',
			properties: {
				folder: {
					type: 'string',
					description:
						'Optional folder prefix to scope the overview (e.g. "Projects" or "Daily")',
				},
				depth: {
					type: 'number',
					description:
						'Maximum folder depth relative to vault root or scoped folder (default 2, max 5)',
				},
				sections: {
					type: 'array',
					items: {
						type: 'string',
						enum: ['folders', 'tags', 'properties'],
					},
					description:
						'Optional subset of sections to return: "folders", "tags", and/or "properties" (default all three)',
				},
				limit: {
					type: 'number',
					description:
						'Maximum entries returned per section (default 30, max 100)',
				},
			},
		},
		execute: async (
			input: VaultOverviewInput,
		): Promise<VaultOverviewResult> => {
			const parsed = parseVaultOverviewParams(input ?? {});
			if (
				parsed.folder &&
				typeof vaultService.isPathWithinVault === 'function' &&
				!vaultService.isPathWithinVault(parsed.folder)
			) {
				throw new Error(
					`Invalid folder "${parsed.folder}": folder must stay within the vault.`,
				);
			}
			if (!vaultService.getVaultOverview) {
				return buildVaultOverview([], parsed);
			}
			return await vaultService.getVaultOverview(parsed);
		},
	};
}

export function createListNotesTool(
	vaultService: VaultService,
): Tool<ListNotesInput, ListedNote[]> {
	return {
		name: 'list_notes',
		description:
			'List markdown notes in the vault with optional folder prefix, tag filter, property filters, modification date range, and sort order (mtime or name). Use this to explore vault organization, or to find notes by their properties (e.g. status, type, due) without reading them.',
		schema: {
			type: 'object',
			properties: {
				folder: {
					type: 'string',
					description:
						'Optional folder prefix to filter by (e.g. "Projects" or "Daily")',
				},
				tag: {
					type: 'string',
					description:
						'Optional tag filter without or with # (e.g. "research" or "#project")',
				},
				where: {
					type: 'object',
					description:
						'Optional property filters: each key is a frontmatter property, each value the wanted value (string, number, or boolean). Compared as text ignoring case; a list property matches when one item does, and "[[Note]]" matches "Note". Example: {"status": "draft", "type": "meeting"}',
				},
				hasProperties: {
					type: 'array',
					items: { type: 'string' },
					description: 'Optional property names that must be present with a non-empty value (e.g. ["due"])',
				},
				modifiedAfter: {
					type: 'string',
					description: 'Optional: only notes modified on or after this date (YYYY-MM-DD) or ISO date-time',
				},
				modifiedBefore: {
					type: 'string',
					description: 'Optional: only notes modified before this date (YYYY-MM-DD) or ISO date-time',
				},
				sortBy: {
					type: 'string',
					enum: ['mtime', 'name'],
					description:
						'Sort order: "mtime" (most recently modified first, default) or "name"',
				},
				limit: {
					type: 'number',
					description: 'Maximum notes to return (default 50, max 200)',
				},
			},
		},
		execute: async (input: ListNotesInput): Promise<ListedNote[]> => {
			if (!vaultService.listNotes) {
				return [];
			}
			const notes = await vaultService.listNotes({
				...parseNoteFilter(input ?? {}),
				folder:
					typeof input?.folder === 'string' ? input.folder : undefined,
				tag: typeof input?.tag === 'string' ? input.tag : undefined,
				sortBy:
					input?.sortBy === 'name' || input?.sortBy === 'mtime'
						? input.sortBy
						: 'mtime',
				limit:
					typeof input?.limit === 'number' ? input.limit : undefined,
			});
			return notes.map(toListedNote);
		},
	};
}

export function createGetNoteOutlineTool(
	vaultService: VaultService,
	overlay?: StagedVaultOverlay,
): Tool<{ path: string }, OutlineResult | null> {
	return {
		name: 'get_note_outline',
		description:
			'Get lightweight structural metadata for a note: headings (with levels), YAML frontmatter properties, tags, outgoing wikilinks, backlinks, and character count. Prefer calling this before reading long notes in full.',
		schema: {
			type: 'object',
			properties: {
				path: {
					type: 'string',
					description: 'Vault path or note title (e.g. "Projects/Roadmap.md")',
				},
			},
			required: ['path'],
		},
		execute: async (
			input: { path: string },
			ctx?: ToolContext,
		): Promise<OutlineResult | null> => {
			const path = typeof input?.path === 'string' ? input.path : '';
			const outline = overlay
				? await overlay.getEffectiveOutline(path)
				: vaultService.getNoteOutline
					? await vaultService.getNoteOutline(path)
					: null;

			if (outline) {
				if (ctx?.recordContext) {
					ctx.recordContext({
						path: outline.path,
						reason: 'Note outline',
						chars: outline.charCount,
					});
				}
				if (outline.mtime && ctx?.recordReadMtime) {
					ctx.recordReadMtime(outline.path, outline.mtime);
				}
			}

			return outline ? compactOutline(outline) : null;
		},
	};
}

export function createInspectLinksTool(
	vaultService: VaultService,
): Tool<InspectLinksInput, WithoutEmptyLists<InspectLinksResult> | null> {
	return {
		name: 'inspect_links',
		mutates: false,
		description:
			'Inspect the vault link graph. Pass "path" for note mode (resolved/unresolved outgoing links, embeds, contextual backlinks with enclosing heading and snippet, optional depth: 2 neighborhood, and opt-in includeUnlinkedMentions) or "view" ("unresolved" | "orphans" | "hubs") with optional "folder" for vault-level link health.',
		schema: {
			type: 'object',
			properties: {
				path: {
					type: 'string',
					description:
						'Note mode: vault path or note title to inspect links for (mutually exclusive with "view")',
				},
				view: {
					type: 'string',
					enum: ['unresolved', 'orphans', 'hubs'],
					description:
						'Vault/folder mode: "unresolved" (broken/dangling links), "orphans" (notes with zero links), or "hubs" (most connected notes) (mutually exclusive with "path")',
				},
				folder: {
					type: 'string',
					description:
						'Optional folder prefix filter (e.g. "Projects" or "Daily") for vault mode or unlinked mention scans',
				},
				depth: {
					type: 'number',
					enum: [1, 2],
					description:
						'Note mode: traversal depth — 1 (direct links, default) or 2 (include 2-hop neighborhood)',
				},
				includeUnlinkedMentions: {
					type: 'boolean',
					description:
						'Note mode: opt-in scan for unlinked mentions of the note title and aliases (default false)',
				},
				limit: {
					type: 'number',
					description:
						'Maximum items returned for backlinks, neighborhood, unlinked mentions, or vault views (default 20, max 50)',
				},
			},
		},
		execute: async (
			input: InspectLinksInput,
			ctx?: ToolContext,
		): Promise<WithoutEmptyLists<InspectLinksResult> | null> => {
			const parsed = parseInspectLinksParams(input ?? {});
			if (
				parsed.path &&
				typeof vaultService.isPathWithinVault === 'function' &&
				!vaultService.isPathWithinVault(parsed.path)
			) {
				throw new Error(
					`Invalid path "${parsed.path}": path must stay within the vault.`,
				);
			}
			if (
				parsed.folder &&
				typeof vaultService.isPathWithinVault === 'function' &&
				!vaultService.isPathWithinVault(parsed.folder)
			) {
				throw new Error(
					`Invalid folder "${parsed.folder}": folder must stay within the vault.`,
				);
			}

			if (!vaultService.inspectLinks) {
				return null;
			}

			const result = await vaultService.inspectLinks(parsed);
			if (result && result.mode === 'note' && ctx?.recordContext) {
				ctx.recordContext({
					path: result.path,
					reason: 'Inspect links',
				});
			}
			return result ? withoutEmptyLists(result) : null;
		},
	};
}

export function createSearchNotesTool(
	vaultService: VaultService,
): Tool<SearchNotesParams, SearchHit[]> {
	return {
		name: 'search_notes',
		description:
			'Search vault notes and sections, plus other files (images, PDFs, …) by name. Returns one result per file, best first: its best match with path, heading, matchType (title|heading|text|property|link), and snippet to pinpoint the relevant section before reading, plus matches when several places in the file matched.',
		schema: {
			type: 'object',
			properties: {
				query: {
					type: 'string',
					description: 'The search query or keywords',
				},
				limit: {
					type: 'number',
					description: 'Maximum number of files to return (default 10, max 50)',
				},
			},
			required: ['query'],
		},
		execute: async (
			input: SearchNotesParams,
			ctx?: ToolContext,
		): Promise<SearchHit[]> => {
			const query =
				typeof input?.query === 'string' ? input.query : '';
			const limit =
				typeof input?.limit === 'number' ? input.limit : undefined;
			const results = await vaultService.searchNotes({ query, limit });

			if (ctx?.recordContext) {
				for (const res of results) {
					ctx.recordContext({
						path: res.path,
						heading: res.heading,
						reason: `Search (${res.matchType})`,
						snippet: res.snippet,
						chars: res.snippet?.length,
					});
				}
			}

			return results.map(toSearchHit);
		},
	};
}

/** A note as `read_note` returns it to the model. */
export type ReadNoteResult = Omit<NoteContent, 'mtime'>;

export function createReadNoteTool(
	vaultService: VaultService,
	overlay?: StagedVaultOverlay,
): Tool<ReadNoteParams, ReadNoteResult | FileToolResult | null> {
	return {
		name: 'read_note',
		description:
			'Read any vault file: a note (or one heading section of it), another text file (canvas, base, JSON, CSV, code, SVG source), an Office document (docx, xlsx, pptx), returned as its text, or another non-text file (image, PDF, audio, video), returned as the file itself. Automatically reflects any pending edits staged earlier in the current turn.',
		schema: {
			type: 'object',
			properties: {
				path: {
					type: 'string',
					description:
						'Vault path to the file (e.g. "llama.cpp.md", "Assets/diagram.png")',
				},
				heading: {
					type: 'string',
					description:
						'Optional heading section to read (notes only). If the note has no such heading, the whole note is returned with headingNotFound: true.',
				},
			},
			required: ['path'],
		},
		execute: async (
			input: ReadNoteParams,
			ctx?: ToolContext,
		): Promise<ReadNoteResult | FileToolResult | null> => {
			const path = typeof input?.path === 'string' ? input.path : '';
			const heading =
				typeof input?.heading === 'string' ? input.heading : undefined;

			const binary = await vaultService.readBinary?.(path);
			if (binary && isOfficeMime(binary.mimeType)) {
				ctx?.recordContext?.({ path: binary.path, reason: 'Read file' });
				try {
					const content = extractOfficeText(Buffer.from(binary.data, 'base64'), binary.mimeType);
					return { path: binary.path, content };
				} catch (err) {
					throw new Error(
						`Could not read "${binary.path}": ${err instanceof Error ? err.message : String(err)}`,
					);
				}
			}
			if (binary) {
				ctx?.recordContext?.({ path: binary.path, reason: 'Read file' });
				return new FileToolResult(
					{
						path: binary.path,
						mimeType: binary.mimeType,
						size: binary.size,
						message:
							'The file follows. If it was offloaded to a file instead, open that exact file with read_file to view it.',
					},
					binary,
				);
			}

			const note = overlay
				? await overlay.readEffectiveNote({ path, heading })
				: await vaultService.readNote({ path, heading });

			if (note?.content.includes('\0')) {
				throw new Error(`"${note.path}" is a binary file of an unsupported type.`);
			}

			if (note) {
				if (ctx?.recordContext) {
					ctx.recordContext({
						path: note.path,
						heading: note.heading,
						reason: note.isStaged ? 'Read note (staged)' : 'Read note',
						chars: note.content.length,
						snippet:
							note.content.length > 200
								? `${note.content.slice(0, 200).trim()}...`
								: note.content.trim(),
					});
				}
				if (note.mtime && ctx?.recordReadMtime) {
					ctx.recordReadMtime(note.path, note.mtime, note.heading === undefined);
				}
			}
			if (!note) return null;
			// The read time is kept for the stale check above; the model has no use for it.
			const { mtime: _mtime, ...result } = note;
			return result;
		},
	};
}

export interface CreateNoteInput {
	path: string;
	content: string;
}

export function createCreateNoteTool(
	staging: ChangeStagingManager,
): Tool<CreateNoteInput, Record<string, unknown>> {
	return {
		name: 'create_note',
		mutates: true,
		description:
			'Stage the creation of a new file in the vault (supports .md, .canvas, .json, .css, etc.). Does NOT modify the vault immediately; creates a staged ChangeOperation for user review and approval.',
		schema: {
			type: 'object',
			properties: {
				path: {
					type: 'string',
					description:
						'Target file path with extension (e.g. "Research/KV Cache.md", "Untitled.canvas"). Defaults to .md if no extension given.',
				},
				content: {
					type: 'string',
					description: 'Markdown content for the new note',
				},
			},
			required: ['path', 'content'],
		},
		execute: async (
			input: CreateNoteInput,
			ctx?: ToolContext,
		): Promise<Record<string, unknown>> => {
			const path = typeof input?.path === 'string' ? input.path : '';
			const content =
				typeof input?.content === 'string' ? input.content : '';
			const baseMtime = ctx?.getReadMtime?.(path);

			const changeSet = staging.stage({
				type: 'create',
				path,
				content,
				baseMtime,
			});

			if (ctx?.recordContext) {
				ctx.recordContext({
					path,
					reason: 'Staged create',
				});
			}

			return {
				staged: true,
				changeSetId: changeSet.id,
				// Identifies the staged op so it can be reviewed on its own.
				operationId: changeSet.operations[changeSet.operations.length - 1]?.id,
				operation: {
					type: 'create',
					path,
				},
				message: `Staged creation of "${path}". Operation is queued for user review and approval.`,
			};
		},
	};
}

export interface PatchNoteInput {
	path: string;
	heading: string;
	content: string;
}

export function createPatchNoteTool(
	staging: ChangeStagingManager,
): Tool<PatchNoteInput, Record<string, unknown>> {
	return {
		name: 'patch_note',
		mutates: true,
		description:
			'Stage an update to a specific heading section in an existing note. Does NOT modify the vault immediately; creates a staged ChangeOperation for user review and approval.',
		schema: {
			type: 'object',
			properties: {
				path: {
					type: 'string',
					description: 'Vault path to the note (e.g. "llama.cpp.md")',
				},
				heading: {
					type: 'string',
					description: 'The heading section to patch (e.g. "Memory Usage")',
				},
				content: {
					type: 'string',
					description:
						'New markdown content for this section. Its heading line stays as it is.',
				},
			},
			required: ['path', 'heading', 'content'],
		},
		execute: async (
			input: PatchNoteInput,
			ctx?: ToolContext,
		): Promise<Record<string, unknown>> => {
			const path = typeof input?.path === 'string' ? input.path : '';
			const heading =
				typeof input?.heading === 'string' ? input.heading : '';
			const content =
				typeof input?.content === 'string' ? input.content : '';
			const baseMtime = ctx?.getReadMtime?.(path);

			const changeSet = staging.stage({
				type: 'patch-section',
				path,
				heading,
				content,
				baseMtime,
			});

			if (ctx?.recordContext) {
				ctx.recordContext({
					path,
					heading,
					reason: 'Staged patch',
				});
			}

			return {
				staged: true,
				changeSetId: changeSet.id,
				// Identifies the staged op so it can be reviewed on its own.
				operationId: changeSet.operations[changeSet.operations.length - 1]?.id,
				operation: {
					type: 'patch-section',
					path,
					heading,
				},
				message: `Staged patch for "${path}" under heading "${heading}". Operation is queued for user review and approval.`,
			};
		},
	};
}

export interface ReplaceBlockInput {
	path: string;
	oldText?: string;
	newText?: string;
	edits?: BlockReplaceEdit[];
}

export function createReplaceBlockTool(
	staging: ChangeStagingManager,
): Tool<ReplaceBlockInput, Record<string, unknown>> {
	return {
		name: 'replace_block',
		mutates: true,
		description:
			'Stage one or more targeted exact-text replacements within an existing note as a single atomic change. Preferred over edit_note for localized changes. Pass either oldText+newText for one replacement, or edits ([{ oldText, newText }, ...], up to 25) to apply multiple non-overlapping replacements atomically against the original note. Every oldText must match uniquely in the original note.',
		schema: {
			type: 'object',
			properties: {
				path: {
					type: 'string',
					description: 'Vault path to the note',
				},
				oldText: {
					type: 'string',
					description:
						'Exact existing text to replace for a single edit (must occur exactly once in the note; omit when using edits)',
				},
				newText: {
					type: 'string',
					description:
						'Replacement text for a single edit (omit when using edits)',
				},
				edits: {
					type: 'array',
					maxItems: MAX_MULTI_BLOCK_EDITS,
					description:
						'Array of 1–25 non-overlapping { oldText, newText } replacements applied atomically against the original note (omit oldText/newText when using edits)',
					items: {
						type: 'object',
						properties: {
							oldText: {
								type: 'string',
								description:
									'Exact existing text to replace (must occur exactly once in the original note and not overlap other edits)',
							},
							newText: {
								type: 'string',
								description: 'Replacement text',
							},
						},
						required: ['oldText', 'newText'],
					},
				},
			},
			required: ['path'],
		},
		execute: async (
			input: ReplaceBlockInput,
			ctx?: ToolContext,
		): Promise<Record<string, unknown>> => {
			const path = typeof input?.path === 'string' ? input.path : '';
			const hasSingle =
				input?.oldText !== undefined || input?.newText !== undefined;
			const hasEdits = input?.edits !== undefined;

			if (hasSingle && hasEdits) {
				return {
					staged: false,
					applied: false,
					error:
						'replace_block cannot specify both oldText/newText and edits. Pass either oldText+newText for one edit, or edits for one or more edits.',
				};
			}
			if (!hasSingle && !hasEdits) {
				return {
					staged: false,
					applied: false,
					error:
						'replace_block requires either oldText and newText, or a non-empty edits array.',
				};
			}

			const baseMtime = ctx?.getReadMtime?.(path);

			if (hasEdits) {
				if (!Array.isArray(input.edits) || input.edits.length === 0) {
					return {
						staged: false,
						applied: false,
						error:
							'replace_block edits must be a non-empty array of { oldText, newText } objects.',
					};
				}
				if (input.edits.length > MAX_MULTI_BLOCK_EDITS) {
					return {
						staged: false,
						applied: false,
						error: `replace_block supports at most ${MAX_MULTI_BLOCK_EDITS} edits per call (received ${input.edits.length}).`,
					};
				}

				const edits: BlockReplaceEdit[] = [];
				for (let i = 0; i < input.edits.length; i++) {
					const raw = input.edits[i] as unknown;
					if (
						!raw ||
						typeof raw !== 'object' ||
						Array.isArray(raw) ||
						typeof (raw as Record<string, unknown>).oldText !== 'string' ||
						typeof (raw as Record<string, unknown>).newText !== 'string'
					) {
						return {
							staged: false,
							applied: false,
							error: `Edit #${i + 1}: oldText and newText must be strings.`,
						};
					}
					const oldText = (raw as Record<string, unknown>).oldText as string;
					const newText = (raw as Record<string, unknown>).newText as string;
					if (!oldText) {
						return {
							staged: false,
							applied: false,
							error: `Edit #${i + 1}: oldText must not be empty.`,
						};
					}
					edits.push({ oldText, newText });
				}

				const changeSet = staging.stage({
					type: 'replace-block',
					path,
					edits,
					baseMtime,
				});

				if (ctx?.recordContext) {
					ctx.recordContext({
						path,
						reason:
							edits.length > 1
								? `Staged ${edits.length} block replacements`
								: 'Staged block replace',
					});
				}

				return {
					staged: true,
					changeSetId: changeSet.id,
					// Identifies the staged op so it can be reviewed on its own.
					operationId:
						changeSet.operations[changeSet.operations.length - 1]?.id,
					operation: {
						type: 'replace-block',
						path,
						editCount: edits.length,
					},
					message:
						edits.length > 1
							? `Staged ${edits.length} targeted block replacements in "${path}". Operation is queued for user review and approval.`
							: `Staged targeted block replacement in "${path}". Operation is queued for user review and approval.`,
				};
			}

			if (
				typeof input?.oldText !== 'string' ||
				typeof input?.newText !== 'string'
			) {
				return {
					staged: false,
					applied: false,
					error: 'replace_block requires both oldText and newText to be strings.',
				};
			}
			if (!input.oldText) {
				return {
					staged: false,
					applied: false,
					error: 'replace_block oldText must not be empty.',
				};
			}

			const oldText = input.oldText;
			const newText = input.newText;

			const changeSet = staging.stage({
				type: 'replace-block',
				path,
				oldText,
				newText,
				baseMtime,
			});

			if (ctx?.recordContext) {
				ctx.recordContext({
					path,
					reason: 'Staged block replace',
				});
			}

			return {
				staged: true,
				changeSetId: changeSet.id,
				// Identifies the staged op so it can be reviewed on its own.
				operationId: changeSet.operations[changeSet.operations.length - 1]?.id,
				operation: {
					type: 'replace-block',
					path,
				},
				message: `Staged targeted block replacement in "${path}". Operation is queued for user review and approval.`,
			};
		},
	};
}

export interface AppendNoteInput {
	path: string;
	content: string;
	heading?: string;
}

export function createAppendNoteTool(
	staging: ChangeStagingManager,
): Tool<AppendNoteInput, Record<string, unknown>> {
	return {
		name: 'append_note',
		mutates: true,
		description:
			'Stage appending new markdown content to the end of an existing note, or to the end of a specific heading section.',
		schema: {
			type: 'object',
			properties: {
				path: {
					type: 'string',
					description: 'Vault path to the note',
				},
				content: {
					type: 'string',
					description: 'Markdown content to append',
				},
				heading: {
					type: 'string',
					description:
						'Optional heading under which to append the content',
				},
			},
			required: ['path', 'content'],
		},
		execute: async (
			input: AppendNoteInput,
			ctx?: ToolContext,
		): Promise<Record<string, unknown>> => {
			const path = typeof input?.path === 'string' ? input.path : '';
			const content =
				typeof input?.content === 'string' ? input.content : '';
			const heading =
				typeof input?.heading === 'string' && input.heading.trim()
					? input.heading.trim()
					: undefined;
			const baseMtime = ctx?.getReadMtime?.(path);

			const changeSet = staging.stage({
				type: 'append',
				path,
				content,
				heading,
				baseMtime,
			});

			if (ctx?.recordContext) {
				ctx.recordContext({
					path,
					heading,
					reason: 'Staged append',
				});
			}

			return {
				staged: true,
				changeSetId: changeSet.id,
				// Identifies the staged op so it can be reviewed on its own.
				operationId: changeSet.operations[changeSet.operations.length - 1]?.id,
				operation: {
					type: 'append',
					path,
					heading,
				},
				message: heading
					? `Staged append to "${path}" under heading "${heading}".`
					: `Staged append to end of "${path}".`,
			};
		},
	};
}

export interface UpdateFrontmatterInput {
	path: string;
	set?: Record<string, unknown>;
	remove?: string[];
}

export function createUpdateFrontmatterTool(
	staging: ChangeStagingManager,
): Tool<UpdateFrontmatterInput, Record<string, unknown>> {
	return {
		name: 'update_frontmatter',
		mutates: true,
		description:
			'Stage setting or removing YAML frontmatter properties on a note without modifying its markdown body.',
		schema: {
			type: 'object',
			properties: {
				path: {
					type: 'string',
					description: 'Vault path to the note',
				},
				set: {
					type: 'object',
					description:
						'Key-value pairs to add or update in YAML frontmatter (supports strings, numbers, booleans, arrays)',
				},
				remove: {
					type: 'array',
					items: { type: 'string' },
					description: 'Frontmatter property keys to remove',
				},
			},
			required: ['path'],
		},
		execute: async (
			input: UpdateFrontmatterInput,
			ctx?: ToolContext,
		): Promise<Record<string, unknown>> => {
			const path = typeof input?.path === 'string' ? input.path : '';
			const set =
				input?.set && typeof input.set === 'object' && !Array.isArray(input.set)
					? input.set
					: undefined;
			const remove = Array.isArray(input?.remove)
				? input.remove.filter((k): k is string => typeof k === 'string')
				: undefined;
			const baseMtime = ctx?.getReadMtime?.(path);

			const changeSet = staging.stage({
				type: 'update-frontmatter',
				path,
				set,
				remove,
				baseMtime,
			});

			if (ctx?.recordContext) {
				ctx.recordContext({
					path,
					reason: 'Staged frontmatter update',
				});
			}

			return {
				staged: true,
				changeSetId: changeSet.id,
				// Identifies the staged op so it can be reviewed on its own.
				operationId: changeSet.operations[changeSet.operations.length - 1]?.id,
				operation: {
					type: 'update-frontmatter',
					path,
				},
				message: `Staged frontmatter update for "${path}". Operation is queued for user review and approval.`,
			};
		},
	};
}

export interface EditNoteInput {
	path: string;
	content: string;
}

export function createEditNoteTool(
	staging: ChangeStagingManager,
): Tool<EditNoteInput, Record<string, unknown>> {
	return {
		name: 'edit_note',
		mutates: true,
		description:
			'Stage a full-file replacement of an existing file in the vault (supports .md, .canvas, .json, .css, etc.). Prefer replace_block, patch_note, append_note, or update_frontmatter for localized markdown edits.',
		schema: {
			type: 'object',
			properties: {
				path: {
					type: 'string',
					description:
						'Vault path to the existing file with extension (e.g. "llama.cpp.md", "Untitled.canvas")',
				},
				content: {
					type: 'string',
					description: 'Updated content for the file',
				},
			},
			required: ['path', 'content'],
		},
		execute: async (
			input: EditNoteInput,
			ctx?: ToolContext,
		): Promise<Record<string, unknown>> => {
			const path = typeof input?.path === 'string' ? input.path : '';
			const content =
				typeof input?.content === 'string' ? input.content : '';
			const baseMtime = ctx?.getReadMtime?.(path);

			const changeSet = staging.stage({
				type: 'edit',
				path,
				content,
				baseMtime,
			});

			if (ctx?.recordContext) {
				ctx.recordContext({
					path,
					reason: 'Staged edit',
				});
			}

			return {
				staged: true,
				changeSetId: changeSet.id,
				// Identifies the staged op so it can be reviewed on its own.
				operationId: changeSet.operations[changeSet.operations.length - 1]?.id,
				operation: {
					type: 'edit',
					path,
				},
				message: `Staged edit of "${path}". Operation is queued for user review and approval.`,
			};
		},
	};
}

export interface MoveNoteInput {
	path: string;
	newPath: string;
}

/**
 * Completes a move target: a folder ("Archive/") keeps the file's name, and an
 * extensionless name gets the source's extension, so moving "Board.canvas" to
 * "Archive/Board" keeps it a canvas instead of a note.
 */
export function withSourceExtension(newPath: string, sourcePath: string): string {
	const sourceBase = sourcePath.trim().split('/').pop() ?? '';
	let target = newPath.trim();
	if (target.endsWith('/') && sourceBase) target = `${target.replace(/\/+$/, '')}/${sourceBase}`;
	const targetBase = target.split('/').pop() ?? '';
	if (!targetBase || targetBase.includes('.')) return target;
	const dot = sourceBase.lastIndexOf('.');
	return dot > 0 ? `${target}${sourceBase.slice(dot)}` : target;
}

export function createMoveNoteTool(
	staging: ChangeStagingManager,
): Tool<MoveNoteInput, Record<string, unknown>> {
	return {
		name: 'move_note',
		mutates: true,
		description:
			'Stage moving or renaming a vault file (note, canvas, attachment). Obsidian updates links to it in other notes, following the user\'s link settings. Use this instead of creating a copy and deleting the original. Does NOT modify the vault immediately; the move is reviewed like other writes.',
		schema: {
			type: 'object',
			properties: {
				path: {
					type: 'string',
					description: 'Current vault path of the file (e.g. "Inbox/Idea.md")',
				},
				newPath: {
					type: 'string',
					description:
						'New vault path including the file name (e.g. "Projects/Idea.md"), or a folder ending in "/" to keep the name. Missing folders are created. Without an extension, the current one is kept.',
				},
			},
			required: ['path', 'newPath'],
		},
		execute: async (
			input: MoveNoteInput,
			ctx?: ToolContext,
		): Promise<Record<string, unknown>> => {
			const path = typeof input?.path === 'string' ? input.path : '';
			const newPath = withSourceExtension(
				typeof input?.newPath === 'string' ? input.newPath : '',
				path,
			);
			const baseMtime = ctx?.getReadMtime?.(path);

			const changeSet = staging.stage({ type: 'move', path, newPath, baseMtime });

			ctx?.recordContext?.({ path, reason: 'Staged move' });

			return {
				staged: true,
				changeSetId: changeSet.id,
				// Identifies the staged op so it can be reviewed on its own.
				operationId: changeSet.operations[changeSet.operations.length - 1]?.id,
				operation: { type: 'move', path, newPath },
				message: `Staged move of "${path}" to "${newPath}". Operation is queued for user review and approval.`,
			};
		},
	};
}

export function createDeleteNoteTool(
	staging: ChangeStagingManager,
): Tool<{ path: string }, Record<string, unknown>> {
	return {
		name: 'delete_note',
		mutates: true,
		description:
			'Stage moving a text file (note, canvas, …) to the trash, following the user\'s Obsidian trash setting. Links to it become unresolved. Only use when the user asks to delete; prefer move_note to archive. Does NOT modify the vault immediately; the deletion is reviewed like other writes and can be undone.',
		schema: {
			type: 'object',
			properties: {
				path: {
					type: 'string',
					description: 'Vault path of the file to delete (e.g. "Inbox/Old idea.md")',
				},
			},
			required: ['path'],
		},
		execute: async (
			input: { path: string },
			ctx?: ToolContext,
		): Promise<Record<string, unknown>> => {
			const path = typeof input?.path === 'string' ? input.path : '';
			const baseMtime = ctx?.getReadMtime?.(path);

			const changeSet = staging.stage({ type: 'delete', path, baseMtime });

			ctx?.recordContext?.({ path, reason: 'Staged delete' });

			return {
				staged: true,
				changeSetId: changeSet.id,
				// Identifies the staged op so it can be reviewed on its own.
				operationId: changeSet.operations[changeSet.operations.length - 1]?.id,
				operation: { type: 'delete', path },
				message: `Staged deletion of "${path}". Operation is queued for user review and approval.`,
			};
		},
	};
}

export function createUpdateFocusTool(): Tool<{ focus: string }, string> {
	return {
		name: 'update_focus',
		description:
			'Update the live status summary shown to the user while tools are running (3-8 words describing your current phase). Call in parallel with the first tool call of a new phase so it adds no extra turn latency. Skip for simple 1-2 tool lookups.',
		schema: {
			type: 'object',
			properties: {
				focus: {
					type: 'string',
					description:
						'Short phrase (3-8 words) describing the high-level activity you are doing right now, matching the user language.',
				},
			},
			required: ['focus'],
		},
		execute: async (): Promise<string> => 'OK',
	};
}
