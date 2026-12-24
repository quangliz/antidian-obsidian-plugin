/**
 * Pure helpers for attaching media to a prompt (no Obsidian imports, so they are unit-testable).
 */

import { mediaKind, mediaMimeForName } from '../../core/files';
import type { MediaInput } from '../../core/types/model';

export { mediaMimeForName };

/** Upper bound for attached media files to prevent out-of-memory base64 reads. */
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

/**
 * What to attach a file as; undefined when it cannot be attached. The extension
 * decides first: the type a system reports for a known one varies
 * (`video/quicktime`, `audio/x-m4a`), and `agy` does not take every variant.
 */
export function attachmentType(
	name: string,
	reported = '',
): { type: MediaInput['type']; mimeType: string } | undefined {
	const mimeType = mediaMimeForName(name) ?? reported;
	const type = mediaKind(mimeType);
	return type && { type, mimeType };
}

const LABELS: Record<MediaInput['type'], string> = { image: 'Image', video: 'Video', audio: 'Audio', pdf: 'PDF' };
const ICONS: Record<MediaInput['type'], string> = {
	image: 'image',
	video: 'video',
	audio: 'audio-lines',
	pdf: 'file-text',
};

/** How an attachment without a preview shows: its name, or what it is, with an icon. */
export function attachmentLabel(item: MediaInput): { text: string; icon: string } {
	return { text: item.name ?? LABELS[item.type], icon: ICONS[item.type] };
}

/**
 * Local paths from clipboard text when it is only `file://` URIs (what Linux
 * file managers put on the clipboard on copy). Anything else returns [], so
 * ordinary text — including a single pasted URL among other text — pastes as text.
 */
export function parseFileUriList(text: string): string[] {
	const lines = text
		.split(/\r?\n/)
		.map((l) => l.trim())
		// text/uri-list allows # comment lines.
		.filter((l) => l && !l.startsWith('#'));
	if (lines.length === 0 || !lines.every((l) => l.startsWith('file://'))) return [];
	const paths: string[] = [];
	for (const line of lines) {
		try {
			const url = new URL(line);
			let path = decodeURIComponent(url.pathname);
			// file:///C:/x on Windows → C:/x
			if (/^\/[A-Za-z]:\//.test(path)) path = path.slice(1);
			paths.push(path);
		} catch {
			return [];
		}
	}
	return paths;
}

/**
 * Absolute local paths from clipboard text: either `file://` URIs (see
 * `parseFileUriList`) or plain absolute paths, one per line, each with a media
 * extension. Linux file managers put the plain path in text/plain, which is
 * the only clipboard type Chromium exposes on paste. Returns [] for anything
 * else, so ordinary text pastes as text.
 */
export function parseClipboardFilePaths(text: string): string[] {
	const uris = parseFileUriList(text);
	if (uris.length > 0) return uris;
	const lines = text
		.split(/\r?\n/)
		.map((l) => l.trim())
		.filter(Boolean);
	if (lines.length === 0) return [];
	const isAbsolute = (l: string) => l.startsWith('/') || /^[A-Za-z]:[\\/]/.test(l) || l.startsWith('\\\\');
	if (!lines.every((l) => isAbsolute(l) && mediaMimeForName(l) !== undefined)) return [];
	return lines;
}

/** Paths from GNOME's `x-special/gnome-copied-files` clipboard format ("copy\nfile://…"). */
export function parseGnomeCopiedFiles(text: string): string[] {
	const lines = text.split(/\r?\n/);
	if (lines[0] === 'copy' || lines[0] === 'cut') lines.shift();
	return parseFileUriList(lines.join('\n'));
}
