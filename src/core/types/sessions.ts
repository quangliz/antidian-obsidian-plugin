/**
 * Session history contracts: what a stored conversation replays as, and the
 * per-turn trace Antidian overlays on it (the CLI's replay carries no MCP tool
 * results, durations, per-turn token usage, or attached images).
 */

import type { MediaInput } from './model';
import type { BlockedTool } from './permissions';

/** Reasoning or a tool call inside an agent turn, in original order. */
export type ReplayedAgentEvent =
	| { type: 'thought'; text: string }
	| {
			type: 'tool';
			callId?: string;
			/** Display name (the `antidian-vault` MCP prefix is stripped). */
			toolName: string;
			toolArgs: Record<string, unknown>;
			/** `completed` / `failed`, or unfinished (`pending`, `in_progress`). */
			status?: string;
			/** Result as live tool events carry it; undefined when it was not stored. */
			output?: unknown;
	  };

export interface TurnUsage {
	promptTokens: number;
	candidatesTokens: number;
	totalTokens: number;
	cachedReadTokens: number;
	cachedWriteTokens: number;
	thoughtTokens: number;
}

/** One message of a stored conversation, ready for display. */
export interface ReplayedMessage {
	role: 'user' | 'agent';
	/** User prompt, or the agent's answer text. */
	text: string;
	/** ISO timestamp when this message was created, when known. */
	timestamp?: string;
	/** User turns only: attached images; `data` is unset when the file is gone. */
	media?: MediaInput[];
	/** Agent turns only: reasoning and tool calls that preceded the answer. */
	events?: ReplayedAgentEvent[];
	/** Agent turns only, from Antidian's own trace when one was saved. */
	durationMs?: number;
	/** Agent turns only: agy's id of its last message (`step-N`), to fork after this turn. */
	messageId?: string;
	usage?: TurnUsage;
	/** Agent turns only: the turn's model and tool calls from agy's transcript, for its trace. */
	timeline?: TranscriptTimeline;
}

/** Tokens of one model call, as agy's transcript records them. */
export interface ModelCallUsage {
	input: number;
	cacheRead: number;
	output: number;
	thought: number;
}

/** A tool call from agy's transcript (times to the second). */
export interface TranscriptToolCall {
	toolName: string;
	/** For a call through agy's `call_mcp_tool`: the MCP server it went to. */
	server?: string;
	args?: Record<string, unknown>;
	start?: number;
	end?: number;
	/** The result the model received, as agy logged it. */
	output?: string;
	failed?: boolean;
}

/** One model call (agy's `PLANNER_RESPONSE`) and the tool calls it made. */
export interface TranscriptModelCall {
	/** When agy logged the call (to the second); it has no end time. */
	start?: number;
	model?: string;
	usage?: ModelCallUsage;
	thought?: string;
	answer?: string;
	tools: TranscriptToolCall[];
}

/** A turn as agy's transcript records it, for the trace view. */
export interface TranscriptTimeline {
	/** When agy logged the user's message (to the second). */
	startedAt?: number;
	/** The Obsidian context sent with the message, when agy kept it. */
	contextText?: string;
	calls: TranscriptModelCall[];
}

/**
 * What Antidian remembers of a finished turn that agy's transcript does not
 * keep: its timing in milliseconds (so a reopened trace keeps exact times,
 * waits, and the turn's end), the permission mode it ran in, whether it was
 * stopped, and the tools that were refused. Names and times only, no text.
 */
export interface SavedTurn {
	startedAt: number;
	endedAt: number;
	tools: Array<{ toolName: string; start: number; end?: number; failed?: boolean }>;
	waits: Array<{ label: string; start: number; end: number }>;
	mode?: 'ask' | 'plan' | 'auto';
	/** The user stopped the turn (agy does not log an interrupted answer). */
	stopped?: boolean;
	/** Tool calls refused during the turn, for the notice and its Continue button. */
	blocked?: BlockedTool[];
}

/** Where Antidian keeps each conversation's saved turns. */
export interface SavedTurnStore {
	load(sessionId: string): Promise<SavedTurn[]>;
	append(sessionId: string, timing: SavedTurn): Promise<void>;
	remove(sessionId: string): Promise<void>;
}

/** Antidian's record of one finished turn, saved alongside the CLI session. */
export interface StoredTurnTrace {
	/** The text the user typed (without injected context); used to align with the replay. */
	userText: string;
	/** Attached images. A turn may have media and no `userText`. */
	media?: MediaInput[];
	/** Assistant response text captured from the transcript, when available. */
	agentText?: string;
	/** Parent turns injected into the first prompt of a forked conversation. */
	forkedContext?: Array<{ userText: string; agentText: string }>;
	events: ReplayedAgentEvent[];
	durationMs?: number;
	usage?: TurnUsage;
	cancelled?: boolean;
	savedAt: string;
	/** Model and tool calls with their times, for the trace view. */
	timeline?: TranscriptTimeline;
}

/** Persists per-turn traces by ACP session id. */
export interface SessionTraceStore {
	loadTurns(sessionId: string): Promise<StoredTurnTrace[]>;
	appendTurn(sessionId: string, turn: StoredTurnTrace): Promise<void>;
}

/** A conversation of this vault the user mentioned with `@` in a message. */
export interface ConversationMention {
	/** The ACP session ID. */
	id: string;
	/** Its title when mentioned, as the user saw it. */
	title: string;
}

/** An earlier conversation's prompts and answers, for `read_conversation`. */
export interface ConversationTranscript {
	id: string;
	/** The title the user gave it, if any (agy's own title is not stored on disk). */
	title?: string;
	/** ISO time of its last activity, when known. */
	updatedAt?: string;
	/** Turns in order: the user's text and the agent's answer. */
	turns: Array<{ userText: string; agentText: string }>;
	/** Turns at the start that came from the conversation it was forked from. */
	forkedTurnCount?: number;
}

/** Reads this vault's stored conversations (implemented over `agy`'s transcripts). */
export interface ConversationReader {
	/** The conversation, or null when it does not exist (or was deleted). */
	read(id: string): Promise<ConversationTranscript | null>;
}
