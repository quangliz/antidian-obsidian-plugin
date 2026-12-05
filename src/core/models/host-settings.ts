import * as os from 'os';

export function resolveDeviceHostKey(hostname: string = os.hostname()): string {
	return hostname.trim().toLowerCase() || 'default';
}

export function resolveHostMappedValue(
	byHost: Record<string, string> | undefined,
	legacyFallback: string | undefined,
	hostKey: string = resolveDeviceHostKey(),
): string {
	if (byHost && Object.prototype.hasOwnProperty.call(byHost, hostKey)) {
		return byHost[hostKey]?.trim() ?? '';
	}
	return legacyFallback?.trim() ?? '';
}

export function updateHostMappedValue(
	byHost: Record<string, string> | undefined,
	value: string,
	hostKey: string = resolveDeviceHostKey(),
	legacyFallback?: string,
): Record<string, string> | undefined {
	const next: Record<string, string> = { ...(byHost ?? {}) };
	const trimmed = value.trim();
	if (trimmed) {
		next[hostKey] = trimmed;
	} else if (legacyFallback?.trim()) {
		// Explicitly override legacy non-empty fallback to blank on this device only.
		next[hostKey] = '';
	} else {
		delete next[hostKey];
	}
	return Object.keys(next).length > 0 ? next : undefined;
}
