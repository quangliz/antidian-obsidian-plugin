/**
 * What Antidian knows about the conversations of a vault beyond what `agy`
 * stores: custom titles, forks, side threads, pinned order, and deleted IDs.
 * Kept in the plugin folder (`sessions/index.json`), apart from the settings
 * in `data.json`. Pure.
 */

import { parseSideThreadIndex, type SideThreadIndex } from '../side-chat/threads';

/** A forked conversation's parent. */
export interface SessionForkRecord {
	parentId: string;
	title?: string;
	parentTurnCount?: number;
	/** Forked by the CLI: its own history already holds the parent's turns. */
	native?: boolean;
}

export interface ConversationIndex {
	/** Forked child session IDs → their parent, label, and turn count. */
	sessionForks?: Record<string, SessionForkRecord>;
	/** Custom user-assigned conversation titles keyed by session ID. */
	sessionTitles?: Record<string, string>;
	/** Side threads of each conversation (by session ID), so they can be reopened. */
	sideThreads?: SideThreadIndex;
	/** Pinned session IDs, in the order shown at the top of the conversation drawer. */
	pinnedSessions?: string[];
	/** Session IDs deleted by the user (filtered from the conversation list). */
	deletedSessions?: string[];
}

/** The keys these fields had in `data.json` before they moved. */
export const CONVERSATION_INDEX_KEYS = [
	'sessionForks',
	'sessionTitles',
	'sideThreads',
	'pinnedSessions',
	'deletedSessions',
] as const satisfies ReadonlyArray<keyof ConversationIndex>;

const isObj = (v: unknown): v is Record<string, unknown> =>
	typeof v === 'object' && v !== null && !Array.isArray(v);

const stringList = (v: unknown): string[] | undefined => {
	const list = Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string' && x !== ''))] : [];
	return list.length > 0 ? list : undefined;
};

/** Validates an index read back from disk (or the old settings fields). */
export function parseConversationIndex(raw: unknown): ConversationIndex {
	if (!isObj(raw)) return {};
	const out: ConversationIndex = {};

	if (isObj(raw.sessionForks)) {
		const forks: Record<string, SessionForkRecord> = {};
		for (const [id, f] of Object.entries(raw.sessionForks)) {
			if (!isObj(f) || typeof f.parentId !== 'string' || !f.parentId) continue;
			forks[id] = {
				parentId: f.parentId,
				...(typeof f.title === 'string' ? { title: f.title } : {}),
				...(typeof f.parentTurnCount === 'number' && Number.isFinite(f.parentTurnCount)
					? { parentTurnCount: f.parentTurnCount }
					: {}),
				...(f.native === true ? { native: true } : {}),
			};
		}
		if (Object.keys(forks).length > 0) out.sessionForks = forks;
	}
	if (isObj(raw.sessionTitles)) {
		const titles = Object.fromEntries(
			Object.entries(raw.sessionTitles).filter((e): e is [string, string] => typeof e[1] === 'string' && e[1].trim() !== ''),
		);
		if (Object.keys(titles).length > 0) out.sessionTitles = titles;
	}
	const sides = parseSideThreadIndex(raw.sideThreads);
	if (sides) out.sideThreads = sides;
	const pinned = stringList(raw.pinnedSessions);
	if (pinned) out.pinnedSessions = pinned;
	const deleted = stringList(raw.deletedSessions);
	if (deleted) out.deletedSessions = deleted;
	return out;
}

/** The conversation fields still in the settings from before they moved, if any. */
export function readLegacyConversationIndex(settings: Record<string, unknown>): ConversationIndex | undefined {
	if (!CONVERSATION_INDEX_KEYS.some((key) => key in settings)) return undefined;
	return parseConversationIndex(settings);
}

/**
 * The saved index with the old settings fields folded in. What the index
 * already has wins; deleted IDs from both are kept.
 */
export function mergeConversationIndex(saved: ConversationIndex, legacy: ConversationIndex): ConversationIndex {
	const out: ConversationIndex = {};
	const forks = { ...legacy.sessionForks, ...saved.sessionForks };
	if (Object.keys(forks).length > 0) out.sessionForks = forks;
	const titles = { ...legacy.sessionTitles, ...saved.sessionTitles };
	if (Object.keys(titles).length > 0) out.sessionTitles = titles;
	const sides = { ...legacy.sideThreads, ...saved.sideThreads };
	if (Object.keys(sides).length > 0) out.sideThreads = sides;
	const pinned = saved.pinnedSessions ?? legacy.pinnedSessions;
	if (pinned) out.pinnedSessions = pinned;
	const deleted = stringList([...(saved.deletedSessions ?? []), ...(legacy.deletedSessions ?? [])]);
	if (deleted) out.deletedSessions = deleted;
	return out;
}

/**
 * Deleted IDs worth keeping: those whose `agy` data is still on disk (its
 * removal failed), so the conversation stays hidden. The others can never be
 * listed again.
 */
export function pruneDeletedSessions(deleted: string[] | undefined, stillStored: (id: string) => boolean): string[] | undefined {
	const kept = (deleted ?? []).filter((id) => stillStored(id));
	return kept.length > 0 ? kept : undefined;
}

/**
 * The index after a rewind replaced conversation `oldId` with `newId`, a fork
 * of it that ends earlier: the new one takes the old one's title, pin, fork
 * record and side threads, and the old one is hidden. `keepOldData` is true
 * when a fork seeded from the old one still reads its turns from it, so its
 * `agy` data must stay on disk.
 */
export function rewindConversationIndex(
	index: ConversationIndex,
	oldId: string,
	newId: string,
	title?: string,
): { index: ConversationIndex; keepOldData: boolean } {
	const out: ConversationIndex = { ...index };

	const titles = { ...index.sessionTitles };
	delete titles[oldId];
	if (title?.trim()) titles[newId] = title.trim();
	out.sessionTitles = Object.keys(titles).length > 0 ? titles : undefined;

	if (index.pinnedSessions?.includes(oldId)) {
		out.pinnedSessions = index.pinnedSessions.map((id) => (id === oldId ? newId : id));
	}

	const forks = { ...index.sessionForks };
	const ownFork = forks[oldId];
	delete forks[oldId];
	if (ownFork) forks[newId] = ownFork;
	out.sessionForks = Object.keys(forks).length > 0 ? forks : undefined;
	const keepOldData = Object.values(forks).some((f) => f.parentId === oldId && !f.native);

	if (index.sideThreads?.[oldId]) {
		const sides = { ...index.sideThreads, [newId]: index.sideThreads[oldId] };
		delete sides[oldId];
		out.sideThreads = sides;
	}

	out.deletedSessions = [...new Set([...(index.deletedSessions ?? []), oldId])];
	for (const key of CONVERSATION_INDEX_KEYS) {
		if (out[key] === undefined) delete out[key];
	}
	return { index: out, keepOldData };
}
