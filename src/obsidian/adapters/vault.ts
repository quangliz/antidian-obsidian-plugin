import {
	App,
	TFile,
	arrayBufferToBase64,
	normalizePath as obsNormalizePath,
	parseLinktext,
} from 'obsidian';
import {
	VaultService,
	SearchNotesParams,
	ReadNoteParams,
	SearchResult,
	NoteContent,
	BinaryContent,
	ListNotesParams,
	NoteListItem,
	NoteOutline,
	InspectLinksParams,
	InspectLinksResult,
	BacklinkContext,
	EmbedLinkItem,
	NeighborhoodLink,
	UnlinkedMention,
	VaultOverviewParams,
	VaultOverviewResult,
} from '../../core/types/vault';
import {
	AppliedChangeSet,
	AppliedOperation,
	ChangeSet,
	ChangeSetSnapshot,
	CurrentFileState,
	FileSnapshot,
	MoveSnapshot,
	MutationService,
	RollbackResult,
} from '../../core/types/changes';
import { MAX_BINARY_READ_BYTES, binaryMimeForPath } from '../../core/files';
import { applyOperationToContent } from '../../core/transactions/overlay';
import {
	filteredProperties,
	isEmptyNoteFilter,
	matchesNoteFilter,
	type NoteFilter,
} from '../../core/note-filter';
import {
	MAX_UNLINKED_SCAN_FILES,
	MAX_UNLINKED_SCAN_MS,
	buildVaultLinksResult,
	collectMentionTerms,
	computeTwoHopNeighborhood,
	deduplicateEmbeds,
	extractBacklinkContext,
	findFirstUnlinkedMention,
	getNoteOutgoingLinks,
	getRankedBacklinks,
	isPathInFolder,
	normalizeFolderPrefix,
	parseInspectLinksParams,
} from '../../core/link-graph';
import {
	buildVaultOverview,
	extractNoteTags,
	isHiddenVaultPath,
	parseVaultOverviewParams,
	type VaultOverviewNoteInput,
} from '../../core/vault-overview';
import { ObsidianMetadataAdapter } from './metadata';

export class ObsidianVaultAdapter implements VaultService, MutationService {
	private app: App;
	private metadataAdapter: ObsidianMetadataAdapter;

	constructor(app: App) {
		this.app = app;
		this.metadataAdapter = new ObsidianMetadataAdapter(app.metadataCache);
	}

	normalizePath(rawPath: string): string {
		let p = rawPath.trim().replace(/\\/g, '/').replace(/^\/+/, '');
		// Only default to .md when there is no file extension at all
		const basename = p.split('/').pop() || '';
		if (!basename.includes('.')) {
			p += '.md';
		}
		return obsNormalizePath(p);
	}

	isPathWithinVault(rawPath: string): boolean {
		const p = rawPath.trim().replace(/\\/g, '/');
		if (
			!p ||
			p.includes('\0') ||
			p.includes('..') ||
			p.startsWith('/') ||
			p.includes('://') ||
			/^[A-Za-z]:/.test(p)
		) {
			return false;
		}
		const configDirLower = this.app.vault.configDir
			.replace(/^\/+|\/+$/g, '')
			.toLowerCase();
		const segments = p.split('/').filter(Boolean);
		for (const seg of segments) {
			const lower = seg.toLowerCase();
			if (lower === configDirLower || lower === '.git') {
				return false;
			}
		}
		return true;
	}

	async fileExists(path: string): Promise<boolean> {
		const norm = this.normalizePath(path);
		const file = this.app.vault.getAbstractFileByPath(norm);
		if (file instanceof TFile) return true;
		const fallback = this.metadataAdapter.getFirstLinkpathDest(path, '');
		return fallback instanceof TFile;
	}

	async getFileMtime(path: string): Promise<number | null> {
		const norm = this.normalizePath(path);
		let file = this.app.vault.getAbstractFileByPath(norm);
		if (!(file instanceof TFile)) {
			file = this.metadataAdapter.getFirstLinkpathDest(path, '');
		}
		return file instanceof TFile ? file.stat.mtime : null;
	}

