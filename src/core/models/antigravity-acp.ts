import { spawn, ChildProcess } from 'child_process';
import type { ReplayedAgentEvent, ReplayedMessage } from '../types/sessions';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as readline from 'readline';
import {
	setTimeout as nodeSetTimeout,
	clearTimeout as nodeClearTimeout,
} from 'timers';
import type { MediaInput, TokenUsage } from '../types/model';
import type {
	ElicitationHandler,
	ElicitationResponse,
} from '../types/elicitation';
import type { PlanStep } from '../types/plan';
import type {
	BlockedTool,
	ToolPermissionDecision,
	ToolPermissionHandler,
} from '../types/permissions';
import {
	COMPACTED_REPLY,
	CONTEXT_RESOURCE_URI,
	isCompactCommand,
} from '../context/compiler';
import { MCP_SERVER_NAME, MCP_TOOL_PREFIX, stripMcpPrefix } from '../legacy-names';
import { parseElicitationRequest } from './elicitation';
import { parseFocusText, parsePlanSteps } from './plan';
import {
	type BinaryDownloadProgress,
	type EnsureAgyBinaryResult,
	ensureAgyBinary,
	getManagedAgyBinaryPath,
} from './agy-binary-manager';
import {
	MAX_STDERR_TAIL_LINES,
	buildAgySecurityEnv,
	categorizeProcessFailure,
	formatProcessExitError,
	isNonRetriableFailure,
	readCliLogTailFallback,
	wasSuspendedSince,
} from './agy-diagnostics';
import { resolveAppDataDir } from './app-data-dir';
import { type BundledSkill, installBundledSkills } from './bundled-skills';
import { isSteerRefusal, settledSignal } from './steer';
import { cleanSessionTitle } from '../sessions/title';
import type { McpToolServer } from './mcp-tool-server';
import {
	classifyToolPermission,
	isVaultMcpServer,
	readFileRoots,
	type ToolPermissionAnnotations,
	type ToolPermissionVerdict,
} from './tool-permissions';
import {
	isCompanionMcpServerRunning,
	toAcpHttpMcpServer,
	type CompanionMcpResolver,
} from '../types/companion-mcp';

export interface ModelOption {
	value: string;
	name: string;
}

export interface ModelSelect {
	current: string;
	options: ModelOption[];
}

/** Model choices as `agy` reports them; thinking levels are the current model's. */
export interface ModelConfig {
	model: ModelSelect;
	/** Unset for models without a choice of thinking level. */
	thoughtLevel?: ModelSelect;
}

export interface AccountTierInfo {
	tierId?: string;
	tierName?: string;
	upgradeUri?: string;
}

export interface QuotaBucketInfo {
	id: string;
	name: string;
	description?: string;
	window?: string;
	remainingFraction: number;
	resetTime?: string;
}

export interface QuotaGroupInfo {
	name: string;
	description?: string;
	buckets: QuotaBucketInfo[];
}

export interface UserQuotaResponse {
	groups: QuotaGroupInfo[];
	accountTier?: AccountTierInfo | null;
}

export interface ContextWindowUsage {
	used: number;
	size: number;
}

export interface CachedProviderMetadata {
	modelConfig?: ModelConfig;
	/** Last reported thinking levels, by model. */
	thoughtLevels?: Record<string, ModelSelect>;
	accountTier?: AccountTierInfo | null;
	quota?: {
		groups: QuotaGroupInfo[];
		fetchedAt: number;
	};
	/** Last advertised slash commands and skills, so they are known before a session starts. */
	commands?: AvailableCommand[];
}

export interface CachedQuotaSnapshot {
	data: UserQuotaResponse;
	fetchedAt: number;
	isStale: boolean;
}

/** A slash command or skill the agent advertises for the current session. */
export interface AvailableCommand {
	/** Without the leading "/". */
	name: string;
	description: string;
}

export interface AcpStreamCallbacks {
	onThoughtDelta?: (text: string) => void;
	onAnswerDelta?: (text: string) => void;
	onToolStart?: (
		toolName: string,
		toolArgs: Record<string, unknown>,
		callId?: string,
	) => void;
	onToolEnd?: (toolName: string, toolOutput: unknown, callId?: string) => void;
	/** Handles interactive ACP `elicitation/create` form prompts (e.g. `ask_question`). */
	onElicitation?: ElicitationHandler;
	/** Asks the user about a tool call Antidian neither allows nor refuses itself. */
	onPermissionRequest?: ToolPermissionHandler;
	/** Called when the agent publishes or updates its live step checklist. */
	onPlanUpdate?: (steps: PlanStep[]) => void;
	/** Called when the agent publishes a high-level focus status phrase. */
	onFocusUpdate?: (focus: string) => void;
}

export interface AcpPromptResult {
	answer: string;
	/** `steered`: a newer prompt joined this turn and carries it on (see steer.ts). */
	stopReason?: string;
	usage?: TokenUsage;
	/** Tool calls refused this turn (agy ends the turn on a refusal); absent when the user stopped it. */
	blockedTools?: BlockedTool[];
	/** agy's id of the turn's last message (`step-N`): `forkCurrentSession` can branch after it. */
	messageId?: string;
}

export interface AntigravityAcpOptions {
	cliPath?: string;
	caCertificates?: string;
	cwd?: string;
	/** Wanted model: a `model` option, or a model ID that includes its thinking level. */
	model?: string;
	/** Wanted thinking level, used when the model offers it. */
	thoughtLevel?: string;
	systemPrompt?: string;
	mcpToolServer?: McpToolServer;
	/** Resolves enabled companion `*-antidian` HTTP MCP servers. */
	getCompanionMcpServers?: CompanionMcpResolver;
	/**
	 * Subdirectory of `~/.gemini` where `agy acp` stores conversations,
	 * brain artifacts, and logs. Defaults to a dedicated directory so
	 * Antidian sessions do not appear in the user's `agy` CLI `/resume`
	 * list. Authentication is shared across data dirs.
	 */
	appDataDir?: string;
	/** Persisted models/tier/quota snapshot for instant startup rendering. */
	initialCache?: CachedProviderMetadata;
	/** Called when models, tier, or quota are refreshed from the backend. */
	onCacheUpdate?: (cache: CachedProviderMetadata) => void;
	/** Injectable quota fetcher for unit tests. */
	quotaFetcher?: () => Promise<UserQuotaResponse | null>;
	/**
	 * Runs before every session is created, loaded, resumed, or forked, and
	 * before every prompt (agy reads hooks when a prompt runs, not only when a
	 * session starts); a rejection stops it. Confirms the vault's executable
	 * customizations.
	 */
	guardWorkspace?: () => Promise<void>;
	/** Skills that come with Antidian, installed in the data dir before `agy` starts. */
	bundledSkills?: readonly BundledSkill[];
}

/** A stored conversation as reported by ACP `session/list`. */
export interface AcpSessionSummary {
	sessionId: string;
	title?: string;
	/** ISO timestamp of the last update, when the CLI reports one. */
	updatedAt?: string;
}

export type {
	ReplayedAgentEvent,
	ReplayedMessage,
} from '../types/sessions';

/** Pages of `session/list` to follow before giving up (guards a looping cursor). */
const MAX_SESSION_LIST_PAGES = 10;

/** How long cached quota is considered fresh before revalidating in background. */
export const QUOTA_FRESH_TTL_MS = 120_000;

const AUTO_RECOVER_MAX_ATTEMPTS = 3;
const AUTO_RECOVER_WINDOW_MS = 10 * 60_000;
const AUTO_RECOVER_BACKOFF_MS = [1_000, 3_000, 9_000];

/**
 * Built-in agy commands left out of the slash menu: they spawn subagents, run
 * on timers outside a reviewed turn, or write files directly (`plan` also
 * clashes with Antidian's own Plan permission mode).
 */
const HIDDEN_COMMANDS = new Set([
	'boost',
	'browser',
	'learn',
	'plan',
	'run-workflow',
	'schedule',
	'swarm',
	'teamwork',
]);

/** Built-in progress/tracking tools rendered as live plan/focus UI rather than trace rows. */
const PROGRESS_BUILTIN_TOOLS = new Set(['update_steps', 'update_focus']);

/** An option of an ACP `session/request_permission` request. */
interface PermissionOption {
	optionId: string;
	kind?: string;
}

/** ACP auth method for a Google account sign-in through the browser. */
const LOGIN_METHOD_ID = 'oauth-personal';
const LOGIN_TIMEOUT_MS = 5 * 60_000;
/** ACP error code for a request that needs a sign-in. */
const ACP_AUTH_REQUIRED = -32000;

/** Whether the backend can be used, as far as known. */
export interface BackendConnection {
	status: 'checking' | 'ready' | 'signed-out' | 'not-installed' | 'error';
	/** Why, for `error`. */
	message?: string;
}

/** A conversation stopped loading because the user chose another one, or a new one. */
class ConversationLeftError extends Error {
	constructor() {
		super('Another conversation was opened meanwhile.');
	}
}

class AcpRequestError extends Error {
	readonly code?: number;

	constructor(message: string, code?: number) {
		super(message);
		this.code = code;
	}
}

