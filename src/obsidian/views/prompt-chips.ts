/**
 * Pure helpers for prompt-bar chips (no Obsidian imports, so they are unit-testable).
 *
 * A chip marks a range of the prompt text that was inserted by picking an
 * autocomplete item (a note, a source, a slash command). Text the user types
 * by hand is never a chip, even if it looks like `/plan` or `@note`.
 */

export type PromptChipKind = 'file' | 'source' | 'command' | 'quote' | 'conversation';

export const QUOTE_CHIP_PREFIX = '❝ ';

/** Formats selected response text into a single-line inline quote chip label. */
export function formatQuoteChipLabel(text: string): string {
	const cleaned = text.trim().replace(/\s+/g, ' ');
	return cleaned ? `${QUOTE_CHIP_PREFIX}${cleaned}` : '';
}

export interface PromptChip {
	/** `[start, end)` in the prompt text; excludes the trailing space. */
	start: number;
	end: number;
	kind: PromptChipKind;
	/** What the chip names, when its label is not enough: a note's path or a conversation's ID. */
	ref?: string;
}

export interface PromptSegment {
	text: string;
	chip?: PromptChip;
}

/**
 * Re-anchors chips after the text changed from `oldText` to `newText`.
 * The edit is located as the span between the common prefix and suffix:
 * chips entirely before it stay, chips entirely after it shift, and any chip
 * the edit touches inside is dropped (editing a chip turns it into plain text).
 */
export function rebaseChips(
	chips: PromptChip[],
	oldText: string,
	newText: string,
): PromptChip[] {
	if (oldText === newText || chips.length === 0) return chips;

	let prefix = 0;
	const maxPrefix = Math.min(oldText.length, newText.length);
	while (prefix < maxPrefix && oldText[prefix] === newText[prefix]) prefix++;

	let suffix = 0;
	const maxSuffix = Math.min(oldText.length, newText.length) - prefix;
	while (
		suffix < maxSuffix &&
		oldText[oldText.length - 1 - suffix] === newText[newText.length - 1 - suffix]
	) {
		suffix++;
	}

	const editStart = prefix;
	const oldEditEnd = oldText.length - suffix;
	const delta = newText.length - oldText.length;

	const out: PromptChip[] = [];
	for (const chip of chips) {
		if (chip.end <= editStart) {
			out.push(chip);
		} else if (chip.start >= oldEditEnd) {
			out.push({ ...chip, start: chip.start + delta, end: chip.end + delta });
		}
		// Otherwise the edit overlaps the chip: drop it.
	}
	return out;
}

/**
 * The chip a collapsed caret would delete as a whole: Backspace right after a
 * chip, or Delete right before one.
 */
export function chipAtCaret(
	chips: PromptChip[],
	caret: number,
	key: 'Backspace' | 'Delete',
): PromptChip | undefined {
	return chips.find((c) => (key === 'Backspace' ? c.end === caret : c.start === caret));
}

/**
 * The chips of `text` at the places their labels have in `other`, a form of the
 * same message (its raw draft); one whose label is not there is dropped.
 */
export function moveChips(chips: readonly PromptChip[], text: string, other: string): PromptChip[] {
	const out: PromptChip[] = [];
	let from = 0;
	for (const chip of [...chips].sort((a, b) => a.start - b.start)) {
		const label = text.slice(chip.start, chip.end);
		const start = label ? other.indexOf(label, from) : -1;
		if (start === -1) continue;
		from = start + label.length;
		out.push({ ...chip, start, end: from });
	}
	return out;
}

/** What the chips of one kind name: each label without its `@`, and its `ref`, once each. */
export function mentionsOf(
	text: string,
	chips: readonly PromptChip[],
	kind: PromptChipKind,
): Array<{ label: string; ref: string }> {
	const out: Array<{ label: string; ref: string }> = [];
	for (const chip of chips) {
		const { ref } = chip;
		if (chip.kind !== kind || !ref || out.some((mention) => mention.ref === ref)) continue;
		out.push({ label: text.slice(chip.start, chip.end).replace(/^@/, ''), ref });
	}
	return out;
}

/** Splits text into plain and chip segments, in order, for rendering. */
export function segmentPrompt(text: string, chips: PromptChip[]): PromptSegment[] {
	const sorted = [...chips]
		.filter((c) => c.start >= 0 && c.end <= text.length && c.start < c.end)
		.sort((a, b) => a.start - b.start);
	const segments: PromptSegment[] = [];
	let pos = 0;
	for (const chip of sorted) {
		if (chip.start < pos) continue;
		if (chip.start > pos) segments.push({ text: text.slice(pos, chip.start) });
		segments.push({ text: text.slice(chip.start, chip.end), chip });
		pos = chip.end;
	}
	if (pos < text.length) segments.push({ text: text.slice(pos) });
	return segments;
}

export interface AutocompleteToken {
	kind: 'at' | 'slash';
	query: string;
	start: number;
}

/**
 * Extracts a trailing `@` mention or `/` slash-command trigger token.
 * `@` accepts any non-whitespace characters (including Unicode note names);
 * `/` restricts queries to command-name characters so Unix paths like
 * `/usr/local/bin` or trailing punctuation don't keep the empty menu open.
 */
export function parseAutocompleteToken(text: string): AutocompleteToken | null {
	const atMatch = /(^|\s)@([^\s]*)$/.exec(text);
	if (atMatch && atMatch[1] !== undefined) {
		return {
			kind: 'at',
			query: (atMatch[2] ?? '').toLowerCase(),
			start: atMatch.index + atMatch[1].length,
		};
	}

	const slashMatch = /(^|\s)\/([\p{L}\p{M}\p{N}_:-]*)$/u.exec(text);
	if (slashMatch && slashMatch[1] !== undefined) {
		return {
			kind: 'slash',
			query: (slashMatch[2] ?? '').toLowerCase(),
			start: slashMatch.index + slashMatch[1].length,
		};
	}

	return null;
}
