/**
 * Formats an earlier conversation for `read_conversation`: each turn's
 * prompt and answer, newest turns first within a size budget, so the model
 * can page further back. Pure.
 */

import type { ConversationTranscript } from '../types/sessions';

/** Most characters one read returns: about 10k tokens. */
export const MAX_CONVERSATION_READ_CHARS = 40_000;
const CUT = '\n[…cut: this turn is longer than one read]';

export interface ConversationPage {
	/** Markdown: a header, then the returned turns oldest first. */
	content: string;
	/** First and last returned turn numbers (1-based); both 0 when none is returned. */
	fromTurn: number;
	toTurn: number;
	totalTurns: number;
}

/** The last index before which `text` can be cut without splitting a surrogate pair. */
function safeCut(text: string, limit: number): number {
	const code = text.charCodeAt(limit - 1);
	return code >= 0xd800 && code <= 0xdbff ? limit - 1 : limit;
}

/**
 * The turns before `beforeTurn` (all when unset), as many of the latest as
 * fit in `maxChars`. The latest of them is always returned, cut if needed.
 */
export function formatConversationPage(
	transcript: ConversationTranscript & { title: string },
	options: { beforeTurn?: number; maxChars?: number } = {},
): ConversationPage {
	const maxChars = Math.max(1_000, options.maxChars ?? MAX_CONVERSATION_READ_CHARS);
	const turns = transcript.turns;
	const forked = Math.min(transcript.forkedTurnCount ?? 0, turns.length);
	const end = Math.max(0, Math.min(turns.length, (options.beforeTurn ?? Infinity) - 1));

	const blocks: string[] = [];
	let used = 0;
	for (let i = end - 1; i >= 0; i--) {
		const turn = turns[i]!;
		const label = i < forked ? ' (from the conversation it was forked from)' : '';
		let text = `## Turn ${i + 1}${label}\n\n**User:**\n${turn.userText.trim() || '(no text)'}\n\n**Assistant:**\n${turn.agentText.trim() || '(no answer)'}`;
		const cost = text.length + 2;
		if (blocks.length > 0 && used + cost > maxChars) break;
		if (text.length > maxChars) text = text.slice(0, safeCut(text, maxChars)) + CUT;
		blocks.unshift(text);
		used += cost;
	}

	const fromTurn = blocks.length > 0 ? end - blocks.length + 1 : 0;
	const toTurn = blocks.length > 0 ? end : 0;
	const header = [
		`# ${transcript.title}`,
		'',
		`Conversation ID: ${transcript.id}`,
		...(transcript.updatedAt ? [`Last active: ${transcript.updatedAt}`] : []),
		blocks.length > 0
			? `Turns ${fromTurn}–${toTurn} of ${turns.length}.${fromTurn > 1 ? ` Earlier turns: read again with beforeTurn ${fromTurn}.` : ''}`
			: turns.length > 0
				? `No turns before turn ${end + 1}; it has ${turns.length}.`
				: 'It has no turns yet.',
	].join('\n');
	return {
		content: [header, ...blocks].join('\n\n') + '\n',
		fromTurn,
		toTurn,
		totalTurns: turns.length,
	};
}