export function formatTokens(tokens?: number): string {
	if (!tokens) return '';
	if (tokens >= 1_000_000) {
		return `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
	}
	if (tokens >= 1000) {
		return `${Math.round(tokens / 1000)}k`;
	}
	return `${tokens}`;
}

export type AgyBackendSource = 'managed' | 'system-cli' | 'custom' | 'missing';

export interface DetectedAgyBackend {
	source: AgyBackendSource;
	/** Resolved binary path, or bare `agy` / `agy.exe` when not installed. */
	binaryPath: string;
	available: boolean;
}

export interface DetectAgyBackendOptions {
	platform?: NodeJS.Platform;
	homeDir?: string;
	envPath?: string;
	existsSync?: (p: string) => boolean;
}

function safeExists(
	filePath: string,
	existsSync: (p: string) => boolean,
): boolean {
	try {
		return existsSync(filePath);
	} catch {
		return false;
	}
}

function findInPath(
	binName: string,
	envPath: string,
	pathDelimiter: string,
	existsSync: (p: string) => boolean,
): string | null {
	for (const dir of envPath.split(pathDelimiter)) {
		if (!dir) continue;
		const full = path.join(dir, binName);
		if (safeExists(full, existsSync)) {
			return full;
		}
	}
	return null;
}

/**
 * Detects which `agy` backend Antidian will run and where it lives:
 * - `custom`: user configured `cliPath`
 * - `managed`: `~/.gemini/bin/agy` (shared with the Antigravity VS Code extension)
 * - `system-cli`: standalone `agy` CLI installed in a standard directory or on `PATH`
 * - `missing`: no binary found yet
 */
export function detectAgyBackend(
	customPath?: string,
	options: DetectAgyBackendOptions = {},
): DetectedAgyBackend {
	const platform = options.platform ?? process.platform;
	const homeDir = options.homeDir ?? os.homedir();
	const envPath = options.envPath ?? process.env.PATH ?? '';
	const existsSync = options.existsSync ?? fs.existsSync;
	const pathDelimiter = platform === 'win32' ? ';' : ':';
	const binName = platform === 'win32' ? 'agy.exe' : 'agy';

	const trimmed = customPath?.trim();
	if (trimmed) {
		const isPathLike = trimmed.includes(path.sep) || trimmed.includes('/');
		if (isPathLike) {
			return {
				source: 'custom',
				binaryPath: trimmed,
				available: safeExists(trimmed, existsSync),
			};
		}
		const found = findInPath(trimmed, envPath, pathDelimiter, existsSync);
		return {
			source: 'custom',
			binaryPath: found ?? trimmed,
			available: found !== null,
		};
	}

	const managedPath = getManagedAgyBinaryPath(platform, homeDir);
	if (safeExists(managedPath, existsSync)) {
		return {
			source: 'managed',
			binaryPath: managedPath,
			available: true,
		};
	}

	const systemCandidates = [
		path.join(homeDir, '.local', 'bin', binName),
		'/usr/local/bin/agy',
		'/opt/homebrew/bin/agy',
	];
	for (const candidate of systemCandidates) {
		if (safeExists(candidate, existsSync)) {
			return {
				source: 'system-cli',
				binaryPath: candidate,
				available: true,
			};
		}
	}

	const fromPath = findInPath(binName, envPath, pathDelimiter, existsSync);
	if (fromPath) {
		return {
			source: 'system-cli',
			binaryPath: fromPath,
			available: true,
		};
	}

	return {
		source: 'missing',
		binaryPath: binName,
		available: false,
	};
}

export function resolveAgyBinary(customPath?: string): string {
	return detectAgyBackend(customPath).binaryPath;
}

export function isAgyBinaryAvailable(customPath?: string): boolean {
	return detectAgyBackend(customPath).available;
}

export function findExistingAgyBinary(customPath?: string): string | null {
	const detected = detectAgyBackend(customPath);
	return detected.available ? detected.binaryPath : null;
}

const QUOTA_COMMAND_TIMEOUT_MS = 10_000;

interface AgyUsageOutput {
	/** Plain-text table: group, bucket, "NN%", reset time, tab-separated. */
	response?: unknown;
	command?: {
		data?: {
			groups?: {
				name: string;
				description?: string;
				buckets?: {
					id: string;
					name: string;
					description?: string;
					window?: string;
					remaining_fraction?: number;
					reset_time?: string;
				}[];
			}[];
		};
	};
}

/**
 * Reads `agy --print /usage --output-format json`. Uses the structured
 * `command.data.groups` when present, else the tab-separated `response` text.
 */
export function parseAgyQuotaOutput(stdout: string): QuotaGroupInfo[] {
	const parsed = JSON.parse(stdout) as AgyUsageOutput;

	const structured = parsed.command?.data?.groups;
	if (Array.isArray(structured) && structured.length > 0) {
		return structured.map((g) => ({
			name: g.name,
			description: g.description,
			buckets: (g.buckets ?? []).map((b) => ({
				id: b.id,
				name: b.name,
				description: b.description,
				window: b.window,
				remainingFraction: b.remaining_fraction ?? 1,
				resetTime: b.reset_time,
			})),
		}));
	}

	if (typeof parsed.response !== 'string') return [];
	const groups = new Map<string, QuotaGroupInfo>();
	for (const line of parsed.response.split(/\r?\n/)) {
		const [groupName, bucketName, percent, resetTime] = line.split('\t').map((c) => c.trim());
		if (!groupName || !bucketName || !percent) continue;
		const match = /(\d+(?:\.\d+)?)%/.exec(percent);
		if (!match) continue;
		let group = groups.get(groupName);
		if (!group) {
			group = { name: groupName, buckets: [] };
			groups.set(groupName, group);
		}
		group.buckets.push({
			id: `${groupName}:${bucketName}`,
			name: bucketName,
			remainingFraction: Math.max(0, Math.min(1, Number(match[1]) / 100)),
			resetTime: resetTime || undefined,
		});
	}
	return [...groups.values()];
}

interface PendingRpc {
	resolve: (value: unknown) => void;
	reject: (err: Error) => void;
}

interface AcpSessionNewResult {
	sessionId: string;
	configOptions?: unknown;
	_meta?: {
		antigravity?: {
			tier?: {
				id?: string;
				name?: string;
				upgradeUri?: string;
			};
		};
	};
}

interface AcpPromptResponse {
	stopReason?: string;
	usage?: {
		inputTokens?: number;
		outputTokens?: number;
		totalTokens?: number;
		thoughtTokens?: number;
		cachedReadTokens?: number;
		cachedWriteTokens?: number;
	};
}

/** Untrusted JSON from the CLI: keep only finite, non-negative numbers. */
/** One `session/prompt` request and what its part of the turn produced. */
interface PromptTurn {
	callbacks: AcpStreamCallbacks | null;
	answerChunks: string[];
	/** Tools its permission requests were refused for, by name. */
	rejectedTools: Map<string, BlockedTool>;
	rpcId: number | null;
	/** A newer prompt was sent into its turn (see steer.ts). */
	steered: boolean;
	/** agy's id of the last message or thought it streamed (`step-N`). */
	messageId?: string;
	/** Resolves once the request is over. */
	done: { promise: Promise<void>; resolve: () => void };
}

/** `session/fork` metadata that branches after the turn holding `messageId`. */
export function forkAfterMeta(base: unknown, messageId: string): Record<string, unknown> {
	const meta = base && typeof base === 'object' && !Array.isArray(base) ? { ...(base as Record<string, unknown>) } : {};
	return { ...meta, jetbrains: { air: { fork: { messageId } } } };
}

function messageIdOf(turn: PromptTurn): { messageId?: string } {
	return turn.messageId ? { messageId: turn.messageId } : {};
}

/** The `session/prompt` content: Obsidian context, the text, then attachments. */
export function buildPromptBlocks(
	text: string,
	media?: MediaInput[],
	context?: string,
): Record<string, unknown>[] {
	const promptBlocks: Record<string, unknown>[] = [];
	if (context) {
		promptBlocks.push({
			type: 'resource',
			resource: {
				uri: CONTEXT_RESOURCE_URI,
				mimeType: 'text/markdown',
				text: context,
			},
		});
	}
	if (text) {
		promptBlocks.push({ type: 'text', text });
	}
	for (const m of media ?? []) {
		if (!m.data) continue;
		const mimeType =
			m.mimeType ??
			(m.data.startsWith('data:')
				? m.data.split(';')[0]?.slice(5) || 'image/png'
				: 'image/png');
		const data = m.data.includes(',') ? m.data.split(',')[1] || '' : m.data;
		if (m.type === 'image' || m.type === 'audio') {
			promptBlocks.push({ type: m.type, mimeType, data });
		} else {
			// ACP has no block for video or PDF; agy takes both as embedded files.
			const uri = `attachment:///${encodeURIComponent(m.name ?? m.type)}`;
			promptBlocks.push({ type: 'resource', resource: { uri, mimeType, blob: data } });
		}
	}
	return promptBlocks;
}

const tokenCount = (v: unknown): number | undefined =>
	typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined;

export class AntigravityAcpClient {
	private cliPath?: string;
	private caCertificates?: string;
	private cwd: string;
	private model?: string;
	private thoughtLevel?: string;
	private systemPrompt?: string;
	private mcpToolServer?: McpToolServer;
	private getCompanionMcpServers?: CompanionMcpResolver;
	private companionMcpServerNames = new Set<string>();
	private appDataDir: string;

	private proc: ChildProcess | null = null;
	/** Runs a pending Google sign-in. */
	private loginClient: AntigravityAcpClient | null = null;
	private intentionalStop = false;
	private procSpawnedAtWallMs = 0;
	private procSpawnedAtUptimeMs = 0;
	private stderrTail: string[] = [];
	private recoveryAttemptTimestamps: number[] = [];
	private recoveryTimer: ReturnType<typeof nodeSetTimeout> | null = null;
	private rl: readline.Interface | null = null;
	private nextId = 1;
	private pending = new Map<number, PendingRpc>();
	private initialized = false;
	/** Whether the CLI advertised ACP `session/fork` in `initialize`. */
	private canFork = false;
	private sessionId: string | null = null;
	/** The session that holds the open conversation; outlives the CLI process. */
	private conversationId: string | null = null;
	/** The `model` value last sent to, or reported by, the current session. */
	private appliedModel: string | null = null;
	private modelConfigTask: Promise<void> = Promise.resolve();

	private modelConfig: ModelConfig | null = null;
	private thoughtLevels: Record<string, ModelSelect> = {};
	private cachedTier: AccountTierInfo | null = null;
	private cachedQuota: { data: UserQuotaResponse; fetchedAt: number } | null =
		null;
	private quotaFetchPromise: Promise<UserQuotaResponse | null> | null = null;
	private onCacheUpdate?: (cache: CachedProviderMetadata) => void;
	private quotaFetcher?: () => Promise<UserQuotaResponse | null>;
	private guardWorkspace?: () => Promise<void>;
	private bundledSkills: readonly BundledSkill[];
	private contextUsage: ContextWindowUsage | null = null;
	private availableCommands: AvailableCommand[] = [];
	/** The prompt whose turn is running: it gets the session's updates. */
	private activeTurn: PromptTurn | null = null;
	/** The prompt each tool call started under, so a steered turn's call still ends in it. */
	private toolOwners = new Map<string, PromptTurn>();
	/** agy's permission and question requests not yet answered: agy takes no steer then. */
	private openAgentQuestions = new Set<number | string>();
	/** Raw tool names (as agy names them) of this turn's tool calls, by call id. */
	private activeToolNames = new Map<string, string>();
	/** `call_mcp_tool` calls to the vault server, which McpToolServer reports itself. */
	private hiddenToolCalls = new Set<string>();
	/** Optional ACP tool call metadata (kind/annotations) cached by call id for permission checks. */
	private activeToolMeta = new Map<
		string,
		{ kind?: string; annotations?: ToolPermissionAnnotations }
	>();
	/** Permission scopes the user allowed for the rest of this session. */
	private sessionAllowedTools = new Set<string>();
	/** Permission questions are put to the user one at a time. */
	private permissionQueue: Promise<void> = Promise.resolve();
	/** Cancels the elicitation and permission questions waiting on the user. */
	private activeUserPromptCancels = new Set<() => void>();
	private elicitationOutcomes = new Map<string, Record<string, unknown>>();
	private startPromise: Promise<void> | null = null;
	/** Counts the conversations asked for, so a load notices that the user has moved on. */
	private sessionChoice = 0;
	private sessionTitle: string | null = null;
	private sessionInfoListeners = new Set<() => void>();
	private commandListeners = new Set<(commands: AvailableCommand[]) => void>();
	private connection: BackendConnection = { status: 'checking' };
	private connectionListeners = new Set<() => void>();
	/** Collects `session/load` history replay; null outside a load. */
	private replayBuffer: ReplayedMessage[] | null = null;
	private turnCancelled = false;
	private cancelFallbackTimer: ReturnType<typeof nodeSetTimeout> | null = null;

