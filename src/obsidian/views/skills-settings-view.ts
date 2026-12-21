import { App, Modal, Notice, Setting } from 'obsidian';
import {
	AGENT_SKILLS_ROOT,
	type VaultSkillDiagnostic,
	type VaultSkillDocument,
	type VaultSkillInput,
	type VaultSkillListResult,
	VaultSkillStore,
} from '../../core/skills/vault-skills';
import { ObsidianSkillStorageAdapter } from '../adapters/skill-storage';
import { confirmAction } from './confirm-action';

/** Said after every change, as the MCP server rows do: skills load when a conversation starts. */
const APPLY_HINT = 'Type / in the prompt to run it.';

interface SkillModalOptions {
	heading: string;
	initial?: Partial<VaultSkillInput>;
	onSave: (input: VaultSkillInput) => Promise<void>;
}

/** Adds, edits, or repairs one skill; laid out like the MCP server modal. */
class SkillModal extends Modal {
	private name: string;
	private description: string;
	private instructions: string;
	private saving = false;

	constructor(app: App, private readonly options: SkillModalOptions) {
		super(app);
		this.name = options.initial?.name ?? '';
		this.description = options.initial?.description ?? '';
		this.instructions = options.initial?.instructions ?? '';
	}

	onOpen(): void {
		const { contentEl } = this;
		this.modalEl.addClass('antidian-skill-modal');
		new Setting(contentEl).setName(this.options.heading).setHeading();

		new Setting(contentEl)
			.setName('Skill name')
			.setDesc('Lowercase letters, numbers, and hyphens. Type /name in the prompt to run it.')
			.addText((text) => {
				text
					.setPlaceholder('weekly-review')
					.setValue(this.name)
					.onChange((value) => {
						this.name = value;
					});
			});

		new Setting(contentEl)
			.setName('Description')
			.setDesc('When the agent should use this skill.')
			.addTextArea((area) => {
				area
					.setPlaceholder('Summarize the week’s notes and open threads')
					.setValue(this.description)
					.onChange((value) => {
						this.description = value;
					});
				area.inputEl.rows = 3;
			});

		const instructions = new Setting(contentEl)
			.setName('Instructions')
			.setDesc(`Markdown, saved to ${AGENT_SKILLS_ROOT}/<name>/SKILL.md.`);
		instructions.settingEl.addClass('antidian-skill-instructions-setting');
		const area = instructions.settingEl.createEl('textarea', {
			cls: 'antidian-skill-instructions',
			attr: {
				rows: '10',
				'aria-label': 'Instructions',
				placeholder: '1. Read the notes from the past 7 days.\n2. Group the highlights by project.',
			},
		});
		area.value = this.instructions;
		area.addEventListener('input', () => {
			this.instructions = area.value;
		});

		new Setting(contentEl)
			.addButton((button) => {
				button.setButtonText('Cancel').onClick(() => {
					if (!this.saving) this.close();
				});
			})
			.addButton((button) => {
				button
					.setButtonText('Save')
					.setCta()
					.onClick(async () => {
						if (this.saving) return;
						this.saving = true;
						button.setDisabled(true);
						try {
							await this.options.onSave({
								name: this.name.trim(),
								description: this.description,
								instructions: this.instructions,
							});
							this.close();
						} catch (err) {
							new Notice(err instanceof Error ? err.message : String(err));
						} finally {
							this.saving = false;
							button.setDisabled(false);
						}
					});
			});
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

export interface SkillSettingRow {
	name: string;
	desc: string;
	render: (setting: Setting) => void;
}

/**
 * The Skills section of the settings tab. Listing is asynchronous, so the
 * last result is kept here and the tab re-renders when it changes.
 */
export class VaultSkillSettings {
	private readonly store: VaultSkillStore;
	private result: VaultSkillListResult | null = null;
	private loadError: string | null = null;
	private loading: Promise<void> | null = null;

	constructor(
		private readonly app: App,
		/** Re-renders the settings tab. */
		private readonly onChanged: () => void,
		/** Tells the prompt bars, so a changed skill can be run at once. */
		private readonly onSkillsChanged: () => void = () => {},
	) {
		this.store = new VaultSkillStore(new ObsidianSkillStorageAdapter(app));
	}

	/** Lists skills again, then re-renders. */
	reload(): Promise<void> {
		this.loading ??= this.store
			.list()
			.then((result) => {
				this.result = result;
				this.loadError = null;
			})
			.catch((err: unknown) => {
				this.result = null;
				this.loadError = err instanceof Error ? err.message : String(err);
			})
			.finally(() => {
				this.loading = null;
				this.onChanged();
				this.onSkillsChanged();
			});
		return this.loading;
	}

	/** Rows for the last listing; the first render starts one. Free of side effects otherwise. */
	rows(): SkillSettingRow[] {
		const rows: SkillSettingRow[] = [
			{
				name: 'Vault skills',
				desc: `Folders in ${AGENT_SKILLS_ROOT}/ with a SKILL.md file. Type / in the prompt to run one. Changes apply at once, in open conversations too.`,
				render: (setting) => this.renderHeader(setting),
			},
		];
		if (this.loadError) {
			rows.push({
				name: 'Could not read skills',
				desc: this.loadError,
				render: (setting) => setting.descEl.addClass('mod-warning'),
			});
			return rows;
		}
		if (!this.result) return rows;
		const { skills, diagnostics } = this.result;
		if (skills.length === 0 && diagnostics.length === 0) {
			rows.push({
				name: 'No vault skills yet',
				desc: 'Click Add skill to teach the agent one of your workflows.',
				render: () => {},
			});
		}
		for (const skill of skills) {
			rows.push({
				name: `/${skill.name}`,
				desc: skill.description,
				render: (setting) => this.renderSkill(setting, skill),
			});
		}
		for (const diagnostic of diagnostics) {
			rows.push({
				name: diagnostic.folderName,
				desc: diagnostic.message,
				render: (setting) => this.renderDiagnostic(setting, diagnostic),
			});
		}
		return rows;
	}

	private renderHeader(setting: Setting): void {
		if (!this.result && !this.loadError) void this.reload();
		void this.app.vault.adapter.exists('.anti-dian/skills').then((legacy) => {
			if (!legacy) return;
			setting.setDesc(
				'Skills in .anti-dian/skills/ are no longer loaded. Move each one to .agents/skills/<name>/SKILL.md.',
			);
		});
		setting.addButton((button) => {
			button
				.setButtonText('Add skill')
				.setCta()
				.onClick(() => {
					new SkillModal(this.app, {
						heading: 'Add skill',
						onSave: async (input) => {
							await this.store.create(input);
							new Notice(`Added skill /${input.name}. ${APPLY_HINT}`);
							await this.reload();
						},
					}).open();
				});
		});
		setting.addExtraButton((button) => {
			button
				.setIcon('refresh-cw')
				.setTooltip('Reload skills')
				.onClick(() => void this.reload());
		});
	}

	private renderSkill(setting: Setting, skill: VaultSkillDocument): void {
		setting.addExtraButton((button) => {
			button
				.setIcon('pencil')
				.setTooltip(`Edit /${skill.name}`)
				.onClick(() => {
					new SkillModal(this.app, {
						heading: 'Edit skill',
						initial: skill,
						onSave: async (input) => {
							await this.store.update(skill.name, skill.revision, input);
							new Notice(`Saved skill /${input.name}. ${APPLY_HINT}`);
							await this.reload();
						},
					}).open();
				});
		});
		setting.addExtraButton((button) => {
			button
				.setIcon('trash')
				.setTooltip(`Delete /${skill.name}`)
				.onClick(() => this.confirmTrash(skill.name, skill.directoryPath, skill.revision));
		});
	}

	private renderDiagnostic(setting: Setting, diagnostic: VaultSkillDiagnostic): void {
		setting.descEl.addClass('mod-warning');
		const draft = diagnostic.repairDraft;
		// Without a draft the folder itself is unsafe or its YAML is invalid: fix it by hand.
		if (!draft) return;
		setting.addButton((button) => {
			button.setButtonText('Repair').onClick(() => {
				new SkillModal(this.app, {
					heading: 'Repair skill',
					initial: draft,
					onSave: async (input) => {
						await this.store.repair(diagnostic.folderName, draft.revision, input);
						new Notice(`Repaired skill /${input.name}. ${APPLY_HINT}`);
						await this.reload();
					},
				}).open();
			});
		});
		setting.addExtraButton((button) => {
			button
				.setIcon('trash')
				.setTooltip(`Delete ${diagnostic.folderName}`)
				.onClick(() =>
					this.confirmTrash(diagnostic.folderName, diagnostic.directoryPath, draft.revision),
				);
		});
	}

	private confirmTrash(folderName: string, directoryPath: string, revision: string): void {
		void confirmAction(this.app, {
			title: `Delete ${folderName}?`,
			message: `Moves ${directoryPath}/ and everything in it to the trash.`,
			cta: 'Delete',
			icon: 'trash-2',
		}).then(async (confirmed) => {
			if (!confirmed) return;
			try {
				await this.store.trash(folderName, revision);
				new Notice(`Moved ${directoryPath}/ to the trash.`);
			} catch (err) {
				new Notice(err instanceof Error ? err.message : String(err));
			}
			await this.reload();
		});
	}
}
