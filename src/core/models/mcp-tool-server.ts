import * as http from 'http';
import * as crypto from 'crypto';
import { FileToolResult, type ToolContext, type ToolRegistry } from '../tools';
import { base64Bytes, type SentFile } from '../sessions/sent-to-model';

export interface McpToolServerInfo {
	url: string;
	token: string;
	port: number;
}

export interface McpToolCallEvent {
	/** Unique per call within this server, used to pair start/end events. */
	callId: string;
	toolName: string;
	toolArgs: Record<string, unknown>;
	toolOutput?: unknown;
	/** On tool end: the text the model received, exactly as sent. */
	sentText?: string;
	/** On tool end: files sent as bytes with the result (sizes only). */
	sentFiles?: SentFile[];
}

interface JsonRpcRequest {
	jsonrpc: '2.0';
	id?: string | number | null;
	method: string;
	params?: Record<string, unknown>;
}

const MAX_REQUEST_BODY_BYTES = 10 * 1024 * 1024;

/**
 * Shared by every server in the process: approvals shown in notes are keyed
 * by call ID, and conversation tabs each run their own server.
 */
let callCounter = 0;

export class McpToolServer {
	private registry: ToolRegistry;
	private server: http.Server | null = null;
	private token: string;
	private info: McpToolServerInfo | null = null;
	private activeTurnContext: ToolContext | undefined;
	private onToolStart?: (event: McpToolCallEvent) => void;
	private onToolEnd?: (event: McpToolCallEvent) => void;

	constructor(registry: ToolRegistry) {
		this.registry = registry;
		this.token = crypto.randomBytes(24).toString('hex');
	}

	setTurnContext(
		ctx?: ToolContext,
		callbacks?: {
			onToolStart?: (event: McpToolCallEvent) => void;
			onToolEnd?: (event: McpToolCallEvent) => void;
		},
	): void {
		this.activeTurnContext = ctx;
		this.onToolStart = callbacks?.onToolStart;
		this.onToolEnd = callbacks?.onToolEnd;
	}

	/** Whether the current turn runs in read-only `plan` mode. */
	isPlanMode(): boolean {
		return this.activeTurnContext?.permissionMode === 'plan';
	}

	/**
	 * Clears the turn's context. Given `ctx`, only while it is still the current
	 * one: a steered turn ends after the turn that joined it has set its own.
	 */
	clearTurnContext(ctx?: ToolContext): void {
		if (ctx && this.activeTurnContext !== ctx) return;
		this.activeTurnContext = undefined;
		this.onToolStart = undefined;
		this.onToolEnd = undefined;
	}

	async start(): Promise<McpToolServerInfo> {
		if (this.info && this.server) {
			return this.info;
		}

		this.server = http.createServer((req, res) => {
			void this.handleRequest(req, res);
		});

		await new Promise<void>((resolve, reject) => {
			this.server!.once('error', reject);
			this.server!.listen(0, '127.0.0.1', () => {
				this.server!.removeListener('error', reject);
				resolve();
			});
		});

		const address = this.server.address();
		const port =
			typeof address === 'object' && address !== null ? address.port : 0;

		this.info = {
			url: `http://127.0.0.1:${port}/mcp`,
			token: this.token,
			port,
		};
		return this.info;
	}

	async stop(): Promise<void> {
		this.clearTurnContext();
		if (!this.server) return;
		const srv = this.server;
		this.server = null;
		this.info = null;
		await new Promise<void>((resolve) => {
			srv.close(() => resolve());
		});
	}

	private isAuthorized(authHeader: string | undefined): boolean {
		if (!authHeader) return false;
		const expected = Buffer.from(`Bearer ${this.token}`, 'utf8');
		const actual = Buffer.from(authHeader, 'utf8');
		if (actual.length !== expected.length) return false;
		return crypto.timingSafeEqual(actual, expected);
	}