	async headingExists(path: string, heading: string): Promise<boolean> {
		const norm = this.normalizePath(path);
		let file = this.app.vault.getAbstractFileByPath(norm);
		if (!(file instanceof TFile)) {
			file = this.metadataAdapter.getFirstLinkpathDest(path, '');
		}
		if (!(file instanceof TFile)) return false;

		const cache = this.metadataAdapter.getFileCache(file);
		if (!cache?.headings || cache.headings.length === 0) return false;

		const cleanTarget = heading.trim().toLowerCase().replace(/^#+\s*/, '');
		return cache.headings.some(
			(h) => h.heading.trim().toLowerCase() === cleanTarget,
		);
	}

	async searchNotes(params: SearchNotesParams): Promise<SearchResult[]> {
		const query = params.query.trim().toLowerCase();
		if (!query) {
			return [];
		}

		const terms = query.split(/\s+/).filter(Boolean);
		const limit = params.limit ?? 10;
		const files = this.app.vault.getFiles();
		const allResults: SearchResult[] = [];

		for (const file of files) {
			const baseLower = file.basename.toLowerCase();
			const pathLower = file.path.toLowerCase();
			const cache = this.metadataAdapter.getFileCache(file);

			// 1. Title / Path Match
			if (baseLower === query) {
				allResults.push({
					path: file.path,
					score: 30,
					matchType: 'title',
					snippet: file.basename,
				});
			} else if (baseLower.includes(query)) {
				allResults.push({
					path: file.path,
					score: 20,
					matchType: 'title',
					snippet: file.basename,
				});
			} else {
				const titleMatches = terms.filter((t) =>
					baseLower.includes(t),
				).length;
				if (titleMatches > 0) {
					allResults.push({
						path: file.path,
						score: 10 + titleMatches * 3,
						matchType: 'title',
						snippet: file.basename,
					});
				} else if (terms.some((t) => pathLower.includes(t))) {
					allResults.push({
						path: file.path,
						score: 8,
						matchType: 'title',
						snippet: file.path,
					});
				}
			}

			// 2. Headings Match
			if (cache?.headings) {
				for (const h of cache.headings) {
					const hLower = h.heading.toLowerCase();
					if (hLower === query) {
						allResults.push({
							path: file.path,
							heading: h.heading,
							score: 25,
							matchType: 'heading',
							snippet: h.heading,
						});
					} else if (hLower.includes(query)) {
						allResults.push({
							path: file.path,
							heading: h.heading,
							score: 18,
							matchType: 'heading',
							snippet: h.heading,
						});
					} else {
						const hMatches = terms.filter((t) =>
							hLower.includes(t),
						).length;
						if (hMatches > 0) {
							allResults.push({
								path: file.path,
								heading: h.heading,
								score: 12 + hMatches * 2,
								matchType: 'heading',
								snippet: h.heading,
							});
						}
					}
				}
			}

			// 3. Properties / Tags / Frontmatter Match
			if (cache?.tags) {
				for (const t of cache.tags) {
					const tLower = t.tag.toLowerCase();
					if (
						tLower.includes(query) ||
						terms.some((term) => tLower.includes(term))
					) {
						allResults.push({
							path: file.path,
							score: 14,
							matchType: 'property',
							snippet: `tag: ${t.tag}`,
						});
					}
				}
			}

			if (cache?.frontmatter) {
				for (const [k, v] of Object.entries(cache.frontmatter)) {
					if (k === 'position') continue;
					const strVal = String(v ?? '');
					const strValLower = strVal.toLowerCase();
					const kLower = k.toLowerCase();

					if (
						kLower.includes(query) ||
						strValLower.includes(query) ||
						terms.some((term) => strValLower.includes(term))
					) {
						allResults.push({
							path: file.path,
							score: 12,
							matchType: 'property',
							snippet: `${k}: ${strVal}`,
						});
					}
				}
			}

			// 4. Links Match
			if (cache?.links) {
				for (const link of cache.links) {
					const lLower = link.link.toLowerCase();
					if (
						lLower.includes(query) ||
						terms.some((t) => lLower.includes(t))
					) {
						const enclosingHeading = this.findHeadingForOffset(
							cache?.headings,
							link.position.start.offset,
						);
						allResults.push({
							path: file.path,
							heading: enclosingHeading,
							score: 10,
							matchType: 'link',
							snippet: `[[${link.link}]]`,
						});
					}
				}
			}

			// 5. Body text search (other file types are found by name only)
			if (file.extension !== 'md') continue;
			const content = await this.app.vault.cachedRead(file);
			const contentLower = content.toLowerCase();

			for (const term of terms) {
				let index = contentLower.indexOf(term);
				let count = 0;

				while (index !== -1 && count < 2) {
					count++;

					const start = Math.max(0, index - 40);
					const end = Math.min(
						content.length,
						index + term.length + 60,
					);
					let snippet = content
						.slice(start, end)
						.replace(/\n+/g, ' ')
						.trim();
					if (start > 0) snippet = '...' + snippet;
					if (end < content.length) snippet = snippet + '...';

					const enclosingHeading = this.findHeadingForOffset(
						cache?.headings,
						index,
					);

					allResults.push({
						path: file.path,
						heading: enclosingHeading,
						score: 8,
						matchType: 'text',
						snippet,
					});

					index = contentLower.indexOf(term, index + term.length);
				}
			}
		}

		allResults.sort((a, b) => b.score - a.score);
		return allResults.slice(0, limit);
	}

	async readNote(params: ReadNoteParams): Promise<NoteContent | null> {
		const targetPath = params.path.trim();
		if (!targetPath) {
			return null;
		}

		let file = this.app.vault.getAbstractFileByPath(targetPath);
		if (!(file instanceof TFile)) {
			file = this.metadataAdapter.getFirstLinkpathDest(targetPath, '');
		}

		if (!(file instanceof TFile)) {
			return null;
		}

		const content = await this.app.vault.cachedRead(file);
		const mtime = file.stat.mtime;

		if (!params.heading) {
			return {
				path: file.path,
				content,
				mtime,
			};
		}

		const targetHeading = params.heading
			.trim()
			.toLowerCase()
			.replace(/^#+\s*/, '');
		const cache = this.metadataAdapter.getFileCache(file);

		if (cache?.headings && cache.headings.length > 0) {
			const targetItem = cache.headings.find(
				(h) => h.heading.trim().toLowerCase() === targetHeading,
			);

			if (targetItem) {
				const startOffset = targetItem.position.start.offset;
				const currentLevel = targetItem.level;
				let endOffset = content.length;

				const targetIdx = cache.headings.indexOf(targetItem);
				for (let j = targetIdx + 1; j < cache.headings.length; j++) {
					const nextItem = cache.headings[j];
					if (nextItem && nextItem.level <= currentLevel) {
						endOffset = nextItem.position.start.offset;
						break;
					}
				}

				return {
					path: file.path,
					heading: targetItem.heading,
					content: content.slice(startOffset, endOffset).trim(),
					mtime,
				};
			}
		}

		return {
			path: file.path,
			heading: params.heading,
			content,
			mtime,
		};
	}

	async readBinary(path: string): Promise<BinaryContent | null> {
		const targetPath = path.trim();
		if (!targetPath) return null;
		let file = this.app.vault.getAbstractFileByPath(targetPath);
		if (!(file instanceof TFile)) {
			file = this.metadataAdapter.getFirstLinkpathDest(targetPath, '');
		}
		if (!(file instanceof TFile)) return null;
		const mimeType = binaryMimeForPath(file.path);
		if (!mimeType) return null;
		if (file.stat.size > MAX_BINARY_READ_BYTES) {
			throw new Error(
				`"${file.path}" is too large to read (limit ${MAX_BINARY_READ_BYTES / 1024 / 1024} MB).`,
			);
		}
		return {
			path: file.path,
			mimeType,
			data: arrayBufferToBase64(await this.app.vault.readBinary(file)),
			size: file.stat.size,
			mtime: file.stat.mtime,
		};
	}

	async listNotes(params?: ListNotesParams): Promise<NoteListItem[]> {
		const folderFilter = params?.folder
			? params.folder.trim().replace(/^\/+|\/+$/g, '').toLowerCase()
			: '';
		const tagFilter = params?.tag
			? params.tag.trim().replace(/^#/, '').toLowerCase()
			: '';
		const sortBy = params?.sortBy ?? 'mtime';
		const limit = Math.min(Math.max(params?.limit ?? 50, 1), 200);
		const filter: NoteFilter = {
			where: params?.where,
			hasProperties: params?.hasProperties,
			modifiedAfter: params?.modifiedAfter,
			modifiedBefore: params?.modifiedBefore,
		};
		const filtering = !isEmptyNoteFilter(filter);

		const files = this.app.vault.getMarkdownFiles();
		const items: NoteListItem[] = [];

		for (const file of files) {
			if (folderFilter) {
				const pathLower = file.path.toLowerCase();
				if (
					!pathLower.startsWith(`${folderFilter}/`) &&
					pathLower !== folderFilter
				) {
					continue;
				}
			}

			const cache = this.metadataAdapter.getFileCache(file);
			const tags = extractNoteTags(
				cache?.tags?.map((t) => t.tag),
				cache?.frontmatter,
			);
			if (tagFilter) {
				const matchesTag = tags.some((t) => {
					const clean = t.replace(/^#/, '').toLowerCase();
					return (
						clean === tagFilter ||
						clean.startsWith(`${tagFilter}/`)
					);
				});
				if (!matchesTag) continue;
			}

			const frontmatter: Record<string, unknown> | undefined = cache?.frontmatter;
			if (filtering && !matchesNoteFilter({ frontmatter, mtime: file.stat.mtime }, filter)) {
				continue;
			}

			items.push({
				path: file.path,
				basename: file.basename,
				mtime: file.stat.mtime,
				tags: tags.length > 0 ? tags : undefined,
				properties: filtering ? filteredProperties(frontmatter, filter) : undefined,
			});
		}

		if (sortBy === 'name') {
			items.sort((a, b) => a.path.localeCompare(b.path));
		} else {
			items.sort((a, b) => b.mtime - a.mtime);
		}

		return items.slice(0, limit);
	}

	async getNoteOutline(path: string): Promise<NoteOutline | null> {
		const targetPath = path.trim();
		if (!targetPath) return null;

		let file = this.app.vault.getAbstractFileByPath(targetPath);
		if (!(file instanceof TFile)) {
			file = this.metadataAdapter.getFirstLinkpathDest(targetPath, '');
		}
		if (!(file instanceof TFile)) return null;

		const content = await this.app.vault.cachedRead(file);
		const cache = this.metadataAdapter.getFileCache(file);

		const headings = (cache?.headings ?? []).map((h) => ({
			heading: h.heading,
			level: h.level,
			line: h.position.start.line,
		}));

		let frontmatter: Record<string, unknown> | undefined;
		if (cache?.frontmatter) {
			const cleaned: Record<string, unknown> = {};
			for (const [k, v] of Object.entries(cache.frontmatter)) {
				if (k !== 'position') {
					cleaned[k] = v;
				}
			}
			if (Object.keys(cleaned).length > 0) {
				frontmatter = cleaned;
			}
		}

		const tags = extractNoteTags(
			cache?.tags?.map((t) => t.tag),
			frontmatter,
		);

		const outgoingLinks = Array.from(
			new Set((cache?.links ?? []).map((l) => l.link)),
		);
		const backlinks = this.metadataAdapter.getBacklinks(file.path);

		return {
			path: file.path,
			headings,
			frontmatter,
			tags,
			outgoingLinks,
			backlinks,
			mtime: file.stat.mtime,
			charCount: content.length,
		};
	}

	async getBacklinks(path: string): Promise<string[]> {
		const file = this.resolveFile(path);
		return file ? this.metadataAdapter.getBacklinks(file.path) : [];
	}

	async getVaultOverview(
		params?: VaultOverviewParams,
	): Promise<VaultOverviewResult> {
		const parsed = parseVaultOverviewParams(params ?? {});
		if (parsed.folder && !this.isPathWithinVault(parsed.folder)) {
			throw new Error(
				`Invalid folder "${parsed.folder}": folder must stay within the vault.`,
			);
		}

		const folderPrefix = normalizeFolderPrefix(parsed.folder);
		const notes: VaultOverviewNoteInput[] = [];
		for (const file of this.app.vault.getMarkdownFiles()) {
			if (!this.isPathWithinVault(file.path)) continue;
			if (isHiddenVaultPath(file.path)) continue;
			if (!isPathInFolder(file.path, folderPrefix)) continue;

			const cache = this.metadataAdapter.getFileCache(file);
			notes.push({
				path: file.path,
				inlineTags: cache?.tags?.map((t) => t.tag),
				frontmatter: cache?.frontmatter,
			});
		}

		return buildVaultOverview(notes, parsed);
	}

	async inspectLinks(
		params: InspectLinksParams,
	): Promise<InspectLinksResult | null> {
		const parsed = parseInspectLinksParams(params);
		if (parsed.path && !this.isPathWithinVault(parsed.path)) {
			throw new Error(
				`Invalid path "${parsed.path}": path must stay within the vault.`,
			);
		}
		if (parsed.folder && !this.isPathWithinVault(parsed.folder)) {
			throw new Error(
				`Invalid folder "${parsed.folder}": folder must stay within the vault.`,
			);
		}

		const resolvedLinks = this.metadataAdapter.getResolvedLinks();
		const unresolvedLinks = this.metadataAdapter.getUnresolvedLinks();

		if (parsed.view) {
			const notePaths = this.app.vault
				.getMarkdownFiles()
				.map((f) => f.path)
				.filter((p) => this.isPathWithinVault(p));
			return buildVaultLinksResult({
				view: parsed.view,
				folder: parsed.folder,
				limit: parsed.limit,
				notePaths,
				resolvedLinks,
				unresolvedLinks,
			});
		}

		const targetPath = parsed.path ?? '';
		const targetFile = this.resolveFile(targetPath);
		if (!targetFile) return null;
		if (!this.isPathWithinVault(targetFile.path)) {
			throw new Error(
				`Invalid path "${targetFile.path}": path must stay within the vault.`,
			);
		}

		const { outgoing, unresolved } = getNoteOutgoingLinks(
			targetFile.path,
			resolvedLinks,
			unresolvedLinks,
		);

		const rawEmbeds: EmbedLinkItem[] = this.metadataAdapter
			.getEmbeds(targetFile)
			.map((embed) => {
				const linkPath = parseLinktext(embed.link).path;
				const dest = linkPath
					? this.metadataAdapter.getFirstLinkpathDest(linkPath, targetFile.path)
					: null;
				const displayText =
					embed.displayText && embed.displayText !== embed.link
						? embed.displayText
						: undefined;
				return {
					link: embed.link,
					resolvedPath: dest ? dest.path : null,
					...(displayText ? { displayText } : {}),
				};
			});
		const embeds = deduplicateEmbeds(rawEmbeds);

		const rankedBacklinks = getRankedBacklinks(targetFile.path, resolvedLinks);
		const totalBacklinks = rankedBacklinks.length;
		const cappedBacklinks = rankedBacklinks.slice(0, parsed.limit);
		const backlinksTruncated = totalBacklinks > parsed.limit;

		const backlinks: BacklinkContext[] = [];
		for (const entry of cappedBacklinks) {
			const sourceFile = this.app.vault.getAbstractFileByPath(entry.path);
			if (!(sourceFile instanceof TFile)) {
				backlinks.push({ path: entry.path, count: entry.count });
				continue;
			}

			const sourceCache = this.metadataAdapter.getFileCache(sourceFile);
			const bodyRefs = [
				...(sourceCache?.links ?? []),
				...(sourceCache?.embeds ?? []),
			];
			let matchLine: number | undefined;
			let matchCol: number | undefined;
			for (const ref of bodyRefs) {
				const linkPath = parseLinktext(ref.link).path;
				if (!linkPath) continue;
				const dest = this.metadataAdapter.getFirstLinkpathDest(
					linkPath,
					sourceFile.path,
				);
				if (dest?.path === targetFile.path) {
					const line = ref.position.start.line;
					if (matchLine === undefined || line < matchLine) {
						matchLine = line;
						matchCol = ref.position.start.col;
					}
				}
			}

			let frontmatterKey: string | undefined;
			let frontmatterOriginal: string | undefined;
			if (matchLine === undefined && sourceCache?.frontmatterLinks) {
				for (const fmLink of sourceCache.frontmatterLinks) {
					const linkPath = parseLinktext(fmLink.link).path;
					if (!linkPath) continue;
					const dest = this.metadataAdapter.getFirstLinkpathDest(
						linkPath,
						sourceFile.path,
					);
					if (dest?.path === targetFile.path) {
						frontmatterKey = fmLink.key;
						frontmatterOriginal = fmLink.original;
						break;
					}
				}
			}

			const sourceContent = await this.app.vault.cachedRead(sourceFile);
			const headings = sourceCache?.headings?.map((h) => ({
				heading: h.heading,
				line: h.position.start.line,
			}));
			const context = extractBacklinkContext({
				content: sourceContent,
				headings,
				matchLine,
				matchCol,
				frontmatterKey,
				frontmatterOriginal,
				targetPath: targetFile.path,
				targetBasename: targetFile.basename,
			});
			backlinks.push({
				path: entry.path,
				count: entry.count,
				...context,
			});
		}

		let neighborhood: NeighborhoodLink[] | undefined;
		let neighborhoodTruncated = false;
		if (parsed.depth === 2) {
			const twoHop = computeTwoHopNeighborhood(
				targetFile.path,
				resolvedLinks,
				parsed.limit,
			);
			neighborhood = twoHop.neighborhood;
			neighborhoodTruncated = twoHop.truncated;
		}

		let unlinkedMentions: UnlinkedMention[] | undefined;
		let unlinkedMentionsTruncated = false;
		if (parsed.includeUnlinkedMentions) {
			const terms = collectMentionTerms(
				targetFile.basename,
				this.metadataAdapter.getAliases(targetFile),
			);
			unlinkedMentions = [];
			if (terms.length > 0) {
				const folderPrefix = normalizeFolderPrefix(parsed.folder);
				const candidates = this.app.vault
					.getMarkdownFiles()
					.filter(
						(f) =>
							f.path !== targetFile.path &&
							this.isPathWithinVault(f.path) &&
							isPathInFolder(f.path, folderPrefix),
					)
					.sort((a, b) => b.stat.mtime - a.stat.mtime);

				const startMs = Date.now();
				let scanned = 0;
				for (const candidate of candidates) {
					if (unlinkedMentions.length >= parsed.limit) {
						unlinkedMentionsTruncated = true;
						break;
					}
					if (
						scanned >= MAX_UNLINKED_SCAN_FILES ||
						Date.now() - startMs >= MAX_UNLINKED_SCAN_MS
					) {
						unlinkedMentionsTruncated = true;
						break;
					}
					scanned++;
					const text = await this.app.vault.cachedRead(candidate);
					const match = findFirstUnlinkedMention(text, terms);
					if (match) {
						unlinkedMentions.push({ path: candidate.path, ...match });
					}
				}
			}
		}

		return {
			mode: 'note',
			path: targetFile.path,
			outgoing,
			unresolved,
			embeds,
			backlinks,
			totalBacklinks,
			...(backlinksTruncated ? { backlinksTruncated: true } : {}),
			...(neighborhood !== undefined ? { neighborhood } : {}),
			...(neighborhoodTruncated ? { neighborhoodTruncated: true } : {}),
			...(unlinkedMentions !== undefined ? { unlinkedMentions } : {}),
			...(unlinkedMentionsTruncated
				? { unlinkedMentionsTruncated: true }
				: {}),
		};
	}

	/** The file at a path, or the note a link to it resolves to. */
	private resolveFile(path: string): TFile | null {
		const file = this.app.vault.getAbstractFileByPath(this.normalizePath(path));
		if (file instanceof TFile) return file;
		const linked = this.metadataAdapter.getFirstLinkpathDest(path, '');
		return linked instanceof TFile ? linked : null;
	}

	private async ensureParentFolder(normPath: string): Promise<void> {
		const parts = normPath.split('/');
		if (parts.length < 2) return;
		const folderPath = parts.slice(0, -1).join('/');
		if (!this.app.vault.getAbstractFileByPath(folderPath)) {
			await this.app.vault.createFolder(folderPath);
		}
	}

	async createNote(path: string, content: string): Promise<void> {
		const norm = this.normalizePath(path);
		await this.ensureParentFolder(norm);
		await this.app.vault.create(norm, content);
	}

	async patchSection(
		path: string,
		heading: string,
		newContent: string,
	): Promise<void> {
		const norm = this.normalizePath(path);
		let file = this.app.vault.getAbstractFileByPath(norm);
		if (!(file instanceof TFile)) {
			file = this.metadataAdapter.getFirstLinkpathDest(path, '');
		}
		if (!(file instanceof TFile)) {
			throw new Error(`File not found in vault: ${path}`);
		}

		const fullContent = await this.app.vault.read(file);
		const cache = this.metadataAdapter.getFileCache(file);
		const cleanTarget = heading.trim().toLowerCase().replace(/^#+\s*/, '');

		const targetItem = cache?.headings?.find(
			(h) => h.heading.trim().toLowerCase() === cleanTarget,
		);

		if (targetItem && cache?.headings) {
			const startOffset = targetItem.position.start.offset;
			const currentLevel = targetItem.level;
			let endOffset = fullContent.length;

			const targetIdx = cache.headings.indexOf(targetItem);
			for (let j = targetIdx + 1; j < cache.headings.length; j++) {
				const nextItem = cache.headings[j];
				if (nextItem && nextItem.level <= currentLevel) {
					endOffset = nextItem.position.start.offset;
					break;
				}
			}

			let replacement = newContent;
			if (!newContent.trim().startsWith('#')) {
				const hashes = '#'.repeat(targetItem.level);
				replacement = `${hashes} ${targetItem.heading}\n\n${newContent.trim()}\n\n`;
			} else {
				replacement = `${newContent.trim()}\n\n`;
			}

			const updated =
				fullContent.slice(0, startOffset) +
				replacement +
				fullContent.slice(endOffset).trimStart();

			await this.app.vault.modify(file, updated);
		} else {
			const toAppend = `\n\n## ${heading}\n\n${newContent.trim()}\n`;
			await this.app.vault.append(file, toAppend);
		}
	}

	private findHeadingForOffset(
		headings:
			| { heading: string; position: { start: { offset: number } } }[]
			| undefined,
		offset: number,
	): string | undefined {
		if (!headings || headings.length === 0) {
			return undefined;
		}

		let current: string | undefined;
		for (const h of headings) {
			if (h.position.start.offset <= offset) {
				current = h.heading;
			} else {
				break;
			}
		}
		return current;
	}

	async apply(changeSet: ChangeSet): Promise<AppliedChangeSet> {
		const appliedOps: AppliedOperation[] = [];

		for (const op of changeSet.operations) {
			let previousContent: string | undefined;

			if (op.type === 'create') {
				await this.createNote(op.path, op.content);
				appliedOps.push({
					operation: op,
					appliedAt: Date.now(),
					previousContent: undefined,
				});
			} else if (op.type === 'patch-section') {
				const existing = await this.readNote({
					path: op.path,
					heading: op.heading,
				});
				previousContent = existing?.content;
				await this.patchSection(op.path, op.heading, op.content);
				appliedOps.push({
					operation: op,
					appliedAt: Date.now(),
					previousContent,
				});
			} else if (op.type === 'edit') {
				const norm = this.normalizePath(op.path);
				let file = this.app.vault.getAbstractFileByPath(norm);
				if (!(file instanceof TFile)) {
					file = this.metadataAdapter.getFirstLinkpathDest(op.path, '');
				}
				if (file instanceof TFile) {
					previousContent = await this.app.vault.read(file);
					await this.app.vault.modify(file, op.content);
				} else {
					throw new Error(`File not found to edit: "${op.path}"`);
				}
				appliedOps.push({
					operation: op,
					appliedAt: Date.now(),
					previousContent,
				});
			} else if (
				op.type === 'replace-block' ||
				op.type === 'append' ||
				op.type === 'update-frontmatter'
			) {
				const norm = this.normalizePath(op.path);
				let file = this.app.vault.getAbstractFileByPath(norm);
				if (!(file instanceof TFile)) {
					file = this.metadataAdapter.getFirstLinkpathDest(op.path, '');
				}
				if (!(file instanceof TFile)) {
					throw new Error(`File not found for ${op.type}: "${op.path}"`);
				}
				previousContent = await this.app.vault.read(file);
				const next = applyOperationToContent(previousContent, op);
				if (!next.ok) {
					throw new Error(next.message);
				}
				await this.app.vault.modify(file, next.content);
				appliedOps.push({
					operation: op,
					appliedAt: Date.now(),
					previousContent,
				});
			} else if (op.type === 'move') {
				const file = this.resolveFile(op.path);
				if (!file) throw new Error(`File not found to move: "${op.path}"`);
				const target = this.normalizePath(op.newPath);
				await this.ensureParentFolder(target);
				// Updates links to the file, following the user's "Automatically update internal links" setting.
				await this.app.fileManager.renameFile(file, target);
				appliedOps.push({ operation: op, appliedAt: Date.now() });
			} else if (op.type === 'delete') {
				const file = this.resolveFile(op.path);
				if (!file) throw new Error(`File not found to delete: "${op.path}"`);
				previousContent = await this.app.vault.read(file);
				await this.app.fileManager.trashFile(file);
				appliedOps.push({ operation: op, appliedAt: Date.now(), previousContent });
			}
		}

		changeSet.status = 'applied';

		return {
			id: changeSet.id,
			appliedAt: Date.now(),
			operations: appliedOps,
		};
	}

	async captureSnapshot(changeSet: ChangeSet): Promise<ChangeSetSnapshot> {
		const files: FileSnapshot[] = [];
		const moves: MoveSnapshot[] = [];
		const seenPaths = new Set<string>();

		for (const op of changeSet.operations) {
			if (op.type === 'move') {
				// The moved file itself is not copied (it may be an attachment): undo moves it
				// back, then restores the notes whose links the move rewrote.
				const file = this.resolveFile(op.path);
				if (!file) continue;
				moves.push({ from: file.path, to: this.normalizePath(op.newPath) });
				for (const source of this.metadataAdapter.getBacklinks(file.path)) {
					if (seenPaths.has(source)) continue;
					const linking = this.app.vault.getAbstractFileByPath(source);
					if (!(linking instanceof TFile)) continue;
					seenPaths.add(source);
					files.push({
						path: source,
						content: await this.app.vault.read(linking),
						existed: true,
					});
				}
				continue;
			}

			const norm = this.normalizePath(op.path);
			if (seenPaths.has(norm)) continue;
			seenPaths.add(norm);

			let file = this.app.vault.getAbstractFileByPath(norm);
			if (!(file instanceof TFile)) {
				file = this.metadataAdapter.getFirstLinkpathDest(op.path, '');
			}

			if (file instanceof TFile) {
				const content = await this.app.vault.read(file);
				files.push({
					path: file.path,
					content,
					existed: true,
				});
			} else {
				files.push({
					path: norm,
					content: undefined,
					existed: false,
				});
			}
		}

		return {
			changeSetId: changeSet.id,
			createdAt: Date.now(),
			files,
			...(moves.length > 0 ? { moves } : {}),
		};
	}

	async readCurrentFile(path: string): Promise<CurrentFileState> {
		let file = this.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile)) {
			const norm = this.normalizePath(path);
			if (norm !== path) {
				file = this.app.vault.getAbstractFileByPath(norm);
			}
		}
		if (!(file instanceof TFile)) {
			return { exists: false };
		}
		if (binaryMimeForPath(file.path)) {
			return { exists: true };
		}
		const content = await this.app.vault.read(file);
		return { exists: true, content };
	}

	async rollback(snapshot: ChangeSetSnapshot): Promise<RollbackResult> {
		const errors: string[] = [];
		let restoredCount = 0;

		for (const move of [...(snapshot.moves ?? [])].reverse()) {
			try {
				const file = this.app.vault.getAbstractFileByPath(move.to);
				if (!(file instanceof TFile)) {
					throw new Error(`"${move.to}" is no longer there`);
				}
				if (this.app.vault.getAbstractFileByPath(move.from)) {
					throw new Error(`a file already exists at "${move.from}"`);
				}
				await this.ensureParentFolder(move.from);
				await this.app.fileManager.renameFile(file, move.from);
				restoredCount++;
			} catch (err) {
				errors.push(
					`Failed to move ${move.to} back to ${move.from}: ${err instanceof Error ? err.message : String(err)}`,
				);
			}
		}
		// Restoring the linking notes would point their links at a file that wasn't moved back.
		if (errors.length > 0) {
			return { success: false, rolledBack: false, restoredCount, errors };
		}

		for (const fileSnap of snapshot.files) {
			try {
				let file = this.app.vault.getAbstractFileByPath(fileSnap.path);
				if (!(file instanceof TFile)) {
					const norm = this.normalizePath(fileSnap.path);
					if (norm !== fileSnap.path) {
						file = this.app.vault.getAbstractFileByPath(norm);
					}
				}

				if (fileSnap.existed && fileSnap.content !== undefined) {
					if (file instanceof TFile) {
						await this.app.vault.modify(file, fileSnap.content);
					} else {
						await this.createNote(fileSnap.path, fileSnap.content);
					}
					restoredCount++;
				} else if (!fileSnap.existed && file instanceof TFile) {
					await this.app.fileManager.trashFile(file);
					restoredCount++;
				}
			} catch (err) {
				errors.push(
					`Failed to restore ${fileSnap.path}: ${err instanceof Error ? err.message : String(err)}`,
				);
			}
		}

		const success = errors.length === 0;
		return {
			success,
			rolledBack: success,
			restoredCount,
			errors,
		};
	}
}
