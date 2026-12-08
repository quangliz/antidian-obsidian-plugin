import { App, Modal, Notice, Setting, setIcon, setTooltip } from 'obsidian';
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

class SkillEditorModal extends Modal {
	private nameInput!: HTMLInputElement;
	private descriptionInput!: HTMLTextAreaElement;
	private instructionsArea!: HTMLTextAreaElement;

	constructor(
		app: App,
		private readonly opts: {
			title: string;
			initial?: Partial<VaultSkillInput>;
			onSave: (input: VaultSkillInput) => Promise<void>;
		},
	) {
		super(app);
	}

	onOpen(): void {
		const { contentEl } = this;
		this.setTitle(this.opts.title);
		this.modalEl.addClass('antidian-skill-modal');

		new Setting(contentEl)
			.setName('Skill name')
			.setDesc('Lowercase letters, numbers, and hyphens (used as /name).')
			.addText((text) => {
				this.nameInput = text.inputEl;
				text
					.setPlaceholder('Example: weekly-review')
					.setValue(this.opts.initial?.name ?? '');
			});

		new Setting(contentEl)
			.setName('Description')
			.setDesc('Short summary of when and how the agent should use this skill.')
			.addTextArea((text) => {
				this.descriptionInput = text.inputEl;
				this.descriptionInput.rows = 3;
				this.descriptionInput.setAttribute('aria-label', 'Skill description');
				text
					.setPlaceholder('Summarize completed tasks and open threads for the week')
					.setValue(this.opts.initial?.description ?? '');
			});

		new Setting(contentEl)
			.setName('Instructions')
			.setDesc(`Markdown body written to ${AGENT_SKILLS_ROOT}/<name>/SKILL.md.`);

		this.instructionsArea = contentEl.createEl('textarea', {
			cls: 'antidian-skill-instructions',
			attr: {
				rows: '10',
				'aria-label': 'Skill instructions',
				placeholder: '1. Inspect notes from the past 7 days...\n2. Group highlights...',
			},
		});
		this.instructionsArea.value = this.opts.initial?.instructions ?? '';

		let saving = false;
		new Setting(contentEl)
			.addButton((button) => button.setButtonText('Cancel').onClick(() => {
				if (!saving) this.close();
			}))
			.addButton((button) => button.setButtonText('Save skill').setCta().onClick(async () => {
				if (saving) return;
				saving = true;
				button.setDisabled(true);
				try {
					await this.opts.onSave({
						name: this.nameInput.value.trim(),
						description: this.descriptionInput.value,
						instructions: this.instructionsArea.value,
					});
					this.close();
				} catch (err) {
					new Notice(err instanceof Error ? err.message : String(err));
				} finally {
					saving = false;
					button.setDisabled(false);
				}
			}));
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

export class SkillsSettingsPanel {
	private readonly store: VaultSkillStore;
	private listEl: HTMLElement | null = null;
	private renderSeq = 0;

	constructor(
		private readonly app: App,
		containerEl: HTMLElement,
		private readonly onSkillsChanged?: () => void,
	) {
		this.store = new VaultSkillStore(new ObsidianSkillStorageAdapter(app));
		this.renderShell(containerEl);
		void this.refresh();
	}

	private renderShell(containerEl: HTMLElement): void {
		const wrapper = containerEl.createDiv({ cls: 'antidian-skills-manager' });
		const header = wrapper.createDiv({ cls: 'antidian-skills-header' });
		header.createSpan({
			cls: 'antidian-skills-path',
			text: `${AGENT_SKILLS_ROOT}/`,
		});

		const controls = header.createDiv({ cls: 'antidian-skills-header-actions' });
		const refreshBtn = controls.createEl('button', {
			cls: 'antidian-skills-icon-btn',
			attr: { type: 'button', 'aria-label': 'Refresh skills' },
		});
		setIcon(refreshBtn, 'refresh-cw');
		setTooltip(refreshBtn, 'Refresh skills');
		refreshBtn.onclick = () => void this.refresh();

		const addBtn = controls.createEl('button', {
			cls: 'mod-cta',
			text: 'Add skill',
			attr: { type: 'button' },
		});
		addBtn.onclick = () => {
			new SkillEditorModal(this.app, {
				title: 'New vault skill',
				onSave: async (input) => {
					await this.store.create(input);
					new Notice(`Created skill "/${input.name}". Start a new conversation to load it.`);
					this.onSkillsChanged?.();
					await this.refresh();
				},
			}).open();
		};

		this.listEl = wrapper.createDiv({ cls: 'antidian-skills-list' });
	}

	async refresh(): Promise<void> {
		const list = this.listEl;
		if (!list) return;
		const seq = ++this.renderSeq;
		let result: VaultSkillListResult;
		try {
			result = await this.store.list();
		} catch (err) {
			if (seq !== this.renderSeq || !list.isConnected) return;
			list.empty();
			list.createDiv({
				cls: 'antidian-skills-empty antidian-skills-load-error',
				text: `Could not load vault skills: ${err instanceof Error ? err.message : String(err)}`,
				attr: { role: 'alert' },
			});
			return;
		}
		if (seq !== this.renderSeq || !list.isConnected) return;

		list.empty();
		if (result.skills.length === 0 && result.diagnostics.length === 0) {
			list.createDiv({
				cls: 'antidian-skills-empty',
				text: 'No vault skills yet. Click Add skill to create one.',
			});
			return;
		}

		for (const skill of result.skills) {
			this.renderSkillRow(list, skill);
		}
		for (const diag of result.diagnostics) {
			this.renderDiagnosticRow(list, diag);
		}
	}

	private renderSkillRow(list: HTMLElement, skill: VaultSkillDocument): void {
		const row = list.createDiv({ cls: 'antidian-skill-row' });
		const info = row.createDiv({ cls: 'antidian-skill-info' });
		info.createDiv({ cls: 'antidian-skill-name', text: `/${skill.name}` });
		info.createDiv({ cls: 'antidian-skill-desc', text: skill.description });

		const actions = row.createDiv({ cls: 'antidian-skill-actions' });
		const editBtn = actions.createEl('button', {
			cls: 'antidian-skills-icon-btn',
			attr: { type: 'button', 'aria-label': `Edit ${skill.name}` },
		});
		setIcon(editBtn, 'pencil');
		setTooltip(editBtn, 'Edit skill');
		editBtn.onclick = () => {
			new SkillEditorModal(this.app, {
				title: `Edit /${skill.name}`,
				initial: skill,
				onSave: async (input) => {
					await this.store.update(skill.name, skill.revision, input);
					new Notice(`Saved skill "/${input.name}". Start a new conversation to reload.`);
					this.onSkillsChanged?.();
					await this.refresh();
				},
			}).open();
		};

		const deleteBtn = actions.createEl('button', {
			cls: 'antidian-skills-icon-btn is-danger',
			attr: { type: 'button', 'aria-label': `Delete ${skill.name}` },
		});
		setIcon(deleteBtn, 'trash-2');
		setTooltip(deleteBtn, 'Delete skill');
		deleteBtn.onclick = () => {
			void confirmAction(this.app, {
				title: `Delete skill "/${skill.name}"?`,
				message: `Moves ${skill.directoryPath} to trash.`,
				cta: 'Delete skill',
			}).then(async (ok) => {
				if (!ok) return;
				try {
					await this.store.trash(skill.name, skill.revision);
					new Notice(`Deleted skill "/${skill.name}".`);
					this.onSkillsChanged?.();
					await this.refresh();
				} catch (err) {
					new Notice(err instanceof Error ? err.message : String(err));
				}
			});
		};
	}

	private renderDiagnosticRow(list: HTMLElement, diag: VaultSkillDiagnostic): void {
		const row = list.createDiv({ cls: 'antidian-skill-row is-diagnostic' });
		const info = row.createDiv({ cls: 'antidian-skill-info' });
		info.createDiv({ cls: 'antidian-skill-name', text: diag.folderName });
		info.createDiv({ cls: 'antidian-skill-desc is-error', text: diag.message });

		const draft = diag.repairDraft;
		if (!draft) return;
		const actions = row.createDiv({ cls: 'antidian-skill-actions' });
		const repairBtn = actions.createEl('button', {
			cls: 'antidian-skills-repair-btn',
			text: 'Repair',
			attr: { type: 'button' },
		});
		repairBtn.onclick = () => {
			new SkillEditorModal(this.app, {
				title: `Repair ${diag.folderName}`,
				initial: draft,
				onSave: async (input) => {
					await this.store.repair(diag.folderName, draft.revision, input);
					new Notice(`Repaired skill "/${input.name}".`);
					this.onSkillsChanged?.();
					await this.refresh();
				},
			}).open();
		};

		const deleteBtn = actions.createEl('button', {
			cls: 'antidian-skills-icon-btn is-danger',
			attr: { type: 'button', 'aria-label': `Delete ${diag.folderName}` },
		});
		setIcon(deleteBtn, 'trash-2');
		setTooltip(deleteBtn, 'Delete broken skill');
		deleteBtn.onclick = () => {
			void confirmAction(this.app, {
				title: `Delete "${diag.folderName}"?`,
				message: `Moves ${diag.directoryPath} to trash.`,
				cta: 'Delete',
			}).then(async (ok) => {
				if (!ok) return;
				try {
					await this.store.trash(diag.folderName, draft.revision);
					this.onSkillsChanged?.();
					await this.refresh();
				} catch (err) {
					new Notice(err instanceof Error ? err.message : String(err));
				}
			});
		};
	}
}