	private get promptInFlight(): boolean {
		return this.activeTurn !== null;
	}

	constructor(options: AntigravityAcpOptions = {}) {
		this.cliPath = options.cliPath;
		// As in setCaCertificates, or the first save of unchanged settings restarts the CLI.
		this.caCertificates = options.caCertificates?.trim() || undefined;
		this.cwd = options.cwd ?? process.cwd();
		this.model = options.model;
		this.thoughtLevel = options.thoughtLevel;
		this.systemPrompt = options.systemPrompt;
		this.mcpToolServer = options.mcpToolServer;
		this.getCompanionMcpServers = options.getCompanionMcpServers;
		this.appDataDir = options.appDataDir ?? resolveAppDataDir();
		this.onCacheUpdate = options.onCacheUpdate;
		this.quotaFetcher = options.quotaFetcher;
		this.guardWorkspace = options.guardWorkspace;
		this.bundledSkills = options.bundledSkills ?? [];
		if (options.initialCache) {
			this.hydrateCache(options.initialCache);
		}
	}

	setCaCertificates(caCertificates?: string): void {
		const next = caCertificates?.trim() || undefined;
		if (this.caCertificates !== next) {
			this.caCertificates = next;
			this.destroyProcess();
		}
	}

	private hydrateCache(cache: CachedProviderMetadata): void {
		if (Array.isArray(cache.modelConfig?.model?.options)) {
			this.thoughtLevels = { ...cache.thoughtLevels };
			this.storeModelConfig(cache.modelConfig);
			this.previewModelConfig();
		}
		if (cache.accountTier) {
			this.cachedTier = cache.accountTier;
		}
		if (Array.isArray(cache.commands)) {
			this.availableCommands = parseAvailableCommands(cache.commands);
		}
		if (
			cache.quota &&
			Array.isArray(cache.quota.groups) &&
			typeof cache.quota.fetchedAt === 'number'
		) {
			this.cachedQuota = {
				data: {
					groups: cache.quota.groups,
					accountTier: this.cachedTier,
				},
				fetchedAt: cache.quota.fetchedAt,
			};
		}
	}

	private emitCacheUpdate(): void {
		if (!this.onCacheUpdate) return;
		const snapshot: CachedProviderMetadata = {
			modelConfig: this.modelConfig ?? undefined,
			thoughtLevels: this.thoughtLevels,
			accountTier: this.cachedTier,
			quota: this.cachedQuota
				? {
						groups: this.cachedQuota.data.groups,
						fetchedAt: this.cachedQuota.fetchedAt,
					}
				: undefined,
			commands: this.availableCommands.length > 0 ? this.availableCommands : undefined,
		};
		try {
			this.onCacheUpdate(snapshot);
		} catch {
			// Cache persistence must never break the transport.
		}
	}

	setCliPath(cliPath?: string): void {
		if (this.cliPath !== cliPath) {
			this.cliPath = cliPath;
			this.destroyProcess();
		}
	}

	setModel(model: string): void {
		if (this.model === model) return;
		this.model = model;
		this.previewModelConfig();
		this.applyModelConfigInBackground();
	}

	setThoughtLevel(level: string): void {
		if (this.thoughtLevel === level) return;
		this.thoughtLevel = level;
		this.previewModelConfig();
		this.applyModelConfigInBackground();
	}

	getAccountTier(): AccountTierInfo | null {
		return this.cachedTier;
	}

	getContextUsage(): ContextWindowUsage | null {
		return this.contextUsage;
	}

	/**
	 * Slash commands and skills usable in the current session (before one starts,
	 * the last ones advertised).
	 */
	getAvailableCommands(): AvailableCommand[] {
		return this.availableCommands;
	}

	/** Called with the new list whenever the backend advertises commands. */
	onCommandsChange(listener: (commands: AvailableCommand[]) => void): () => void {
		this.commandListeners.add(listener);
		return () => this.commandListeners.delete(listener);
	}

	getModelConfig(): ModelConfig | null {
		return this.modelConfig;
	}

	getCachedUserQuota(): CachedQuotaSnapshot | null {
		if (!this.cachedQuota) return null;
		const isStale =
			Date.now() - this.cachedQuota.fetchedAt >= QUOTA_FRESH_TTL_MS;
		return {
			data: {
				...this.cachedQuota.data,
				accountTier: this.cachedTier ?? this.cachedQuota.data.accountTier,
			},
			fetchedAt: this.cachedQuota.fetchedAt,
			isStale,
		};
	}

	getConnection(): BackendConnection {
		return this.connection;
	}

	/** Notified when the connection state changes. */
	onConnectionChange(listener: () => void): () => void {
		this.connectionListeners.add(listener);
		return () => this.connectionListeners.delete(listener);
	}

	private setConnection(
		status: BackendConnection['status'],
		message?: string,
	): void {
		if (
			this.connection.status === status &&
			this.connection.message === message
		) {
			return;
		}
		this.connection = { status, message };
		for (const listener of this.connectionListeners) {
			try {
				listener();
			} catch {
				// A broken listener must not break the transport.
			}
		}
	}

	/** Triggers a non-blocking background quota refresh when stale or forced. */
	prefetchQuota(force = false): void {
		if (!force && this.cachedQuota) {
			if (Date.now() - this.cachedQuota.fetchedAt < QUOTA_FRESH_TTL_MS) {
				return;
			}
		}
		if (!this.quotaFetcher && !isAgyBinaryAvailable(this.cliPath)) {
			return;
		}
		void this.fetchUserQuota(force).catch(() => {
			// Background prefetch should never surface unhandled rejections.
		});
	}

	async fetchUserQuota(force = false): Promise<UserQuotaResponse | null> {
		const now = Date.now();
		if (
			!force &&
			this.cachedQuota &&
			now - this.cachedQuota.fetchedAt < QUOTA_FRESH_TTL_MS
		) {
			return {
				...this.cachedQuota.data,
				accountTier: this.cachedTier ?? this.cachedQuota.data.accountTier,
			};
		}

		if (this.quotaFetchPromise) {
			return this.quotaFetchPromise;
		}

		const task = this.runQuotaFetch().finally(() => {
			if (this.quotaFetchPromise === task) {
				this.quotaFetchPromise = null;
			}
		});
		this.quotaFetchPromise = task;
		return task;
	}

	private async runQuotaFetch(): Promise<UserQuotaResponse | null> {
		try {
			const data = this.quotaFetcher
				? await this.quotaFetcher()
				: await this.spawnQuotaCommand();
			if (data) {
				const enriched: UserQuotaResponse = {
					...data,
					accountTier: this.cachedTier ?? data.accountTier,
				};
				this.cachedQuota = { data: enriched, fetchedAt: Date.now() };
				this.emitCacheUpdate();
				return enriched;
			}
		} catch {
			// Fall back to cached data below
		}

		if (this.cachedQuota) {
			return {
				...this.cachedQuota.data,
				accountTier: this.cachedTier ?? this.cachedQuota.data.accountTier,
			};
		}
		return this.cachedTier
			? { groups: [], accountTier: this.cachedTier }
			: null;
	}

	private async spawnQuotaCommand(): Promise<UserQuotaResponse | null> {
		const bin = resolveAgyBinary(this.cliPath);
		const stdout = await new Promise<string>((resolve, reject) => {
			const child = spawn(
				bin,
				['--print', '/usage', '--output-format', 'json'],
				{
					cwd: this.cwd,
					stdio: ['ignore', 'pipe', 'pipe'],
					env: this.buildEnv(),
					windowsHide: true,
				},
			);

			let out = '';
			let settled = false;
			const finish = (err?: Error): void => {
				if (settled) return;
				settled = true;
				nodeClearTimeout(timer);
				if (child.exitCode === null && !child.killed) child.kill();
				if (err) reject(err);
				else resolve(out);
			};
			// A stuck agy must not leave the quota request pending forever.
			const timer = nodeSetTimeout(() => {
				finish(out.trim() ? undefined : new Error('agy /usage timed out'));
			}, QUOTA_COMMAND_TIMEOUT_MS);

			child.stdout?.on('data', (chunk: Buffer | string) => {
				out += chunk.toString();
				// The answer is one JSON line; agy may keep running after printing it.
				const newline = out.indexOf('\n');
				const firstLine = newline === -1 ? '' : out.slice(0, newline).trim();
				if (firstLine.startsWith('{') && firstLine.endsWith('}')) finish();
			});
			child.on('error', (err) => finish(err));
			child.on('close', (code) => {
				if (code === 0) finish();
				else finish(new Error(`agy /usage exited with code ${code}`));
			});
		});

		return {
			groups: parseAgyQuotaOutput(stdout),
			accountTier: this.cachedTier,
		};
	}

	async ensureBinary(
		onProgress?: (progress: BinaryDownloadProgress) => void,
	): Promise<EnsureAgyBinaryResult> {
		return ensureAgyBinary(
			{
				customPath: this.cliPath,
				caCertificates: this.caCertificates,
				onProgress,
			},
			findExistingAgyBinary,
		);
	}

	async checkStatus(
		_onProgress?: (progress: BinaryDownloadProgress) => void,
	): Promise<{
		cliFound: boolean;
		binaryPath?: string;
		authenticated: boolean;
		tier?: AccountTierInfo | null;
		error?: string;
	}> {
		if (!isAgyBinaryAvailable(this.cliPath)) {
			this.setConnection('not-installed');
			return {
				cliFound: false,
				authenticated: false,
				error: 'Backend not installed yet',
			};
		}
		const binaryPath = resolveAgyBinary(this.cliPath);

		if (this.connection.status !== 'ready') this.setConnection('checking');
		try {
			await this.ensureSession();
			this.setConnection('ready');
			return {
				cliFound: true,
				binaryPath,
				authenticated: true,
				tier: this.cachedTier,
			};
		} catch (err) {
			return {
				cliFound: true,
				binaryPath,
				authenticated: false,
				error: err instanceof Error ? err.message : String(err),
			};
		}
	}