	private async handleRequest(
		req: http.IncomingMessage,
		res: http.ServerResponse,
	): Promise<void> {
		if (!this.isAuthorized(req.headers.authorization)) {
			res.writeHead(401, { 'Content-Type': 'application/json' });
			res.end(JSON.stringify({ error: 'Unauthorized' }));
			return;
		}

		if (req.method === 'DELETE') {
			res.writeHead(200);
			res.end();
			return;
		}

		if (req.method !== 'POST') {
			res.writeHead(405);
			res.end();
			return;
		}

		const bodyResult = await new Promise<{ body: string; tooLarge: boolean }>((resolve) => {
			const chunks: Buffer[] = [];
			let totalBytes = 0;
			let tooLarge = false;
			req.on('data', (chunk: Buffer | string) => {
				const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
				totalBytes += buf.length;
				if (totalBytes > MAX_REQUEST_BODY_BYTES) {
					tooLarge = true;
					req.destroy();
					return;
				}
				chunks.push(buf);
			});
			// Decoded as a whole: a letter's bytes can be split between two chunks.
			req.on('end', () => resolve({ body: Buffer.concat(chunks).toString('utf8'), tooLarge }));
			req.on('close', () => {
				if (tooLarge) resolve({ body: '', tooLarge: true });
			});
		});

		if (bodyResult.tooLarge) {
			res.writeHead(413, { 'Content-Type': 'application/json' });
			res.end(JSON.stringify({ error: 'Payload too large' }));
			return;
		}
		const rawBody = bodyResult.body;

		if (!rawBody.trim()) {
			res.writeHead(202);
			res.end();
			return;
		}

		let msg: JsonRpcRequest;
		try {
			msg = JSON.parse(rawBody) as JsonRpcRequest;
		} catch {
			res.writeHead(400, { 'Content-Type': 'application/json' });
			res.end(
				JSON.stringify({
					jsonrpc: '2.0',
					id: null,
					error: { code: -32700, message: 'Parse error' },
				}),
			);
			return;
		}

		if (msg.method === 'notifications/initialized') {
			res.writeHead(202);
			res.end();
			return;
		}

		if (msg.method === 'initialize') {
			this.sendResult(res, msg.id, {
				protocolVersion: '2025-03-26',
				capabilities: { tools: {} },
				serverInfo: { name: 'antidian-vault', version: '1.0.0' },
			});
			return;
		}

		if (msg.method === 'ping') {
			this.sendResult(res, msg.id, {});
			return;
		}

		if (msg.method === 'tools/list') {
			const tools = this.registry.getAll().map((t) => ({
				name: t.name,
				description: t.description,
				inputSchema: t.schema,
			}));
			this.sendResult(res, msg.id, { tools });
			return;
		}

		if (msg.method === 'tools/call') {
			const name =
				typeof msg.params?.name === 'string' ? msg.params.name : '';
			const args =
				(msg.params?.arguments as Record<string, unknown> | undefined) ??
				{};

			const tool = this.registry.get(name);
			if (!tool) {
				this.sendResult(res, msg.id, {
					isError: true,
					content: [
						{
							type: 'text',
							text: JSON.stringify({
								error: `Tool "${name}" not found`,
							}),
						},
					],
				});
				return;
			}

			const turnContext = this.activeTurnContext;
			if (turnContext?.signal?.aborted) {
				this.sendResult(res, msg.id, {
					content: [
						{
							type: 'text',
							text: JSON.stringify({
								cancelled: true,
								message: 'Turn cancelled by user.',
							}),
						},
					],
				});
				return;
			}

			const callId = `mcp-${++callCounter}`;
			// The call ends in the turn it started in, even if another turn starts meanwhile.
			const onToolEnd = this.onToolEnd;
			this.onToolStart?.({ callId, toolName: name, toolArgs: args });

			if (
				tool.mutates &&
				turnContext?.permissionMode === 'plan'
			) {
				const blockedOutput = {
					staged: false,
					blockedByPlanMode: true,
					message: `Plan Mode (read-only) is active: "${name}" was not staged. Present your proposed changes to the user in markdown instead.`,
				};
				const blockedText = JSON.stringify(blockedOutput);
				onToolEnd?.({
					callId,
					toolName: name,
					toolArgs: args,
					toolOutput: blockedOutput,
					sentText: blockedText,
					sentFiles: [],
				});
				this.sendResult(res, msg.id, {
					content: [
						{
							type: 'text',
							text: blockedText,
						},
					],
				});
				return;
			}

			try {
				let output = await tool.execute(args, turnContext);
				if (turnContext?.signal?.aborted) {
					output = {
						staged: false,
						applied: false,
						cancelled: true,
						message: 'Turn cancelled by user.',
					};
				} else if (tool.mutates && turnContext?.reviewMutation) {
					// Mutations are reviewed per call (approve/apply or reject) before
					// the model sees the result.
					output = await turnContext.reviewMutation({
						callId,
						toolName: name,
						toolArgs: args,
						output,
					});
				}
				const extraBlocks: Record<string, unknown>[] = [];
				const sentFiles: SentFile[] = [];
				if (output instanceof FileToolResult) {
					extraBlocks.push(fileContentBlock(output.file));
					sentFiles.push({
						name: output.file.path,
						mimeType: output.file.mimeType,
						bytes: base64Bytes(output.file.data),
					});
					output = output.info;
				}
				// Ask-mode decisions made since the last result reach the model here.
				const reviewNotes = turnContext?.takeReviewNotes?.();
				if (reviewNotes) extraBlocks.push({ type: 'text', text: reviewNotes });
				const text =
					typeof output === 'string' ? output : JSON.stringify(withoutPrivateFields(output));
				onToolEnd?.({
					callId,
					toolName: name,
					toolArgs: args,
					toolOutput: output,
					sentText: reviewNotes ? `${text}\n\n${reviewNotes}` : text,
					sentFiles,
				});
				this.sendResult(res, msg.id, {
					content: [{ type: 'text', text }, ...extraBlocks],
				});
			} catch (err) {
				const errOutput = {
					error: err instanceof Error ? err.message : String(err),
				};
				onToolEnd?.({
					callId,
					toolName: name,
					toolArgs: args,
					toolOutput: errOutput,
					sentText: JSON.stringify(errOutput),
					sentFiles: [],
				});
				this.sendResult(res, msg.id, {
					isError: true,
					content: [
						{
							type: 'text',
							text: JSON.stringify(errOutput),
						},
					],
				});
			}
			return;
		}

		res.writeHead(200, { 'Content-Type': 'application/json' });
		res.end(
			JSON.stringify({
				jsonrpc: '2.0',
				id: msg.id ?? null,
				error: {
					code: -32601,
					message: `Method not found: ${msg.method}`,
				},
			}),
		);
	}

	private sendResult(
		res: http.ServerResponse,
		id: string | number | null | undefined,
		result: unknown,
	): void {
		res.writeHead(200, { 'Content-Type': 'application/json' });
		res.end(
			JSON.stringify({
				jsonrpc: '2.0',
				id: id ?? null,
				result,
			}),
		);
	}
}

function fileContentBlock(file: FileToolResult['file']): Record<string, unknown> {
	const { path, mimeType, data } = file;
	return mimeType.startsWith('image/')
		? { type: 'image', mimeType, data }
		: {
				type: 'resource',
				resource: { uri: `vault:///${encodeURI(path)}`, mimeType, blob: data },
			};
}

/** Fields prefixed with `_` are for the UI only (e.g. diffs) and never sent to the model. */
function withoutPrivateFields(value: unknown): unknown {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) return value;
	return Object.fromEntries(
		Object.entries(value as Record<string, unknown>).filter(([key]) => !key.startsWith('_')),
	);
}
