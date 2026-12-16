export const COMPANION_MCP_PLUGIN_SUFFIX = '-antidian';

const SERVER_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost']);

export type CompanionMcpStatus = 'running' | 'stopped';

export interface CompanionMcpHeader {
	name: string;
	value: string;
}

/** Shape returned by `plugin.getAntidianMcpServer()` on companion `*-antidian` plugins. */
export interface CompanionMcpDescriptor {
	name: string;
	/** Loopback HTTP URL; may be omitted when `status === 'stopped'` or `running === false`. */
	url?: string;
	headers?: CompanionMcpHeader[];
	description?: string;
	version?: string;
	/** Optional lifecycle state; `'stopped'` means the plugin is enabled but its bridge is not running. */
	status?: CompanionMcpStatus;
	/** Optional boolean shorthand; `false` means the bridge is stopped. */
	running?: boolean;
	/** Optional reason why the bridge is stopped or failed to start. */
	error?: string;
}

export interface CompanionMcpServer {
	pluginId: string;
	pluginName: string;
	serverName: string;
	/** Loopback HTTP URL when running (or configured URL if provided while stopped). */
	url?: string;
	headers?: CompanionMcpHeader[];
	description?: string;
	version?: string;
	/** Omitted when running; `'stopped'` when the companion bridge is not running. */
	status?: CompanionMcpStatus;
	/** Optional error message when stopped. */
	error?: string;
}

export type CompanionMcpResolver = () => CompanionMcpServer[];

/** Whether a discovered companion MCP server is running and ready for ACP `session/new`. */
export function isCompanionMcpServerRunning(server: CompanionMcpServer): boolean {
	return server.status !== 'stopped' && typeof server.url === 'string' && server.url.length > 0;
}

/**
 * Validates and normalizes a companion plugin's MCP descriptor.
 * Enforces `-antidian` ID suffix, valid server name, and loopback HTTP-only URLs.
 * Accepts stopped descriptors (`status: 'stopped'` or `running: false`), where `url` is optional.
 */
export function normalizeCompanionMcpServer(
	pluginId: string,
	pluginName: string,
	raw: unknown,
	reservedServerNames: ReadonlySet<string> = new Set(),
): CompanionMcpServer | null {
	if (!pluginId.endsWith(COMPANION_MCP_PLUGIN_SUFFIX)) return null;
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;

	const record = raw as Record<string, unknown>;
	const rawName = typeof record.name === 'string' ? record.name.trim() : '';
	if (!SERVER_NAME_PATTERN.test(rawName)) return null;
	if (reservedServerNames.has(rawName)) return null;

	if (
		record.status !== undefined &&
		record.status !== 'running' &&
		record.status !== 'stopped'
	) {
		return null;
	}
	if (record.running !== undefined && typeof record.running !== 'boolean') {
		return null;
	}
	const stopped = record.status === 'stopped' || record.running === false;

	const rawUrl = typeof record.url === 'string' ? record.url.trim() : '';
	let normalizedUrl: string | undefined;
	if (rawUrl) {
		let parsedUrl: URL;
		try {
			parsedUrl = new URL(rawUrl);
		} catch {
			return null;
		}
		if (parsedUrl.protocol !== 'http:') return null;
		if (!LOOPBACK_HOSTS.has(parsedUrl.hostname)) return null;
		normalizedUrl = parsedUrl.toString();
	} else if (!stopped) {
		return null;
	}

	let headers: CompanionMcpHeader[] | undefined;
	if (record.headers !== undefined) {
		if (!Array.isArray(record.headers)) return null;
		const validHeaders: CompanionMcpHeader[] = [];
		for (const item of record.headers) {
			if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
			const entry = item as Record<string, unknown>;
			if (typeof entry.name !== 'string' || typeof entry.value !== 'string') {
				return null;
			}
			const hName = entry.name.trim();
			if (!hName) return null;
			validHeaders.push({ name: hName, value: entry.value });
		}
		if (validHeaders.length > 0) headers = validHeaders;
	}

	const description =
		typeof record.description === 'string' && record.description.trim()
			? record.description.trim()
			: undefined;
	const version =
		typeof record.version === 'string' && record.version.trim()
			? record.version.trim()
			: undefined;
	const error =
		typeof record.error === 'string' && record.error.trim()
			? record.error.trim()
			: undefined;

	return {
		pluginId,
		pluginName: pluginName.trim() || pluginId,
		serverName: rawName,
		...(normalizedUrl ? { url: normalizedUrl } : {}),
		...(headers ? { headers } : {}),
		...(description ? { description } : {}),
		...(version ? { version } : {}),
		...(stopped ? { status: 'stopped' as const } : {}),
		...(stopped && error ? { error } : {}),
	};
}

/**
 * Builds a stopped companion server entry for an enabled `*-antidian` plugin whose
 * `getAntidianMcpServer()` returned `null`/`undefined` (e.g. while its bridge is stopped).
 */
export function stoppedCompanionMcpServer(
	pluginId: string,
	pluginName: string,
	meta?: { description?: string; version?: string; error?: string },
	reservedServerNames: ReadonlySet<string> = new Set(),
): CompanionMcpServer | null {
	if (!pluginId.endsWith(COMPANION_MCP_PLUGIN_SUFFIX)) return null;
	const base = pluginId
		.slice(0, -COMPANION_MCP_PLUGIN_SUFFIX.length)
		.toLowerCase()
		.replace(/[^a-z0-9_-]+/g, '-')
		.replace(/^[-_]+|[-_]+$/g, '');
	const candidate = SERVER_NAME_PATTERN.test(base) && !reservedServerNames.has(base)
		? base
		: SERVER_NAME_PATTERN.test(pluginId.toLowerCase()) && !reservedServerNames.has(pluginId.toLowerCase())
			? pluginId.toLowerCase()
			: null;
	if (!candidate) return null;

	const description = meta?.description?.trim() || undefined;
	const version = meta?.version?.trim() || undefined;
	const error = meta?.error?.trim() || undefined;

	return {
		pluginId,
		pluginName: pluginName.trim() || pluginId,
		serverName: candidate,
		status: 'stopped',
		...(description ? { description } : {}),
		...(version ? { version } : {}),
		...(error ? { error } : {}),
	};
}

/** Converts a validated running companion MCP server into the ACP `session/new` HTTP server entry. */
export function toAcpHttpMcpServer(server: CompanionMcpServer): Record<string, unknown> {
	return {
		type: 'http',
		name: server.serverName,
		url: server.url ?? '',
		...(server.headers && server.headers.length > 0 ? { headers: server.headers } : {}),
	};
}