	/**
	 * @param switchAccount Sign out first. `agy` otherwise accepts any stored
	 * credentials, even revoked ones, without opening the browser.
	 */
	async login(
		onProgress?: (progress: BinaryDownloadProgress) => void,
		switchAccount = false,
	): Promise<void> {
		await this.ensureBinary(onProgress);
		// A separate process, so that a running conversation survives a sign-in
		// that fails or is abandoned.
		this.cancelLogin();
		const client = new AntigravityAcpClient({
			cliPath: this.cliPath,
			caCertificates: this.caCertificates,
			cwd: this.cwd,
			appDataDir: this.appDataDir,
		});
		this.loginClient = client;
		onProgress?.({
			phase: 'signing-in',
			message: 'Finish signing in in your browser...',
		});
		try {
			if (switchAccount) {
				await client.ensureInitialized();
				await client.sendRequest('logout', {});
				// Signed out from here on, even if the new sign-in fails.
				this.destroyProcess();
				this.setConnection('signed-out');
				this.cachedTier = null;
				this.cachedQuota = null;
				this.emitCacheUpdate();
			}
			await client.authenticate();
		} catch (err) {
			if (this.loginClient !== client) {
				throw new Error('Sign-in was cancelled.');
			}
			throw err;
		} finally {
			client.destroyProcess();
			if (this.loginClient === client) this.loginClient = null;
		}
		// Start over in a process that uses the new credentials.
		const starting = this.startPromise;
		this.destroyProcess();
		await starting?.catch(() => undefined);
		void this.checkStatus();
	}

	/** Stops waiting for the browser; the pending `login` fails. */
	cancelLogin(): void {
		const client = this.loginClient;
		this.loginClient = null;
		client?.destroyProcess();
	}

	/**
	 * `agy` opens the browser and receives the result on a loopback port. Its
	 * `acp --login` flag instead reads a pasted code from stdin, for terminals.
	 */
	private async authenticate(): Promise<void> {
		await this.ensureInitialized();
		let timer: ReturnType<typeof nodeSetTimeout> | null = null;
		try {
			await Promise.race([
				this.sendRequest('authenticate', { methodId: LOGIN_METHOD_ID }),
				new Promise<never>((_, reject) => {
					timer = nodeSetTimeout(
						() => reject(new Error('Timed out waiting for the browser sign-in.')),
						LOGIN_TIMEOUT_MS,
					);
				}),
			]);
		} finally {
			if (timer) nodeClearTimeout(timer);
		}
	}

	async fetchModelConfig(): Promise<ModelConfig | null> {
		await this.ensureSession();
		return this.modelConfig;
	}

	/** The open conversation, also while the CLI process is down. */
	getSessionId(): string | null {
		return this.sessionId ?? this.conversationId;
	}

	getSessionTitle(): string | null {
		return this.sessionTitle;
	}

	/** Notified when the active session or its CLI-generated title changes. */
	onSessionInfoChange(listener: () => void): () => void {
		this.sessionInfoListeners.add(listener);
		return () => this.sessionInfoListeners.delete(listener);
	}

	/**
	 * Lists stored conversations for this vault (newest first). Only sessions
	 * whose cwd is the vault are returned, so CLI sessions started elsewhere
	 * never leak into the picker.
	 */
	async listSessions(): Promise<AcpSessionSummary[]> {
		await this.ensureInitialized();
		const out: AcpSessionSummary[] = [];
		let cursor: string | undefined;
		for (let page = 0; page < MAX_SESSION_LIST_PAGES; page++) {
			const res = (await this.sendRequest('session/list', {
				cwd: this.cwd,
				...(cursor ? { cursor } : {}),
			})) as { sessions?: unknown; nextCursor?: unknown } | null;
			out.push(...parseSessionList(res?.sessions, this.cwd));
			cursor =
				typeof res?.nextCursor === 'string' && res.nextCursor
					? res.nextCursor
					: undefined;
			if (!cursor) break;
		}
		return sortSessionsNewestFirst(dedupeSessions(out));
	}

	/**
	 * Switches to a stored conversation. The CLI replays its history, which is
	 * returned so the UI can render it; later prompts continue that session.
	 */
	async loadSession(sessionId: string): Promise<ReplayedMessage[]> {
		if (this.promptInFlight) {
			throw new Error('Cannot switch sessions while a response is running.');
		}
		const choice = ++this.sessionChoice;
		// One at a time: loads that overlap mix up their messages, and the one
		// that ends last would decide which conversation is open.
		while (this.startPromise) {
			await this.startPromise.catch(() => undefined);
		}
		const checkStillWanted = () => {
			if (choice !== this.sessionChoice) throw new ConversationLeftError();
		};
		checkStillWanted();
		// Nothing is left to cancel, and the cancel's safety net would end this load.
		this.clearCancel();

		let replayed: ReplayedMessage[] = [];
		const loading = (async () => {
			await this.closeSession();
			await this.ensureInitialized();
			checkStillWanted();
			this.replayBuffer = [];
			this.conversationId = sessionId;
			try {
				const res = (await this.sendRequest('session/load', {
					...(await this.buildSessionParams()),
					sessionId,
				})) as Partial<AcpSessionNewResult> | null;
				if (choice !== this.sessionChoice) {
					void this.sendRequest('session/close', { sessionId }).catch(() => undefined);
				}
				checkStillWanted();
				replayed = this.replayBuffer;
				await this.applySessionResult(sessionId, res ?? {});
			} catch (err) {
				this.conversationId = null;
				throw err;
			} finally {
				this.replayBuffer = null;
			}
		})();
		this.startPromise = loading;
		try {
			await loading;
		} finally {
			if (this.startPromise === loading) this.startPromise = null;
		}
		return replayed;
	}

	/** Leaves the open conversation, or the one being loaded, for a new one. */
	async resetSession(): Promise<void> {
		this.sessionChoice++;
		await this.closeSession();
	}

	private async closeSession(): Promise<void> {
		const hadSession = this.getSessionId() !== null || this.sessionTitle !== null;
		this.sessionAllowedTools.clear();
		this.sessionTitle = null;
		this.conversationId = null;
		if (hadSession) this.emitSessionInfo();
		if (this.sessionId && this.proc && !this.proc.killed) {
			const oldId = this.sessionId;
			this.sessionId = null;
			this.appliedModel = null;
			this.contextUsage = null;
			try {
				await this.sendRequest('session/close', { sessionId: oldId });
			} catch {
				// Ignore close errors
			}
		} else {
			this.sessionId = null;
			this.appliedModel = null;
			this.contextUsage = null;
		}
	}

	/**
	 * Branches the open conversation into a new session with ACP `session/fork`,
	 * which keeps the whole history without replaying it, and continues there.
	 * Returns false when there is no idle session to fork or the CLI cannot
	 * fork; the caller then starts a seeded session instead.
	 *
	 * With `afterMessageId` (a turn's `messageId`), the fork keeps the history
	 * up to and including that turn only (agy's `_meta.jetbrains.air.fork`).
	 */
	async forkCurrentSession(options: { afterMessageId?: string } = {}): Promise<boolean> {
		const parentId = this.sessionId;
		if (!parentId || !this.canFork || this.promptInFlight || !this.proc || this.proc.killed) {
			return false;
		}
		// Outside the try: a refused trust check must stop the fork, not fall back.
		const params = await this.buildSessionParams();
		let res: Partial<AcpSessionNewResult> | null;
		try {
			res = (await this.sendRequest('session/fork', {
				...params,
				...(options.afterMessageId
					? { _meta: forkAfterMeta(params._meta, options.afterMessageId) }
					: {}),
				sessionId: parentId,
			})) as Partial<AcpSessionNewResult> | null;
		} catch {
			return false;
		}
		const childId = res?.sessionId;
		if (typeof childId !== 'string' || !childId || this.sessionId !== parentId) return false;
		this.sessionAllowedTools.clear();
		this.sessionTitle = null;
		this.contextUsage = null;
		this.conversationId = childId;
		await this.applySessionResult(childId, res ?? {});
		this.sendRequest('session/close', { sessionId: parentId }).catch(() => {
			// The parent stays stored either way.
		});
		return true;
	}

	cancel(): void {
		if (!this.promptInFlight && !this.startPromise) {
			return;
		}
		this.turnCancelled = true;
		this.cancelActiveUserPrompts();
		if (this.sessionId && this.proc?.stdin && !this.proc.killed) {
			this.sendNotification('session/cancel', {
				sessionId: this.sessionId,
			});
		}
		// Safety net: if the CLI does not settle the cancelled prompt promptly,
		// tear down the wedged process so the UI unblocks and the next turn starts fresh.
		if (!this.cancelFallbackTimer) {
			const promptId = this.activeTurn?.rpcId ?? null;
			this.cancelFallbackTimer = nodeSetTimeout(() => {
				this.cancelFallbackTimer = null;
				if (!this.turnCancelled) return;
				if (promptId !== null && this.pending.has(promptId)) {
					const entry = this.pending.get(promptId)!;
					this.pending.delete(promptId);
					entry.resolve({ stopReason: 'cancelled' });
				}
				if (this.promptInFlight || this.startPromise) {
					this.destroyProcess();
				}
			}, 3000);
		}
	}

	/** Forgets a cancel once there is nothing left for it to end. */
	private clearCancel(): void {
		if (this.cancelFallbackTimer) nodeClearTimeout(this.cancelFallbackTimer);
		this.cancelFallbackTimer = null;
		this.turnCancelled = false;
	}

	/**
	 * Whether a prompt sent now joins the running turn (see steer.ts). Not while
	 * agy waits on the user: it refuses the prompt then.
	 */
	canSteer(): boolean {
		return (
			this.activeTurn !== null &&
			this.activeTurn.rpcId !== null &&
			!this.turnCancelled &&
			!this.startPromise &&
			this.sessionId !== null &&
			this.openAgentQuestions.size === 0
		);
	}

