// The parts of the `obsidian` module ObsidianVaultAdapter uses at runtime, plus
// an in-memory App whose metadata cache parses headings like Obsidian's.

export class TFile {
	constructor(path, mtime) {
		this.path = path;
		this.name = path.split('/').pop();
		const dot = this.name.lastIndexOf('.');
		this.basename = dot > 0 ? this.name.slice(0, dot) : this.name;
		this.extension = dot > 0 ? this.name.slice(dot + 1) : '';
		this.stat = { mtime, ctime: mtime, size: 0 };
	}
}
export class TFolder {
	constructor(path) {
		this.path = path;
	}
}
export class App {}
export class MetadataCache {}
export class Notice {}
export const CachedMetadata = undefined;
export const EmbedCache = undefined;
export const FrontmatterLinkCache = undefined;
export const LinkCache = undefined;

export function normalizePath(path) {
	const p = path
		.replace(/[\\/]+/g, '/')
		.replace(/^\/|\/$/g, '')
		.replace(/[\u00A0\u202F]/g, ' ')
		.normalize('NFC');
	return p === '' ? '/' : p;
}
export function arrayBufferToBase64(buffer) {
	return Buffer.from(buffer).toString('base64');
}
export function parseLinktext(linktext) {
	const i = linktext.indexOf('#');
	return i < 0 ? { path: linktext, subpath: '' } : { path: linktext.slice(0, i), subpath: linktext.slice(i) };
}
export function parseFrontMatterAliases() {
	return null;
}

function parseHeadings(content) {
	const headings = [];
	let offset = 0;
	for (const line of content.split('\n')) {
		const m = /^(#{1,6})\s+(.*?)\s*$/.exec(line);
		if (m) {
			headings.push({
				heading: m[2],
				level: m[1].length,
				position: { start: { offset, line: 0, col: 0 }, end: { offset: offset + line.length, line: 0, col: 0 } },
			});
		}
		offset += line.length + 1;
	}
	return { headings };
}

/** An App over in-memory files. `freezeCache()` stops re-parsing, like a cache that lags behind. */
export function createFakeApp(initialFiles = {}) {
	const files = new Map();
	const caches = new Map();
	let clock = 1000;
	let frozen = false;
	const put = (path, content) => {
		clock += 1000;
		const existing = files.get(path);
		const file = existing?.file ?? new TFile(path, clock);
		file.stat.mtime = clock;
		files.set(path, { file, content });
		if (!frozen) caches.set(path, parseHeadings(content));
		return file;
	};
	for (const [path, content] of Object.entries(initialFiles)) put(path, content);

	const vault = {
		configDir: '.obsidian',
		getAbstractFileByPath: (path) => files.get(path)?.file ?? null,
		getFiles: () => [...files.values()].map((e) => e.file),
		getMarkdownFiles: () => [...files.values()].map((e) => e.file).filter((f) => f.extension === 'md'),
		read: async (file) => files.get(file.path).content,
		cachedRead: async (file) => files.get(file.path).content,
		readBinary: async () => new ArrayBuffer(0),
		modify: async (file, content) => {
			put(file.path, content);
		},
		// Like Obsidian's: nothing else is written between the read and the write.
		process: async (file, fn) => {
			const next = fn(files.get(file.path).content);
			put(file.path, next);
			return next;
		},
		append: async (file, text) => {
			put(file.path, files.get(file.path).content + text);
		},
		create: async (path, content) => {
			if (files.has(path)) throw new Error('File already exists.');
			return put(path, content);
		},
		createFolder: async () => {},
		getAllLoadedFiles: () => {
			const folders = new Set();
			for (const path of files.keys()) {
				const parts = path.split('/').slice(0, -1);
				parts.forEach((_, i) => folders.add(parts.slice(0, i + 1).join('/')));
			}
			return [...[...folders].map((path) => new TFolder(path)), ...vault.getFiles()];
		},
	};
	/** Renames a file, or a folder with all in it, and reports each like Obsidian's `rename` event. */
	const rename = (from, to, onRename = () => {}) => {
		const moved = [];
		for (const [path, entry] of [...files]) {
			if (path !== from && !path.startsWith(`${from}/`)) continue;
			files.delete(path);
			const next = to + path.slice(from.length);
			const { mtime } = entry.file.stat;
			files.set(next, { file: Object.assign(entry.file, new TFile(next, mtime)), content: entry.content });
			caches.set(next, caches.get(path));
			moved.push([entry.file, path]);
		}
		if (moved[0]?.[1] !== from) onRename(new TFolder(to), from);
		for (const [file, oldPath] of moved) onRename(file, oldPath);
	};
	const metadataCache = {
		resolvedLinks: {},
		unresolvedLinks: {},
		getFileCache: (file) => caches.get(file.path) ?? null,
		getFirstLinkpathDest: (linkpath) => {
			const target = linkpath.replace(/\.md$/, '');
			for (const { file } of files.values()) {
				if (file.extension !== 'md') continue;
				const noExt = file.path.replace(/\.md$/, '');
				if (noExt === target || (!target.includes('/') && file.basename === target)) return file;
			}
			return null;
		},
	};
	return {
		app: {
			vault,
			metadataCache,
			fileManager: {
				renameFile: async (file, to) => rename(file.path, to),
				trashFile: async (file) => {
					files.delete(file.path);
					caches.delete(file.path);
				},
			},
		},
		rename,
		contentOf: (path) => files.get(path)?.content ?? null,
		freezeCache: () => {
			frozen = true;
		},
	};
}
