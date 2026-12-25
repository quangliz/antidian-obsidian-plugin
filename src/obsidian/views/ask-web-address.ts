import { App } from 'obsidian';
import type { ToolPermissionHandler } from '../../core/types/permissions';
import { confirmAction } from './confirm-action';

/**
 * Asks before a side question or an inline edit opens a web page. The main
 * conversation asks in its own card (`PermissionCardView`).
 */
export function askWebAddress(app: App): ToolPermissionHandler {
	return async ({ site, target }) => {
		const allowed = await confirmAction(app, {
			title: `Open a page on ${site ?? 'the web'}?`,
			message: 'The site receives this address. Check that it holds nothing from your notes.',
			details: target ? [target] : undefined,
			cta: 'Allow this site',
			tone: 'warning',
			icon: 'globe',
		});
		return allowed ? 'allow_session' : 'deny';
	};
}