	/**
	 * Sends a prompt. While another runs, it joins that turn when it can (the
	 * running prompt then returns `steered`), and waits for it otherwise.
	 */
	async prompt(
		text: string,
		media?: MediaInput[],
		callbacks?: AcpStreamCallbacks,
		signal?: AbortSignal,
		context?: string,
	): Promise<AcpPromptResult> {
		for (;;) {
			if (signal?.aborted) {
				return { answer: '', stopReason: 'cancelled' };
			}
			while (this.activeTurn && !this.canSteer()) {
				await this.activeTurn.done.promise;
			}
			const outcome = await this.runPrompt(text, media, callbacks, signal, context);
			if (!('retryAfter' in outcome)) return outcome;
			// agy refused to join the running turn: send it once that turn is over.
			await outcome.retryAfter.done.promise;
		}
	}

	private async runPrompt(
		text: string,
		media: MediaInput[] | undefined,
		callbacks: AcpStreamCallbacks | undefined,
		signal: AbortSignal | undefined,
		context: string | undefined,
	): Promise<AcpPromptResult | { retryAfter: PromptTurn }> {
		const turn: PromptTurn = {
			callbacks: callbacks ?? null,
			answerChunks: [],
			rejectedTools: new Map(),
			rpcId: null,
			steered: false,
			done: settledSignal(),
		};
		const replaced = this.activeTurn;
		if (!replaced) {
			this.turnCancelled = false;
			this.toolOwners.clear();
			this.activeToolNames.clear();
			this.hiddenToolCalls.clear();
			this.activeToolMeta.clear();
			this.elicitationOutcomes.clear();
		}
		this.activeTurn = turn;

		const onAbort = () => this.cancel();
		signal?.addEventListener('abort', onAbort, { once: true });

		try {
			// A steer joins the live session as it is: no model change mid-turn.
			if (!replaced) {
				await this.ensureSession();

				if (this.turnCancelled || signal?.aborted) {
					return { answer: '', stopReason: 'cancelled' };
				}

				await this.applyModelConfig();

				if (this.turnCancelled || signal?.aborted) {
					return { answer: '', stopReason: 'cancelled' };
				}
			}

			const promptBlocks = buildPromptBlocks(text, media, context);

			await this.guardWorkspace?.();
			this.conversationId = this.sessionId;
			if (replaced) replaced.steered = true;
			let result: AcpPromptResponse;
			try {
				result = (await this.sendRequest(
					'session/prompt',
					{
						sessionId: this.sessionId,
						prompt: promptBlocks,
					},
					(id) => {
						turn.rpcId = id;
					},
				)) as AcpPromptResponse;
			} catch (err) {
				if (replaced && isSteerRefusal(err) && !this.turnCancelled && !signal?.aborted) {
					replaced.steered = false;
					if (this.activeTurn === turn) this.activeTurn = replaced;
					return { retryAfter: replaced };
				}
				throw err;
			}

			const usage: TokenUsage | undefined = result?.usage
				? {
						promptTokens: tokenCount(result.usage.inputTokens),
						candidatesTokens: tokenCount(result.usage.outputTokens),
						totalTokens: tokenCount(result.usage.totalTokens),
						thoughtTokens: tokenCount(result.usage.thoughtTokens),
						cachedReadTokens: tokenCount(result.usage.cachedReadTokens),
						cachedWriteTokens: tokenCount(result.usage.cachedWriteTokens),
					}
				: undefined;

			const partial = turn.answerChunks.join('').trim();
			const stoppedByUser = this.turnCancelled || signal?.aborted === true;
			if (turn.steered && !stoppedByUser && result?.stopReason !== 'cancelled') {
				// The newer prompt carries the turn on; this one ends where it was.
				return { answer: partial, stopReason: 'steered', usage, ...messageIdOf(turn) };
			}
			// agy ends the turn when a tool is refused, possibly as `cancelled`:
			// that is not the user's Stop, and the UI says what was refused.
			const blockedTools =
				!stoppedByUser && turn.rejectedTools.size > 0
					? [...turn.rejectedTools.values()]
					: undefined;
			const cancelled =
				stoppedByUser || (!blockedTools && result?.stopReason === 'cancelled');

			if (!cancelled) {
				this.prefetchQuota(true);
			}

			return {
				answer:
					cancelled || blockedTools
						? partial
						: partial ||
							(isCompactCommand(text)
								? COMPACTED_REPLY
								: '(No response text generated)'),
				stopReason: cancelled
					? 'cancelled'
					: result?.stopReason === 'cancelled'
						? 'blocked'
						: result?.stopReason,
				usage,
				...(blockedTools ? { blockedTools } : {}),
				...messageIdOf(turn),
			};
		} catch (err) {
			if (this.turnCancelled || signal?.aborted) {
				return {
					answer: turn.answerChunks.join('').trim(),
					stopReason: 'cancelled',
					...messageIdOf(turn),
				};
			}
			throw err;
		} finally {
			signal?.removeEventListener('abort', onAbort);
			turn.done.resolve();
			// A steered prompt hands the turn on; only the last one closes it.
			if (this.activeTurn === turn) {
				this.clearCancel();
				this.activeTurn = null;
				this.toolOwners.clear();
				this.activeToolNames.clear();
				this.activeToolMeta.clear();
				this.elicitationOutcomes.clear();
				this.cancelActiveUserPrompts();
			}
		}
	}

	async destroy(): Promise<void> {
		await this.resetSession();
		this.cancelLogin();
		this.destroyProcess();
		if (this.mcpToolServer) {
			await this.mcpToolServer.stop();
		}
	}

	private async ensureSession(): Promise<void> {
		if (this.proc && !this.proc.killed && this.initialized && this.sessionId) {
			return;
		}

		if (this.startPromise) {
			try {
				return await this.startPromise;
			} catch (err) {
				if (!(err instanceof ConversationLeftError)) throw err;
				// The user went on to a new conversation while one loaded: start it.
				return this.ensureSession();
			}
		}

		this.startPromise = this.startAndCreateSession();
		try {
			await this.startPromise;
		} catch (err) {
			// Once connected, a later failure belongs to the request that met it.
			if (this.connection.status === 'checking') {
				this.setConnection(
					'error',
					err instanceof Error ? err.message : String(err),
				);
			}
			throw err;
		} finally {
			this.startPromise = null;
		}
	}

	private async ensureInitialized(): Promise<void> {
		if (!this.proc || this.proc.killed) {
			await this.ensureBinary();
			this.spawnProcess();
		}

		if (!this.initialized) {
			const init = (await this.sendRequest('initialize', {
				protocolVersion: 1,
				clientCapabilities: {
					elicitation: {
						form: {},
					},
				},
				clientInfo: {
					name: 'antidian',
					version: '1.0.0',
				},
			})) as { agentCapabilities?: { sessionCapabilities?: { fork?: unknown } } } | null;
			this.canFork = init?.agentCapabilities?.sessionCapabilities?.fork != null;
			this.initialized = true;
		}
	}

	/** Shared `session/new` / `session/load` params: vault cwd, MCP server, system prompt. */
	private async buildSessionParams(): Promise<Record<string, unknown>> {
		await this.guardWorkspace?.();
		const mcpServers: Record<string, unknown>[] = [];
		const seenNames = new Set<string>();
		if (this.mcpToolServer) {
			const info = await this.mcpToolServer.start();
			mcpServers.push({
				type: 'http',
				name: MCP_SERVER_NAME,
				url: info.url,
				headers: [
					{
						name: 'Authorization',
						value: `Bearer ${info.token}`,
					},
				],
			});
			seenNames.add(MCP_SERVER_NAME);
		}

		this.companionMcpServerNames.clear();
		for (const companion of this.getCompanionMcpServers?.() ?? []) {
			if (!isCompanionMcpServerRunning(companion)) continue;
			if (seenNames.has(companion.serverName)) continue;
			seenNames.add(companion.serverName);
			this.companionMcpServerNames.add(companion.serverName);
			mcpServers.push(toAcpHttpMcpServer(companion));
		}

		const params: Record<string, unknown> = {
			cwd: this.cwd,
			mcpServers,
		};

		if (this.systemPrompt) {
			params._meta = {
				antigravity: {
					systemPrompt: {
						append: this.systemPrompt,
					},
				},
			};
		}
		return params;
	}

	private async startAndCreateSession(): Promise<void> {
		await this.ensureInitialized();

		if (!this.sessionId && !(await this.reconnectConversation())) {
			const sess = (await this.sendRequest(
				'session/new',
				await this.buildSessionParams(),
			)) as AcpSessionNewResult;
			await this.applySessionResult(sess.sessionId, sess);
		}
	}

	/**
	 * Picks the open conversation up again after the CLI process went away. Fails
	 * rather than go on in a new session, where the agent would have forgotten it.
	 */
	private async reconnectConversation(): Promise<boolean> {
		const id = this.conversationId;
		if (!id) return false;
		try {
			const sess = (await this.sendRequest('session/resume', {
				...(await this.buildSessionParams()),
				sessionId: id,
			})) as Partial<AcpSessionNewResult> | null;
			// The user may have started a new session meanwhile.
			if (this.conversationId !== id) return false;
			await this.applySessionResult(id, sess ?? {});
			return true;
		} catch (err) {
			if (this.conversationId !== id) return false;
			if (err instanceof AcpRequestError && err.code === ACP_AUTH_REQUIRED) {
				throw err;
			}
			const reason = err instanceof Error ? err.message : String(err);
			throw new Error(
				`Could not reconnect to this conversation: ${reason}. Try again, or start a new session.`,
			);
		}
	}

	private async applySessionResult(
		sessionId: string,
		sess: Partial<AcpSessionNewResult>,
	): Promise<void> {
		this.sessionId = sessionId;
		this.setConnection('ready');
		const config = parseModelConfig(sess.configOptions);
		if (config) this.storeModelConfig(config);
		this.appliedModel = config?.model.current ?? null;

		const tier = sess._meta?.antigravity?.tier;
		if (tier) {
			this.cachedTier = {
				tierId: tier.id,
				tierName: tier.name,
				upgradeUri: tier.upgradeUri,
			};
		}

		try {
			await this.applyModelConfig();
		} catch {
			// If saved model is no longer available, keep session default
			this.model = undefined;
		}
		this.emitCacheUpdate();
		this.prefetchQuota();
		this.emitSessionInfo();
	}

	private emitSessionInfo(): void {
		for (const listener of this.sessionInfoListeners) {
			try {
				listener();
			} catch {
				// A broken listener must not break the transport.
			}
		}
	}

	/** Brings the session to the wanted model and thinking level, one call at a time. */
	private applyModelConfig(): Promise<void> {
		const task = this.modelConfigTask.then(async () => {
			if (!this.sessionId) return;
			const { model } = this;
			if (model && this.appliedModel !== model) {
				await this.setConfigOption('model', model);
				this.appliedModel = model;
			}
			const level = this.thoughtLevel;
			const offered = this.modelConfig?.thoughtLevel;
			if (
				level &&
				offered &&
				offered.current !== level &&
				offered.options.some((o) => o.value === level)
			) {
				await this.setConfigOption('thought_level', level);
			}
		});
		this.modelConfigTask = task.catch(() => undefined);
		return task;
	}

