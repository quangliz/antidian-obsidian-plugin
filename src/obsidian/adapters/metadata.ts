import {
	CachedMetadata,
	EmbedCache,
	FrontmatterLinkCache,
	LinkCache,
	MetadataCache,
	TFile,
	parseFrontMatterAliases,
} from 'obsidian';

export class ObsidianMetadataAdapter {
	private cache: MetadataCache;

	constructor(cache: MetadataCache) {
		this.cache = cache;
	}

	getFileCache(file: TFile): CachedMetadata | null {
		return this.cache.getFileCache(file);
	}

	getFirstLinkpathDest(linkpath: string, defaultPath = ''): TFile | null {
		return this.cache.getFirstLinkpathDest(linkpath, defaultPath);
	}

	getResolvedLinks(): Record<string, Record<string, number>> {
		return this.cache.resolvedLinks ?? {};
	}

	getUnresolvedLinks(): Record<string, Record<string, number>> {
		return this.cache.unresolvedLinks ?? {};
	}

	getEmbeds(file: TFile): EmbedCache[] {
		return this.cache.getFileCache(file)?.embeds ?? [];
	}

	getLinks(file: TFile): LinkCache[] {
		return this.cache.getFileCache(file)?.links ?? [];
	}

	getFrontmatterLinks(file: TFile): FrontmatterLinkCache[] {
		return this.cache.getFileCache(file)?.frontmatterLinks ?? [];
	}

	getAliases(file: TFile): string[] {
		const raw = parseFrontMatterAliases(
			this.cache.getFileCache(file)?.frontmatter ?? null,
		);
		if (!raw) return [];
		return raw.filter(
			(alias): alias is string =>
				typeof alias === 'string' && alias.trim().length > 0,
		);
	}

	getBacklinks(targetPath: string): string[] {
		const backlinks: string[] = [];
		const resolved = this.getResolvedLinks();
		for (const [sourcePath, targets] of Object.entries(resolved)) {
			if (targets && Object.prototype.hasOwnProperty.call(targets, targetPath)) {
				backlinks.push(sourcePath);
			}
		}
		backlinks.sort();
		return backlinks;
	}
}
