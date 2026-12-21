import { formatConversationPage, type ConversationPage } from '../sessions/conversation-read';
import { conversationTitle } from '../sessions/export';
import type { ConversationReader } from '../types/sessions';
import type { Tool } from './index';

export interface ReadConversationInput {
	conversationId: string;
	beforeTurn?: number;
}

export type ReadConversationResult =
	| ({ conversationId: string; title: string } & ConversationPage)
	| { error: string };

/**
 * `read_conversation`: an earlier conversation of this vault, but only one
 * the user mentioned with `@` in this conversation (`ToolContext.canReadConversation`).
 */
export function createReadConversationTool(
	reader: ConversationReader,
): Tool<ReadConversationInput, ReadConversationResult> {
	return {
		name: 'read_conversation',
		description:
			"Read an earlier Antidian conversation the user mentioned with @ (its ID is in the context, under Conversations the user mentioned): each turn's prompt and the assistant's answer, without tool calls or reasoning. Returns the latest turns that fit; to read further back, call again with beforeTurn set to the result's fromTurn. Only conversations the user mentioned can be read.",
		schema: {
			type: 'object',
			properties: {
				conversationId: {
					type: 'string',
					description: 'The conversation ID from the context.',
				},
				beforeTurn: {
					type: 'integer',
					minimum: 2,
					description: 'Only return turns before this turn number (the previous result\'s fromTurn). Omit for the latest turns.',
				},
			},
			required: ['conversationId'],
		},
		async execute(input, ctx): Promise<ReadConversationResult> {
			const id = typeof input?.conversationId === 'string' ? input.conversationId.trim() : '';
			if (!id) return { error: 'conversationId is required.' };
			const mentionedAs = typeof ctx?.canReadConversation === 'function' ? ctx.canReadConversation(id) : undefined;
			if (typeof mentionedAs !== 'string') {
				return {
					error: 'This conversation was not mentioned by the user. Only conversations the user mentioned with @ can be read; ask the user to mention it.',
				};
			}
			const beforeTurn =
				typeof input.beforeTurn === 'number' && Number.isInteger(input.beforeTurn) && input.beforeTurn >= 2
					? input.beforeTurn
					: undefined;
			const transcript = await reader.read(id);
			if (!transcript) return { error: 'That conversation no longer exists.' };
			// agy's own title is not on disk: the title the user saw when mentioning it.
			const title = transcript.title || mentionedAs || conversationTitle(undefined, transcript.turns);
			return {
				conversationId: transcript.id,
				title,
				...formatConversationPage({ ...transcript, title }, beforeTurn !== undefined ? { beforeTurn } : {}),
			};
		},
	};
}
