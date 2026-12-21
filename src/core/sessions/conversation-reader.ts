import * as fs from 'fs';
import { getAgyTranscriptPaths, loadAgyTranscriptTurns } from './transcript';
import type { ConversationReader, ConversationTranscript, StoredTurnTrace } from '../types/sessions';

/** What the reader needs from the conversation index. */
export interface ConversationReaderIndex {
	deletedSessions?: string[];
	sessionTitles?: Record<string, string>;
}

/** Where transcripts are read from; tests swap these. */
export interface ConversationReaderOptions {
	loadTurns?: (id: string) => Promise<StoredTurnTrace[]>;
	transcriptPaths?: (id: string) => string[];
}

/**
 * Reads conversations from `agy`'s own transcript logs, so a conversation
 * that is not open (or open in another tab) needs no CLI process. Deleted
 * conversations read as missing.
 */
export class AgyConversationReader implements ConversationReader {
	private readonly getIndex: () => ConversationReaderIndex;
	private readonly options: ConversationReaderOptions;

	constructor(getIndex: () => ConversationReaderIndex, options: ConversationReaderOptions = {}) {
		this.getIndex = getIndex;
		this.options = options;
	}

	async read(id: string): Promise<ConversationTranscript | null> {
		const index = this.getIndex();
		if ((index.deletedSessions ?? []).includes(id)) return null;
		const paths = (this.options.transcriptPaths ?? getAgyTranscriptPaths)(id);
		const existing = paths.find((p) => fs.existsSync(p));
		if (!existing) return null;
		const stored = await (this.options.loadTurns ?? loadAgyTranscriptTurns)(id).catch(() => []);
		const forked = stored[0]?.forkedContext ?? [];
		const turns = [
			...forked.map((t) => ({ userText: t.userText, agentText: t.agentText })),
			...stored.map((t) => ({ userText: t.userText, agentText: t.agentText ?? '' })),
		];
		let updatedAt: string | undefined;
		try {
			updatedAt = fs.statSync(existing).mtime.toISOString();
		} catch {
			// No time, then.
		}
		const title = index.sessionTitles?.[id]?.trim();
		return {
			id,
			...(title ? { title } : {}),
			...(updatedAt ? { updatedAt } : {}),
			turns,
			...(forked.length > 0 ? { forkedTurnCount: forked.length } : {}),
		};
	}
}
