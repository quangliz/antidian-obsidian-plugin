/**
 * Saved side threads. `agy` keeps every side session (in the auxiliary
 * app-data directory), so a thread can be reopened with `session/load` and
 * continued. Antidian only remembers which threads belong to which main
 * conversation, and what to call them.
 */

import type { ReplayedMessage } from '../types/sessions';

/** One side thread of a main conversation. */
export interface SideThreadRecord {
	/** The side thread's own `agy` session id. */
	id: string;
	/** Its first question. */
	title: string;
	/** ISO timestamp of its last answer. */
	updatedAt: string;
}

/** Side threads by main conversation (session id), newest first. */
export type SideThreadIndex = Record<string, SideThreadRecord[]>;

/** One question of a side thread and its answer. */
export interface SideThreadTurn {
	question: string;
	/** The passage of an answer the question was about, if any. */
	selection?: string;
	answer: string;
}

/** Side threads kept per main conversation; older ones are forgotten. */
export const MAX_SIDE_THREADS = 20;

const MAX_TITLE_CHARS = 80;

/** A thread's title: the first line of its first question, shortened. */
export function sideThreadTitle(question: string): string {
	const line = (question.trim().split('\n', 1)[0] ?? '').trim();
	return line.length > MAX_TITLE_CHARS ? `${line.slice(0, MAX_TITLE_CHARS - 1)}…` : line;
}

/**
 * Records that side thread `threadId` of conversation `mainId` was answered:
 * a known thread keeps its title and moves to the front. Returns the new
 * index and the ids of threads dropped past {@link MAX_SIDE_THREADS}.
 */
export function recordSideThread(
	index: SideThreadIndex | undefined,
	mainId: string,
	threadId: string,
	firstQuestion: string,
	now: Date = new Date(),
): { index: SideThreadIndex; dropped: string[] } {
	const existing = index?.[mainId] ?? [];
	const known = existing.find((t) => t.id === threadId);
	const record: SideThreadRecord = {
		id: threadId,
		title: known?.title || sideThreadTitle(firstQuestion) || 'Side question',
		updatedAt: now.toISOString(),
	};
	const threads = [record, ...existing.filter((t) => t.id !== threadId)];
	const dropped = threads.splice(MAX_SIDE_THREADS).map((t) => t.id);
	return { index: { ...index, [mainId]: threads }, dropped };
}

/** Forgets every side thread of `mainId`; returns the new index and their ids. */
export function forgetSideThreads(
	index: SideThreadIndex | undefined,
	mainId: string,
): { index: SideThreadIndex | undefined; dropped: string[] } {
	const threads = index?.[mainId];
	if (!index || !threads) return { index, dropped: [] };
	const rest = { ...index };
	delete rest[mainId];
	return { index: Object.keys(rest).length > 0 ? rest : undefined, dropped: threads.map((t) => t.id) };
}

/** Forgets one side thread of `mainId`; the index is unchanged if it is not there. */
export function removeSideThread(
	index: SideThreadIndex | undefined,
	mainId: string,
	threadId: string,
): SideThreadIndex | undefined {
	const threads = index?.[mainId];
	if (!index || !threads?.some((t) => t.id === threadId)) return index;
	const rest = threads.filter((t) => t.id !== threadId);
	if (rest.length > 0) return { ...index, [mainId]: rest };
	return forgetSideThreads(index, mainId).index;
}

/** Reads an untrusted stored index, keeping well-formed records only. */
export function parseSideThreadIndex(raw: unknown): SideThreadIndex | undefined {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
	const out: SideThreadIndex = {};
	for (const [mainId, list] of Object.entries(raw as Record<string, unknown>)) {
		if (!Array.isArray(list)) continue;
		const threads = list.filter(
			(t): t is SideThreadRecord =>
				!!t && typeof t === 'object' &&
				typeof (t as SideThreadRecord).id === 'string' &&
				typeof (t as SideThreadRecord).title === 'string' &&
				typeof (t as SideThreadRecord).updatedAt === 'string',
		).slice(0, MAX_SIDE_THREADS);
		if (threads.length > 0) out[mainId] = threads;
	}
	return Object.keys(out).length > 0 ? out : undefined;
}

const MAIN_CONVERSATION_END = '\n</main_conversation>\n\n';
const NO_CONVERSATION = '(The main conversation has no messages yet.)\n\n';
const FOLLOW_UP = 'Follow-up. ';
const PLAIN = 'Side question: ';
const PASSAGE_START = 'The user selected this passage of an answer:\n<selected_passage>\n';
const PASSAGE_END = '\n</selected_passage>\n\nSide question about it: ';

/**
 * The question (and passage) of a side-question prompt as Antidian sent it,
 * so a reopened thread shows what the user typed rather than the prompt.
 * Text in another shape is returned as the question.
 */
export function parseSideQuestionPrompt(text: string): { question: string; selection?: string } {
	let rest = text.trim();
	if (rest.startsWith(FOLLOW_UP)) {
		rest = rest.slice(FOLLOW_UP.length);
	} else if (rest.startsWith(NO_CONVERSATION)) {
		rest = rest.slice(NO_CONVERSATION.length);
	} else if (rest.startsWith('<main_conversation>\n')) {
		const end = rest.lastIndexOf(MAIN_CONVERSATION_END);
		if (end >= 0) rest = rest.slice(end + MAIN_CONVERSATION_END.length);
	}
	if (rest.startsWith(PLAIN)) return { question: rest.slice(PLAIN.length).trim() };
	if (rest.startsWith(PASSAGE_START)) {
		const end = rest.lastIndexOf(PASSAGE_END);
		if (end >= 0) {
			return {
				question: rest.slice(end + PASSAGE_END.length).trim(),
				selection: rest.slice(PASSAGE_START.length, end).trim(),
			};
		}
	}
	return { question: text.trim() };
}

/** Pairs a reopened side session's replayed messages into questions and answers. */
export function sideThreadTurns(messages: readonly ReplayedMessage[]): SideThreadTurn[] {
	const turns: SideThreadTurn[] = [];
	for (const m of messages) {
		if (m.role === 'user') {
			if (!m.text.trim()) continue;
			turns.push({ ...parseSideQuestionPrompt(m.text), answer: '' });
		} else {
			const last = turns[turns.length - 1];
			if (!last) continue;
			last.answer = last.answer ? `${last.answer}${m.text}` : m.text;
		}
	}
	return turns;
}
