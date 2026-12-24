import type { ToolDeclaration } from '../tools';

export interface ToolCall {
	id: string;
	name: string;
	args: Record<string, unknown>;
	thoughtSignature?: string;
}

export interface ToolResult {
	id: string;
	name: string;
	output: unknown;
}

/** A file attached to a prompt. */
export interface MediaInput {
	type: 'video' | 'image' | 'audio' | 'pdf';
	uri?: string;
	mimeType?: string;
	/** A base64 data URL. */
	data?: string;
	/** File name, when it has one. */
	name?: string;
	/** Where the file is, when it was attached from the vault. */
	vaultPath?: string;
	/** Size in bytes, when `data` was left on disk. */
	bytes?: number;
}

export interface Message {
	role: 'user' | 'assistant';
	text?: string;
	media?: MediaInput[];
	toolCalls?: ToolCall[];
	toolResults?: ToolResult[];
}

export interface AgentRequest {
	systemPrompt?: string;
	messages: Message[];
	tools?: ToolDeclaration[];
	model?: string;
}

export interface TokenUsage {
	promptTokens?: number;
	candidatesTokens?: number;
	totalTokens?: number;
	/** Input tokens served from the provider's prompt cache. */
	cachedReadTokens?: number;
	/** Input tokens written to the provider's prompt cache. */
	cachedWriteTokens?: number;
	/** Reasoning ("thinking") tokens. */
	thoughtTokens?: number;
}

export interface AgentResponse {
	text?: string;
	toolCalls?: ToolCall[];
	stopReason?: 'end_turn' | 'tool_use' | 'max_tokens' | 'error';
	usage?: TokenUsage;
}

export interface ModelProvider {
	complete(
		request: AgentRequest,
		onText?: (text: string, thought: boolean) => void,
	): Promise<AgentResponse>;
}
