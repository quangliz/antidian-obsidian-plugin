import { App, Modal, Notice, Setting } from 'obsidian';
import { IGNORE_FILE, IgnoreRules, type IgnoreMatcher } from '../../core/ignore';
import type { ObsidianIgnoreFile } from '../adapters/ignore-file';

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
		try {
			text = await this.ignoreFile.read();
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
		const showCount = () => save.setDesc(describeIgnored(this.app, new IgnoreRules(area.value)));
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

/** How many of the vault's files the rules hide, for the settings. */
export function describeIgnored(app: App, rules: IgnoreMatcher): string {
	const files = app.vault.getFiles();
	const hidden = files.filter((f) => rules.ignores(f.path)).length;
	return `Hides ${hidden} of ${files.length} files from the agent.`;
}
