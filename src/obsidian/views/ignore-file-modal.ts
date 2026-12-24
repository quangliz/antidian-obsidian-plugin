import { App, Modal, Notice, Setting } from 'obsidian';
import { IGNORE_FILE, IgnoreRules, describeIgnored, type IgnoreMatcher } from '../../core/ignore';
import type { ObsidianIgnoreFile } from '../adapters/ignore-file';
import { findCliFiles } from '../vault-instructions';

/** Edits `.antidianignore`, which Obsidian itself cannot open, and counts what it hides. */
export class IgnoreFileModal extends Modal {
	private stopFollowing?: () => void;

	constructor(
		app: App,
		private readonly ignoreFile: ObsidianIgnoreFile,
		private readonly onSaved: () => void,
	) {
		super(app);
	}

	async onOpen(): Promise<void> {
		const { contentEl } = this;
		let text: string;
		let cliFiles: string[];
		try {
			[text, cliFiles] = await Promise.all([this.ignoreFile.read(), findCliFiles(this.app)]);
		} catch (err) {
			new Notice(`Could not read ${IGNORE_FILE}: ${err instanceof Error ? err.message : String(err)}`);
			this.close();
			return;
		}

		this.modalEl.addClass('antidian-ignore-modal');
		new Setting(contentEl).setName('Ignored files').setHeading();
		const rules = new Setting(contentEl)
			.setName('Files and folders to hide from the agent')
			.setDesc(`One pattern per line, written as in .gitignore. Saved to ${IGNORE_FILE} in the vault.`);
		rules.settingEl.addClass('antidian-ignore-setting');
		const area = rules.settingEl.createEl('textarea', {
			cls: 'antidian-ignore-rules',
			attr: {
				rows: '10',
				spellcheck: 'false',
				'aria-label': 'Ignore patterns',
				placeholder: 'Journal/\nClients/*/contract.md\n*.pdf',
			},
		});
		area.value = text;

		const save = new Setting(contentEl);
		const showCount = () => showIgnored(save, this.app, new IgnoreRules(area.value), cliFiles);
		area.addEventListener('input', showCount);
		showCount();
		// The settings have their own window, so files can be renamed meanwhile.
		this.stopFollowing = this.ignoreFile.onRenames((follow) => {
			area.value = follow(area.value);
			showCount();
		});
		save
			.addButton((btn) => btn.setButtonText('Cancel').onClick(() => this.close()))
			.addButton((btn) =>
				btn
					.setButtonText('Save')
					.setCta()
					.onClick(() => void this.save(area.value)),
			);
	}

	onClose(): void {
		this.stopFollowing?.();
		this.contentEl.empty();
	}

	private async save(text: string): Promise<void> {
		try {
			await this.ignoreFile.save(text);
		} catch (err) {
			new Notice(`Could not save ${IGNORE_FILE}: ${err instanceof Error ? err.message : String(err)}`);
			return;
		}
		this.onSaved();
		this.close();
	}
}

/** Says under a setting, after `lead`, how many of the vault's files the rules hide, and which they cannot. */
export function showIgnored(
	setting: Setting,
	app: App,
	rules: IgnoreMatcher,
	cliFiles: readonly string[],
	lead = '',
): void {
	const { count, warning } = describeIgnored(rules, app.vault.getFiles().map((file) => file.path), cliFiles);
	setting.setDesc(lead + count);
	if (warning) setting.descEl.createDiv({ cls: 'antidian-ignore-warning', text: warning });
}
