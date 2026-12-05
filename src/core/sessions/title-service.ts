import { AntigravityAcpClient } from '../models/antigravity-acp';
import { resolveAppDataDir } from '../models/app-data-dir';
import { deleteAgySessionData } from './transcript';
import { buildTitleGenerationPrompt, cleanGeneratedTitle } from './title';

export interface SessionTitleServiceOptions {
	cliPath?: string;
	caCertificates?: string;
	cwd?: string;
	model?: string;
}

const TITLE_SYSTEM_PROMPT =
	'You generate short conversation titles. Never call tools. Output only the plain title text.';

/**
 * Lightweight, isolated ACP runner that generates a concise conversation title
 * when `agy` did not emit a `session_info_update` title after the first turn.
 */
export class SessionTitleService {
	private readonly appDataDir: string;
	private readonly client: AntigravityAcpClient;
	private inFlight = false;

	constructor(options: SessionTitleServiceOptions) {
		this.appDataDir = `${resolveAppDataDir()}-aux`;
		this.client = new AntigravityAcpClient({
			cliPath: options.cliPath,
			caCertificates: options.caCertificates,
			cwd: options.cwd,
			model: options.model,
			systemPrompt: TITLE_SYSTEM_PROMPT,
			appDataDir: this.appDataDir,
		});
	}

	setCliPath(cliPath?: string): void {
		this.client.setCliPath(cliPath);
	}

	setCaCertificates(caCertificates?: string): void {
		this.client.setCaCertificates(caCertificates);
	}

	setModel(model?: string): void {
		if (model) this.client.setModel(model);
	}

	async generateTitle(userText: string, agentText: string): Promise<string | null> {
		if (this.inFlight) return null;
		if (!userText.trim()) return null;
		this.inFlight = true;
		try {
			await this.client.resetSession();
			const res = await this.client.prompt(
				buildTitleGenerationPrompt(userText, agentText),
			);
			const ephemeralId = this.client.getSessionId();
			await this.client.resetSession();
			if (ephemeralId) {
				void deleteAgySessionData(ephemeralId, this.appDataDir);
			}
			return cleanGeneratedTitle(res.answer);
		} catch {
			return null;
		} finally {
			this.inFlight = false;
		}
	}

	async destroy(): Promise<void> {
		await this.client.destroy();
	}
}