	/** Starts a session if there is none: only a session reports the model's levels. */
	private applyModelConfigInBackground(): void {
		void this.ensureSession()
			.then(() => this.applyModelConfig())
			.catch(() => {
				// Will retry on next prompt
			});
	}

	private async setConfigOption(configId: string, value: string): Promise<void> {
		const res = (await this.sendRequest('session/set_config_option', {
			sessionId: this.sessionId,
			configId,
			value,
		})) as { configOptions?: unknown } | null;
		this.updateModelConfig(res?.configOptions);
	}

	private updateModelConfig(raw: unknown): void {
		const config = parseModelConfig(raw);
		if (!config) return;
		this.storeModelConfig(config);
		this.emitCacheUpdate();
		this.emitSessionInfo();
	}

	private storeModelConfig(config: ModelConfig): void {
		this.modelConfig = config;
		const model = config.model.current;
		if (config.thoughtLevel) this.thoughtLevels[model] = config.thoughtLevel;
		else delete this.thoughtLevels[model];
	}

	/** Without a session, shows the wanted choices with the levels known from before. */
	private previewModelConfig(): void {
		if (this.sessionId || !this.modelConfig) return;
		const { current, options } = this.modelConfig.model;
		const model = options.find((o) => o.value === this.model)?.value ?? current;
		const known = this.thoughtLevels[model];
		const level = known?.options.find((o) => o.value === this.thoughtLevel)?.value;
		this.modelConfig = {
			model: { current: model, options },
			thoughtLevel: known && { ...known, current: level ?? known.current },
		};
	}

	private appDataDirArgs(): string[] {
		return ['--app-data-dir', this.appDataDir];
	}

	private buildEnv(): NodeJS.ProcessEnv {
		return buildAgySecurityEnv(process.env, {
			caCertificates: this.caCertificates,
			extraBinDirs: [
				path.dirname(getManagedAgyBinaryPath()),
				path.join(os.homedir(), '.local', 'bin'),
			],
		});
	}

	private scheduleAutoRecovery(reason: string): void {
		if (this.intentionalStop || this.recoveryTimer) return;
		const now = Date.now();
		if (
			this.procSpawnedAtWallMs > 0 &&
			wasSuspendedSince(this.procSpawnedAtWallMs, this.procSpawnedAtUptimeMs)
		) {
			this.recoveryAttemptTimestamps = [];
		}
		this.recoveryAttemptTimestamps = this.recoveryAttemptTimestamps.filter(
			(ts) => now - ts < AUTO_RECOVER_WINDOW_MS,
		);
		const attempt = this.recoveryAttemptTimestamps.length + 1;
		if (attempt > AUTO_RECOVER_MAX_ATTEMPTS) return;

		this.recoveryAttemptTimestamps.push(now);
		const baseDelay =
			AUTO_RECOVER_BACKOFF_MS[
				Math.min(attempt - 1, AUTO_RECOVER_BACKOFF_MS.length - 1)
			] ?? 9_000;

		const timer = nodeSetTimeout(() => {
			this.recoveryTimer = null;
			if (this.intentionalStop || this.proc) return;
			void this.ensureInitialized().catch(() => {
				// Errors surface on next user action; avoid unhandled rejection
			});
		}, baseDelay);
		timer.unref?.();
		this.recoveryTimer = timer;
		void reason;
	}

	private spawnProcess(): void {
		const bin = resolveAgyBinary(this.cliPath);
		this.intentionalStop = false;
		this.stderrTail = [];
		this.procSpawnedAtWallMs = Date.now();
		this.procSpawnedAtUptimeMs = process.uptime() * 1000;
		installBundledSkills(this.bundledSkills, this.appDataDir);

		const proc = spawn(bin, ['acp', ...this.appDataDirArgs()], {
			cwd: this.cwd,
			stdio: ['pipe', 'pipe', 'pipe'],
			env: this.buildEnv(),
		});
		this.proc = proc;

		proc.stderr?.on('data', (chunk: Buffer | string) => {
			const lines = chunk
				.toString()
				.split(/\r?\n/)
				.map((l) => l.trim())
				.filter(Boolean);
			for (const line of lines) {
				this.stderrTail.push(line);
				if (this.stderrTail.length > MAX_STDERR_TAIL_LINES) {
					this.stderrTail.shift();
				}
			}
		});

		proc.on('error', (err) => {
			this.rejectAllPending(
				new Error(`Failed to start Antigravity CLI (${bin}): ${err.message}`),
			);
			this.destroyProcess();
		});

		proc.on('exit', (code, signal) => {
			const wasIntentional = this.intentionalStop;
			let tail =
				this.stderrTail.length > 0 ? this.stderrTail.join('\n') : undefined;
			if (!wasIntentional && !tail) {
				tail = readCliLogTailFallback(
					this.procSpawnedAtWallMs,
					this.appDataDir,
				);
			}

			const category = categorizeProcessFailure({
				exitCode: code,
				signal,
				stderrTail: tail,
			});
			const message = formatProcessExitError({
				exitCode: code,
				signal,
				stderrTail: tail,
			});

			// A process stopped on purpose may exit after its successor has started.
			if (this.proc === proc) {
				this.rejectAllPending(new Error(message));
				this.proc = null;
				this.rl = null;
				this.initialized = false;
				this.sessionId = null;
				this.appliedModel = null;
			}

			if (!wasIntentional && !isNonRetriableFailure(category)) {
				this.scheduleAutoRecovery(category);
			}
		});

		if (proc.stdout) {
			this.rl = readline.createInterface({ input: proc.stdout });
			this.rl.on('line', (line) => {
				this.handleLine(line);
			});
		}
	}

	private destroyProcess(): void {
		this.intentionalStop = true;
		this.cancelActiveUserPrompts();
		if (this.recoveryTimer) {
			nodeClearTimeout(this.recoveryTimer);
			this.recoveryTimer = null;
		}
		if (this.rl) {
			this.rl.close();
			this.rl = null;
		}
		if (this.proc && !this.proc.killed) {
			this.proc.kill();
		}
		this.proc = null;
		this.initialized = false;
		this.sessionId = null;
		this.appliedModel = null;
		this.openAgentQuestions.clear();
		this.rejectAllPending(new Error('Antigravity ACP client closed'));
	}

	private rejectAllPending(err: Error): void {
		for (const [, p] of this.pending) {
			p.reject(err);
		}
		this.pending.clear();
	}

	private sendRequest(
		method: string,
		params: Record<string, unknown>,
		onId?: (id: number) => void,
	): Promise<unknown> {
		if (!this.proc?.stdin || this.proc.killed) {
			return Promise.reject(
				new Error('Antigravity ACP process is not running'),
			);
		}

		const id = this.nextId++;
		onId?.(id);
		const payload = JSON.stringify({
			jsonrpc: '2.0',
			id,
			method,
			params,
		});

		return new Promise((resolve, reject) => {
			this.pending.set(id, { resolve, reject });
			this.proc!.stdin!.write(`${payload}\n`, (err) => {
				if (err) {
					this.pending.delete(id);
					reject(err);
				}
			});
		});
	}

	private sendNotification(
		method: string,
		params: Record<string, unknown>,
	): void {
		if (!this.proc?.stdin || this.proc.killed) return;
		this.proc.stdin.write(
			`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`,
		);
	}

	private sendResponse(id: number | string, result: unknown): void {
		this.openAgentQuestions.delete(id);
		if (!this.proc?.stdin || this.proc.killed) return;
		this.proc.stdin.write(
			`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`,
		);
	}

	private sendError(id: number | string, code: number, message: string): void {
		this.openAgentQuestions.delete(id);
		if (!this.proc?.stdin || this.proc.killed) return;
		this.proc.stdin.write(
			`${JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } })}\n`,
		);
	}

	private cancelActiveUserPrompts(): void {
		for (const cancel of this.activeUserPromptCancels) {
			try {
				cancel();
			} catch {
				// Ignore listener errors during cancellation
			}
		}
		this.activeUserPromptCancels.clear();
	}

	private handleLine(line: string): void {
		const trimmed = line.trim();
		if (!trimmed) return;

		let msg: {
			id?: number | string;
			method?: string;
			params?: Record<string, unknown>;
			result?: unknown;
			error?: { code?: number; message?: string };
		};

		try {
			msg = JSON.parse(trimmed) as typeof msg;
		} catch {
			return;
		}

		// Response to a client->agent request
		if (
			typeof msg.id === 'number' &&
			!msg.method &&
			this.pending.has(msg.id)
		) {
			const entry = this.pending.get(msg.id)!;
			this.pending.delete(msg.id);
			if (msg.error) {
				if (msg.error.code === ACP_AUTH_REQUIRED) {
					this.setConnection('signed-out');
				}
				entry.reject(
					new AcpRequestError(
						msg.error.message ||
							`ACP error (code ${msg.error.code ?? 'unknown'})`,
						msg.error.code,
					),
				);
			} else {
				entry.resolve(msg.result);
			}
			return;
		}

		// Agent->client permission request
		if (msg.method === 'session/request_permission' && msg.id !== undefined) {
			this.openAgentQuestions.add(msg.id);
			this.handlePermissionRequest(msg.id, msg.params ?? {});
			return;
		}

		// Agent->client interactive form elicitation (e.g. ask_question)
		if (msg.method === 'elicitation/create' && msg.id !== undefined) {
			this.openAgentQuestions.add(msg.id);
			void this.handleElicitationRequest(msg.id, msg.params ?? {});
			return;
		}

		// Agent->client streaming update notification
		if (msg.method === 'session/update' && msg.params) {
			this.handleSessionUpdate(msg.params);
		}
	}

