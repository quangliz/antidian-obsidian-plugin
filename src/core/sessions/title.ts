import { LEGACY_PLUGIN_ID } from '../legacy-names';

/** How the CLI marks the context resource inside the text of a user request. */
export const CONTEXT_MENTION_PATTERN = new RegExp(
	`@\\[[^\\]\\n]*(?:antidian|${LEGACY_PLUGIN_ID})[\\\\/]obsidian-context\\.md(?: \\(editor contents\\))?\\]`,
	'g',
);

/** A mention the CLI cut off at the end of a shortened title. */
const TRUNCATED_MENTION_PATTERN = /@\[[^\]\n]*$/;

/**
 * Cleans a session title from the CLI. When it cannot generate one, it falls
 * back to the start of the first request, which begins with Antidian's context
 * attachment: those mentions are not the user's words. Returns undefined when
 * nothing of the request is left.
 */
export function cleanSessionTitle(raw: unknown): string | undefined {
	if (typeof raw !== 'string') return undefined;
	const title = raw
		.replace(CONTEXT_MENTION_PATTERN, ' ')
		.replace(TRUNCATED_MENTION_PATTERN, '')
		.replace(/\s+/g, ' ')
		.trim();
	// Only an ellipsis or punctuation left: the cut fell inside the mentions.
	return /[\p{L}\p{N}]/u.test(title) ? title : undefined;
}
