/**
 * Pure permission-mode cycling helper (no Obsidian runtime imports, unit-testable).
 */

import type { PermissionMode } from '../../settings';

export const PERMISSION_MODE_ORDER: readonly PermissionMode[] = [
	'ask',
	'plan',
	'auto',
];

const PERMISSION_MODE_LABELS: Record<PermissionMode, string> = {
	ask: 'Ask',
	plan: 'Plan',
	auto: 'Auto',
};

/** Cycles permission mode in order: Ask → Plan → Auto → Ask. */
export function nextPermissionMode(current?: PermissionMode): PermissionMode {
	const mode: PermissionMode = current ?? 'ask';
	const idx = PERMISSION_MODE_ORDER.indexOf(mode);
	if (idx === -1) return 'ask';
	return PERMISSION_MODE_ORDER[(idx + 1) % PERMISSION_MODE_ORDER.length] ?? 'ask';
}

/** Display label for a permission mode. */
export function permissionModeLabel(mode: PermissionMode): string {
	return PERMISSION_MODE_LABELS[mode] ?? 'Ask';
}
