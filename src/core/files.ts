/** File-type facts shared by the read tools, write validation, and the prompt bar. */

import type { MediaInput } from './types/model';

/** File extensions that can be attached to a prompt, with their MIME types. */
export const MEDIA_TYPES_BY_EXTENSION: Record<string, string> = {
	png: 'image/png',
	jpg: 'image/jpeg',
	jpeg: 'image/jpeg',
	gif: 'image/gif',
	webp: 'image/webp',
	bmp: 'image/bmp',
	svg: 'image/svg+xml',
	avif: 'image/avif',
	mp4: 'video/mp4',
	webm: 'video/webm',
	// Same container as MP4; agy saves 'video/quicktime' without an extension and cannot reopen it.
	mov: 'video/mp4',
	mkv: 'video/x-matroska',
	ogv: 'video/ogg',
	mp3: 'audio/mpeg',
	wav: 'audio/wav',
	m4a: 'audio/mp4',
	ogg: 'audio/ogg',
	flac: 'audio/flac',
	pdf: 'application/pdf',
};

/** Non-text files that can be read from the vault but not attached to a prompt. */
const READ_ONLY_TYPES_BY_EXTENSION: Record<string, string> = {
	tif: 'image/tiff',
	tiff: 'image/tiff',
	aac: 'audio/aac',
	opus: 'audio/ogg',
	docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
	xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
	pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

/** Text files Obsidian opens, or the agent may write, besides Markdown. */
const TEXT_EXTENSIONS = new Set([
	'md',
	'canvas',
	'base',
	'json',
	'css',
	'txt',
	'csv',
	'tsv',
	'js',
	'mjs',
	'cjs',
	'ts',
	'html',
	'htm',
	'xml',
	'yaml',
	'yml',
	'toml',
	'ini',
	'tex',
	'bib',
	'org',
	'rst',
	'adoc',
	'sql',
	'sh',
	'py',
	'log',
]);

/**
 * Whether a path ends in a file extension Antidian knows. A note named
 * "Dr. Smith" or "v1.2 release" has a dot in its name but no extension, so it
 * gets `.md` like any other note name.
 */
export function hasKnownExtension(path: string): boolean {
	const ext = extensionOf(path);
	return ext.length > 0 && (TEXT_EXTENSIONS.has(ext) || ext in MEDIA_TYPES_BY_EXTENSION || ext in READ_ONLY_TYPES_BY_EXTENSION);
}

/** Largest non-text file handed to the model: the limit of agy's own file reader. */
export const MAX_BINARY_READ_BYTES = 100 * 1024 * 1024;

function extensionOf(path: string): string {
	return /\.([^./\\]+)$/.exec(path.trim())?.[1]?.toLowerCase() ?? '';
}

/** What an attachment is, by MIME type; undefined for what cannot be attached. */
export function mediaKind(mimeType: string): MediaInput['type'] | undefined {
	const kind = mimeType.split('/')[0];
	if (kind === 'image' || kind === 'video' || kind === 'audio') return kind;
	return mimeType === 'application/pdf' ? 'pdf' : undefined;
}

/**
 * Tells the model the names of attached files, which `agy` leaves out: the
 * user may ask about one by name, and a vault file can be linked by its path.
 */
export function describeAttachments(media: MediaInput[] = []): string | undefined {
	if (!media.some((m) => m.name)) return undefined;
	const lines = media.map((m, i) => {
		const where = m.vaultPath ? ` (in the vault: ${m.vaultPath})` : '';
		return `${i + 1}. ${m.type}: ${m.name ?? 'unnamed'}${where}`;
	});
	return `Files attached to this message, in order:\n${lines.join('\n')}`;
}

/** MIME type for a file name or path by extension, if it can be attached. */
export function mediaMimeForName(name: string): string | undefined {
	return MEDIA_TYPES_BY_EXTENSION[extensionOf(name)];
}

/**
 * MIME type of a non-text file the model can read, by extension. SVG is text:
 * it is read (and edited) as source.
 */
export function binaryMimeForPath(path: string): string | undefined {
	const ext = extensionOf(path);
	if (ext === 'svg') return undefined;
	return READ_ONLY_TYPES_BY_EXTENSION[ext] ?? MEDIA_TYPES_BY_EXTENSION[ext];
}
