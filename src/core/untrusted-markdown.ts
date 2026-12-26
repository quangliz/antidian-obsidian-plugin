/**
 * Makes Markdown written by the model safe to hand to Obsidian's renderer
 * (pure). An answer can repeat what a note or web page told the model to write,
 * and Obsidian renders it like a note of the user's: remote images load at once,
 * which can carry vault text out in their address, and embeds draw other notes
 * with everything that runs in them.
 *
 * Obsidian starts loading an image while it parses the Markdown, so this has to
 * happen in the source. A mark is put inside the syntax that starts an image,
 * an embed, or an HTML tag, which leaves it as a link or as text. The mark is
 * taken out of the rendered result again (`src/obsidian/views/untrusted-markdown.ts`),
 * so code blocks show exactly what the model wrote.
 */

/** Two private-use characters: no real text holds this pair. */
export const MARK = '\uF0A1\uF0A2';

/** Embeds of these files only show the file. Embeds of notes, canvases, and bases run what is in them. */
const MEDIA_FILE =
	/\.(?:avif|bmp|gif|jpe?g|png|svg|webp|flac|m4a|mp3|ogg|wav|webm|3gp|mkv|mov|mp4|ogv|pdf)$/i;

const EMBED = /^!\[\[([^\]|#\n]*)[^\]\n]*\]\]/;
/** An image with a plain destination: no escapes, entities, or scheme in it. */
const IMAGE = /^!\[[^[\]\\`<>\n]*\]\((?:<([^<>\\&:\n]+)>|([^()<>\\&:\s]+))(?:[ \t]+"[^"\\&<>\n]*")?\)/;
const DATA_IMAGE = /^!\[[^[\]\\`<>\n]*\]\(data:image\/(?:png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=]+\)/i;

/** Whether the image or embed starting at `text` (with `!`) only shows a file of the vault. */
function showsVaultFile(text: string): boolean {
	const embed = EMBED.exec(text);
	if (embed) return MEDIA_FILE.test(embed[1]!.trim());
	if (DATA_IMAGE.test(text)) return true;
	const image = IMAGE.exec(text);
	const target = image?.[1] ?? image?.[2];
	if (!target || target.startsWith('//') || /%(?:3a|5c)/i.test(target)) return false;
	return MEDIA_FILE.test(target.replace(/#.*$/, '').trim());
}

/** Tags that only format text. */
const TAG_NAME =
	'(?:a|abbr|address|article|b|big|blockquote|br|caption|center|cite|code|col|colgroup|dd|del|details|dfn|div|dl|dt|em|figcaption|figure|font|h[1-6]|hr|i|ins|kbd|li|mark|ol|p|pre|q|rp|rt|ruby|s|samp|section|small|span|strike|strong|sub|summary|sup|table|tbody|td|tfoot|th|thead|time|tr|tt|u|ul|var|wbr)';
/** Attributes that only format text; a style may not name an address or leave the text's place. */
const TAG_ATTRIBUTE =
	'(?:\\s+(?:open|reversed|nowrap' +
	'|(?:align|valign|title|width|height|colspan|rowspan|span|start|value|color|size|face|dir|lang|datetime|border|cellpadding|cellspacing|bgcolor|scope)\\s*=\\s*(?:"[^"<>&\\\\]*"|\'[^\'<>&\\\\]*\'|[\\w#%.-]+)' +
	'|href\\s*=\\s*(?:"[^"<>\\\\]*"|\'[^\'<>\\\\]*\')' +
	'|style\\s*=\\s*"(?![^"]*position)[^"<>&\\\\()]*"))*';
const SAFE_TAG = new RegExp(`^</?${TAG_NAME}${TAG_ATTRIBUTE}\\s*/?>`, 'i');
/** `<https://…>`, `<mailto:…>`, `<name@example.com>`, and comments. */
const NOT_A_TAG = /^<(?:[a-z][a-z0-9+.-]{1,31}:[^\s<>]*>|[^\s<>@]+@[^\s<>@]+>|!--)/i;

/** A link's `(<destination with spaces>)`. Without a `=` it could not load anything as a tag either. */
const DESTINATION = /^<[^<>=\n]*>/;

/** The Markdown to render in place of `markdown`: `unmark` gives the text back. */
export function markUntrustedMarkdown(markdown: string): string {
	return unmark(markdown).replace(/!(?=\[)|<(?=[a-z/!?])/gi, (start: string, offset: number, whole: string) => {
		// Long enough for any tag or image worth keeping, except images inlined as data.
		const rest = whole.slice(offset, offset + 2000);
		if (start === '<') {
			const keep =
				SAFE_TAG.test(rest) ||
				NOT_A_TAG.test(rest) ||
				(whole.startsWith('](', offset - 2) && DESTINATION.test(rest));
			return keep ? start : start + MARK;
		}
		const safe = showsVaultFile(/^!\[[^\]]*\]\(data:/i.test(rest) ? whole.slice(offset) : rest);
		return safe ? start : start + MARK;
	});
}

export function unmark(text: string): string {
	return text.replaceAll(MARK, '');
}

/**
 * Text that can still reach the network or run once a diagram, chart, or
 * formula is drawn from it: an address, a style that loads one, an HTML tag, or
 * a template command.
 */
const REACHES_OUT = /\/\/|!\[|<%|url\s*\(|@import|<(?!br\s*\/?>)[a-z]/i;

/** Whether a fenced block may be drawn instead of shown as code: `languages` lists those Antidian or Obsidian draws itself. */
export function mayDrawFence(language: string, source: string, languages: ReadonlySet<string>): boolean {
	return languages.has(language) && !REACHES_OUT.test(source);
}

/** Whether a formula may be typeset. `a<b` is ordinary there; links, styles, and addresses are not. */
export function mayDrawMath(source: string): boolean {
	return !/:\/\/|!\[|<%|::|\\(?:href|url|style|require|includegraphics)\b/i.test(source);
}