	private async handleElicitationRequest(
		id: number | string,
		params: Record<string, unknown>,
	): Promise<void> {
		if (this.turnCancelled) {
			this.sendResponse(id, { action: 'cancel' });
			return;
		}

		const parsed = parseElicitationRequest(params);
		if (parsed.unsupportedMode) {
			this.sendError(
				id,
				-32602,
				`Unsupported elicitation mode: ${parsed.unsupportedMode}`,
			);
			return;
		}

		const request = parsed.request;
		const handler = this.activeTurn?.callbacks?.onElicitation;
		if (!request || !handler) {
			this.sendResponse(id, { action: 'decline' });
			return;
		}

		let cancelPending: (() => void) | null = null;
		const cancelPromise = new Promise<ElicitationResponse>((resolve) => {
			cancelPending = () => resolve({ action: 'cancel' });
		});
		const cancelFn = () => cancelPending?.();
		this.activeUserPromptCancels.add(cancelFn);

		try {
			const response = await Promise.race([
				handler(request).catch(
					(): ElicitationResponse => ({ action: 'decline' }),
				),
				cancelPromise,
			]);

			const finalAction = this.turnCancelled ? 'cancel' : response.action;
			if (request.toolCallId) {
				this.elicitationOutcomes.set(request.toolCallId, {
					action: finalAction,
					answers: finalAction === 'accept' ? (response.summary ?? []) : [],
				});
			}

			if (finalAction === 'accept') {
				this.sendResponse(id, {
					action: 'accept',
					content: response.content ?? {},
				});
			} else {
				this.sendResponse(id, { action: finalAction });
			}
		} finally {
			this.activeUserPromptCancels.delete(cancelFn);
		}
	}

	private handlePermissionRequest(
		id: number | string,
		params: Record<string, unknown>,
	): void {
		if (this.turnCancelled) {
			this.sendResponse(id, { outcome: { outcome: 'cancelled' } });
			return;
		}
		const toolCall = params.toolCall as
			| {
					toolCallId?: string;
					title?: string;
					name?: string;
					kind?: string;
					annotations?: ToolPermissionAnnotations;
					rawInput?: Record<string, unknown>;
			  }
			| undefined;
		const options =
			(params.options as PermissionOption[] | undefined) ?? [];

		const cachedMeta = toolCall?.toolCallId
			? this.activeToolMeta.get(toolCall.toolCallId)
			: undefined;
		const rawName =
			toolCall?.name ??
			(toolCall?.toolCallId ? this.activeToolNames.get(toolCall.toolCallId) : undefined) ??
			toolCall?.title ??
			'';
		const sessionId =
			(typeof params.sessionId === 'string' ? params.sessionId : null) ??
			this.getSessionId();
		const verdict = classifyToolPermission(rawName, toolCall?.rawInput, {
			vaultPath: this.cwd,
			readRoots: readFileRoots(this.cwd, this.appDataDir, undefined, sessionId),
			planMode: this.mcpToolServer?.isPlanMode() ?? false,
			mcpServerNames: [...this.companionMcpServerNames],
			toolKind: typeof toolCall?.kind === 'string' ? toolCall.kind : cachedMeta?.kind,
			toolAnnotations: toolCall?.annotations ?? cachedMeta?.annotations,
		});
		const toolName = stripMcpPrefix(rawName) || 'unknown tool';

		if (verdict.kind === 'allow') {
			this.allowPermission(id, options);
		} else if (verdict.kind === 'deny') {
			// File access to the vault, file writes, shell commands, and other addresses than web pages never run.
			this.refusePermission(id, options, { name: toolName, reason: verdict.reason });
		} else {
			const asked = this.permissionQueue.then(() =>
				this.askPermission(id, options, verdict, toolName, toolCall?.rawInput),
			);
			this.permissionQueue = asked.catch(() => undefined);
		}
	}

	/** Puts a permission request to the user (one at a time, see `permissionQueue`). */
	private async askPermission(
		id: number | string,
		options: PermissionOption[],
		verdict: Extract<ToolPermissionVerdict, { kind: 'ask' }>,
		toolName: string,
		rawInput: Record<string, unknown> | undefined,
	): Promise<void> {
		if (this.turnCancelled) {
			this.sendResponse(id, { outcome: { outcome: 'cancelled' } });
			return;
		}
		if (this.sessionAllowedTools.has(verdict.sessionKey)) {
			this.allowPermission(id, options);
			return;
		}
		// agy ends the turn on the refusal already made: asking more would be in vain.
		if ((this.activeTurn?.rejectedTools.size ?? 0) > 0) {
			this.refusePermission(id, options);
			return;
		}
		const handler = this.activeTurn?.callbacks?.onPermissionRequest;
		if (!handler) {
			this.refusePermission(id, options, { name: toolName, reason: 'unanswered' });
			return;
		}

		let cancelPending: (() => void) | null = null;
		const cancelPromise = new Promise<ToolPermissionDecision>((resolve) => {
			cancelPending = () => resolve('cancel');
		});
		const cancelFn = () => cancelPending?.();
		this.activeUserPromptCancels.add(cancelFn);
		try {
			const decision = await Promise.race([
				handler({
					toolName,
					target: verdict.target,
					sessionScope: verdict.sessionScope,
					...(verdict.site ? { site: verdict.site } : {}),
					planMode: this.mcpToolServer?.isPlanMode() ?? false,
					rawInput,
				}).catch((): ToolPermissionDecision => 'deny'),
				cancelPromise,
			]);
			if (this.turnCancelled || decision === 'cancel') {
				this.sendResponse(id, { outcome: { outcome: 'cancelled' } });
			} else if (decision === 'deny') {
				this.refusePermission(id, options, { name: toolName, reason: 'user' });
			} else {
				if (decision === 'allow_session') this.sessionAllowedTools.add(verdict.sessionKey);
				this.allowPermission(id, options);
			}
		} finally {
			this.activeUserPromptCancels.delete(cancelFn);
		}
	}

	private allowPermission(id: number | string, options: PermissionOption[]): void {
		// `allow_once` first: agy may keep `allow_always` past this session.
		const allowOpt =
			options.find((o) => o.kind === 'allow_once') ??
			options.find((o) => o.kind === 'allow_always') ??
			options[0];
		this.sendResponse(id, {
			outcome: allowOpt
				? { outcome: 'selected', optionId: allowOpt.optionId }
				: { outcome: 'cancelled' },
		});
	}

	/** Refuses a permission request, recording why for the turn's result. */
	private refusePermission(
		id: number | string,
		options: PermissionOption[],
		blocked?: BlockedTool,
	): void {
		const rejected = this.activeTurn?.rejectedTools;
		if (blocked && rejected && !rejected.has(blocked.name)) {
			rejected.set(blocked.name, blocked);
		}
		const rejectOpt =
			options.find((o) => o.kind === 'reject_once') ??
			options.find((o) => o.kind === 'reject_always');
		this.sendResponse(id, {
			outcome: rejectOpt
				? { outcome: 'selected', optionId: rejectOpt.optionId }
				: { outcome: 'cancelled' },
		});
	}

	private handleSessionUpdate(params: Record<string, unknown>): void {
		const update = params.update as
			| {
					sessionUpdate?: string;
					content?: { type?: string; text?: string };
					toolCallId?: string;
					name?: string;
					args?: Record<string, unknown>;
					rawInput?: Record<string, unknown>;
					rawOutput?: unknown;
					status?: string;
					used?: number;
					size?: number;
					title?: unknown;
					entries?: unknown;
					availableCommands?: unknown;
					configOptions?: unknown;
					messageId?: unknown;
			  }
			| undefined;

		if (!update?.sessionUpdate) return;

		if (update.sessionUpdate === 'session_info_update') {
			const title = cleanSessionTitle(update.title);
			if (title) {
				this.sessionTitle = title;
				this.emitSessionInfo();
			}
			return;
		}

		if (update.sessionUpdate === 'available_commands_update') {
			this.availableCommands = parseAvailableCommands(update.availableCommands);
			this.emitCacheUpdate();
			for (const listener of this.commandListeners) {
				try {
					listener(this.availableCommands);
				} catch {
					// A broken listener must not break the transport.
				}
			}
			return;
		}

		if (update.sessionUpdate === 'config_option_update') {
			this.updateModelConfig(update.configOptions);
			return;
		}

		if (
			update.sessionUpdate === 'usage_update' &&
			typeof update.used === 'number' &&
			typeof update.size === 'number'
		) {
			// One of a session just left may still arrive.
			if (params.sessionId === this.getSessionId()) {
				this.contextUsage = { used: update.used, size: update.size };
			}
			return;
		}

		if (this.replayBuffer) {
			applyReplayUpdate(this.replayBuffer, update);
			return;
		}

		if (update.sessionUpdate === 'plan') {
			if (this.turnCancelled) return;
			const steps = parsePlanSteps(update.entries);
			if (steps.length > 0) {
				this.activeTurn?.callbacks?.onPlanUpdate?.(steps);
			}
			return;
		}

		if (
			(update.sessionUpdate === 'agent_thought_chunk' ||
				update.sessionUpdate === 'agent_message_chunk') &&
			typeof update.messageId === 'string' &&
			update.messageId &&
			this.activeTurn
		) {
			this.activeTurn.messageId = update.messageId;
		}

		if (update.sessionUpdate === 'agent_thought_chunk') {
			if (this.turnCancelled) return;
			const text = update.content?.text;
			if (text) {
				this.activeTurn?.callbacks?.onThoughtDelta?.(text);
			}
			return;
		}

		if (update.sessionUpdate === 'agent_message_chunk') {
			if (this.turnCancelled) return;
			const text = update.content?.text;
			if (text) {
				this.activeTurn?.answerChunks.push(text);
				this.activeTurn?.callbacks?.onAnswerDelta?.(text);
			}
			return;
		}

		if (update.sessionUpdate === 'tool_call') {
			if (this.turnCancelled) return;
			const rawName = update.name ?? '';
			const displayName = stripMcpPrefix(rawName);
			if (update.toolCallId && rawName) {
				// The raw name: permission requests may name the tool only by this id.
				this.activeToolNames.set(update.toolCallId, rawName);
			}
			if (update.toolCallId && this.activeTurn) {
				this.toolOwners.set(update.toolCallId, this.activeTurn);
			}
			if (update.toolCallId) {
				const extra = update as unknown as {
					kind?: unknown;
					annotations?: ToolPermissionAnnotations;
				};
				if (typeof extra.kind === 'string' || extra.annotations) {
					this.activeToolMeta.set(update.toolCallId, {
						kind: typeof extra.kind === 'string' ? extra.kind : undefined,
						annotations: extra.annotations,
					});
				}
			}
			const toolArgs = update.args ?? update.rawInput ?? {};
			if (displayName === 'update_steps') {
				const steps = parsePlanSteps(toolArgs);
				if (steps.length > 0) {
					this.activeTurn?.callbacks?.onPlanUpdate?.(steps);
				}
				return;
			}
			if (displayName === 'update_focus') {
				const focus = parseFocusText(toolArgs);
				if (focus) {
					this.activeTurn?.callbacks?.onFocusUpdate?.(focus);
				}
				return;
			}
			// MCP tools already emit precise start/end events from McpToolServer;
			// emit for non-MCP built-in tools (like search_web) here.
			// agy's `call_mcp_tool` to the vault server: McpToolServer shows the call it makes.
			if (rawName === 'call_mcp_tool' && isVaultMcpServer(asRecord(toolArgs))) {
				if (update.toolCallId) this.hiddenToolCalls.add(update.toolCallId);
				return;
			}
			if (!rawName.startsWith(MCP_TOOL_PREFIX)) {
				this.activeTurn?.callbacks?.onToolStart?.(
					displayName,
					toolArgs,
					update.toolCallId,
				);
			}
			return;
		}

		if (
			update.sessionUpdate === 'tool_call_update' &&
			(update.status === 'completed' || update.status === 'failed')
		) {
			const toolCallId = update.toolCallId ?? '';
			const displayName = stripMcpPrefix(
				this.activeToolNames.get(toolCallId) ?? update.name ?? '',
			);
			const rawName = update.name ?? '';
			if (PROGRESS_BUILTIN_TOOLS.has(displayName)) {
				return;
			}
			if (this.hiddenToolCalls.delete(toolCallId)) return;
			if (!rawName.startsWith(MCP_TOOL_PREFIX) && displayName) {
				const elicitationOutcome = toolCallId
					? this.elicitationOutcomes.get(toolCallId)
					: undefined;
				if (toolCallId && elicitationOutcome) {
					this.elicitationOutcomes.delete(toolCallId);
				}
				// A call started before a steer ends in the turn that showed it start.
				const owner = (toolCallId && this.toolOwners.get(toolCallId)) || this.activeTurn;
				owner?.callbacks?.onToolEnd?.(
					displayName,
					update.rawOutput ?? elicitationOutcome ?? { status: update.status },
					toolCallId || undefined,
				);
			}
		}
	}
}

/** Merges consecutive chunks of the same role into one replayed message. */
export function appendReplayChunk(
	buffer: ReplayedMessage[],
	role: ReplayedMessage['role'],
	text: string,
): void {
	const last = buffer[buffer.length - 1];
	if (last && last.role === role) {
		last.text += text;
	} else {
		buffer.push(role === 'agent' ? { role, text, events: [] } : { role, text });
	}
}

/** Reads the model choices from an untrusted ACP `configOptions` list. */
export function parseModelConfig(raw: unknown): ModelConfig | null {
	const select = (id: string): ModelSelect | undefined => {
		const entry = Array.isArray(raw)
			? raw.map(asRecord).find((o) => o?.id === id)
			: undefined;
		if (typeof entry?.currentValue !== 'string' || !Array.isArray(entry.options)) {
			return undefined;
		}
		const options: ModelOption[] = [];
		for (const option of entry.options.map(asRecord)) {
			if (typeof option?.value !== 'string') continue;
			options.push({
				value: option.value,
				name: typeof option.name === 'string' ? option.name : option.value,
			});
		}
		return options.length > 0
			? { current: entry.currentValue, options }
			: undefined;
	};
	const model = select('model');
	return model ? { model, thoughtLevel: select('thought_level') } : null;
}

/** Validates an untrusted `available_commands_update` list. */
export function parseAvailableCommands(raw: unknown): AvailableCommand[] {
	if (!Array.isArray(raw)) return [];
	const out: AvailableCommand[] = [];
	for (const entry of raw) {
		const e = asRecord(entry);
		if (typeof e?.name !== 'string' || !/^\w[\w:-]*$/.test(e.name)) continue;
		if (HIDDEN_COMMANDS.has(e.name)) continue;
		out.push({
			name: e.name,
			description:
				typeof e.description === 'string'
					? e.description.replace(/\s+/g, ' ').trim()
					: '',
		});
	}
	return out;
}

function normalizeCwdForComparison(raw: string): string {
	const slashed = raw.replace(/\\/g, '/').replace(/^\/([A-Za-z]:(?:\/|$))/, '$1');
	const isWindowsDrive = /^[A-Za-z]:(?:\/|$)/.test(slashed);
	const stripped = slashed.replace(/\/+$/, '');
	const normalized = stripped || (slashed.startsWith('/') ? '/' : '');
	return isWindowsDrive ? normalized.toLowerCase() : normalized;
}

function sameCwd(a: string, b: string): boolean {
	return normalizeCwdForComparison(a) === normalizeCwdForComparison(b);
}

/** Validates untrusted `session/list` entries and keeps only this vault's sessions. */
export function parseSessionList(
	raw: unknown,
	cwd: string,
): AcpSessionSummary[] {
	if (!Array.isArray(raw)) return [];
	const out: AcpSessionSummary[] = [];
	for (const entry of raw) {
		if (!entry || typeof entry !== 'object') continue;
		const e = entry as Record<string, unknown>;
		if (typeof e.sessionId !== 'string' || !e.sessionId) continue;
		if (typeof e.cwd === 'string' && !sameCwd(e.cwd, cwd)) continue;
		out.push({
			sessionId: e.sessionId,
			title: cleanSessionTitle(e.title),
			updatedAt: typeof e.updatedAt === 'string' ? e.updatedAt : undefined,
		});
	}
	return out;
}

function dedupeSessions(sessions: AcpSessionSummary[]): AcpSessionSummary[] {
	const seen = new Set<string>();
	return sessions.filter((s) => {
		if (seen.has(s.sessionId)) return false;
		seen.add(s.sessionId);
		return true;
	});
}

function sortSessionsNewestFirst(
	sessions: AcpSessionSummary[],
): AcpSessionSummary[] {
	const time = (s: AcpSessionSummary) => {
		const t = s.updatedAt ? Date.parse(s.updatedAt) : NaN;
		return Number.isFinite(t) ? t : 0;
	};
	return [...sessions].sort((a, b) => time(b) - time(a));
}

/** Returns the agent message receiving replay events, starting one if needed. */
function currentAgentMessage(buffer: ReplayedMessage[]): ReplayedMessage {
	const last = buffer[buffer.length - 1];
	if (last && last.role === 'agent') return last;
	const msg: ReplayedMessage = { role: 'agent', text: '', events: [] };
	buffer.push(msg);
	return msg;
}

function asRecord(v: unknown): Record<string, unknown> | undefined {
	return v && typeof v === 'object' && !Array.isArray(v)
		? (v as Record<string, unknown>)
		: undefined;
}

/**
 * Turns a stored tool result into the shape live tool events carry: MCP text
 * content and JSON strings are parsed, and failures expose an `error` field.
 */
export function normalizeReplayedToolOutput(
	raw: unknown,
	status?: string,
): unknown {
	let out = raw;
	if (Array.isArray(out)) {
		const texts = out
			.map((c) => asRecord(c))
			.filter((c): c is Record<string, unknown> => !!c && c.type === 'text')
			.map((c) => (typeof c.text === 'string' ? c.text : ''));
		if (texts.length > 0 && texts.length === out.length) out = texts.join('\n');
	}
	const mcp = asRecord(out);
	if (mcp && Array.isArray(mcp.content)) {
		return normalizeReplayedToolOutput(mcp.content, status);
	}
	if (typeof out === 'string') {
		try {
			out = JSON.parse(out);
		} catch {
			// Plain text output (e.g. a built-in tool's stdout).
		}
	}
	if (status === 'failed') {
		const rec = asRecord(out);
		if (!rec || !('error' in rec)) {
			return {
				error:
					out === undefined
						? 'Tool call failed'
						: typeof out === 'string'
							? out
							: JSON.stringify(out),
			};
		}
	}
	// The CLI does not store MCP tool results: report "not stored", never a fake result.
	return out;
}

/** Applies one `session/load` replay update to the buffer (pure; unit-tested). */
export function applyReplayUpdate(
	buffer: ReplayedMessage[],
	update: {
		sessionUpdate?: string;
		content?: { type?: string; text?: string };
		toolCallId?: string;
		name?: string;
		title?: unknown;
		args?: Record<string, unknown>;
		rawInput?: Record<string, unknown>;
		rawOutput?: unknown;
		status?: string;
		entries?: unknown;
		messageId?: unknown;
	},
): void {
	const kind = update.sessionUpdate;
	const text = update.content?.text;
	if (
		(kind === 'agent_message_chunk' || kind === 'agent_thought_chunk') &&
		typeof update.messageId === 'string' &&
		update.messageId
	) {
		currentAgentMessage(buffer).messageId = update.messageId;
	}
	if (kind === 'user_message_chunk' && typeof text === 'string') {
		// `/compact` has no reply to separate it from the next prompt. Text typed
		// after the command arrives as a chunk that starts with a space.
		const last = buffer[buffer.length - 1];
		if (last?.role === 'user' && isCompactCommand(last.text) && !/^\s/.test(text)) {
			buffer.push({ role: 'agent', text: COMPACTED_REPLY, events: [] });
		}
		appendReplayChunk(buffer, 'user', text);
		return;
	}
	if (kind === 'agent_message_chunk' && typeof text === 'string') {
		appendReplayChunk(buffer, 'agent', text);
		return;
	}
	if (kind === 'plan') {
		const steps = parsePlanSteps(update.entries);
		if (steps.length > 0) {
			const events = (currentAgentMessage(buffer).events ??= []);
			events.push({
				type: 'tool',
				toolName: 'update_steps',
				toolArgs: { steps },
				status: 'completed',
			});
		}
		return;
	}
	if (kind === 'agent_thought_chunk' && typeof text === 'string') {
		const events = (currentAgentMessage(buffer).events ??= []);
		const last = events[events.length - 1];
		if (last && last.type === 'thought') last.text += text;
		else events.push({ type: 'thought', text });
		return;
	}
	if (kind === 'tool_call') {
		const events = (currentAgentMessage(buffer).events ??= []);
		const done = update.status === 'completed' || update.status === 'failed';
		events.push({
			type: 'tool',
			callId: update.toolCallId,
			toolName: stripMcpPrefix(update.name ?? ''),
			toolArgs: asRecord(update.args) ?? asRecord(update.rawInput) ?? {},
			status: update.status,
			output: done
				? normalizeReplayedToolOutput(update.rawOutput, update.status)
				: undefined,
		});
		return;
	}
	if (kind === 'tool_call_update' && update.toolCallId) {
		const last = buffer[buffer.length - 1];
		const tool = last?.events?.find(
			(e): e is Extract<ReplayedAgentEvent, { type: 'tool' }> =>
				e.type === 'tool' && e.callId === update.toolCallId,
		);
		if (!tool) return;
		if (update.status) tool.status = update.status;
		if (update.status === 'completed' || update.status === 'failed') {
			tool.output = normalizeReplayedToolOutput(
				update.rawOutput ?? tool.output,
				update.status,
			);
		}
	}
}
