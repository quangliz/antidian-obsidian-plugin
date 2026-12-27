import { Notice, Plugin, TFile, WorkspaceLeaf } from 'obsidian';
import {
	DEFAULT_SETTINGS,
	AntidianSettings,
	AntidianSettingTab,
} from './settings';
import {
	ANTIDIAN_VIEW_TYPE,
	AntidianView,
} from './obsidian/views/antidian-view';
import type { SelectionSnippet } from './obsidian/views/prompt-bar-view';
import { ObsidianWorkspaceAdapter } from './obsidian/adapters/workspace';
import { ObsidianVaultAdapter } from './obsidian/adapters/vault';
import { ObsidianIgnoreFile } from './obsidian/adapters/ignore-file';
import { isCompanionMcpServerRunning } from './core/types/companion-mcp';
import { discoverCompanionMcpServers } from './obsidian/adapters/companion-mcp';
import type { AntigravityProvider } from './core/models/antigravity-provider';
import {
	ChangeSetValidator,
	ChangeSetDiffGenerator,
	ChangeSetApplicator,
	ChangeHistory,
	FileQueue,
} from './core/transactions';
import { ObsidianChangeHistoryStorage } from './obsidian/adapters/change-history';
import { ObsidianSavedTurnStore } from './obsidian/adapters/saved-turn-store';
import { ObsidianConversationIndexStore } from './obsidian/adapters/conversation-index-store';
import {
	CONVERSATION_INDEX_KEYS,
	pruneDeletedSessions,
	readLegacyConversationIndex,
} from './core/sessions/conversation-index';
import { agySessionDataExists } from './core/sessions/transcript';
import type { ToolRegistry } from './core/tools';
import { createReadOnlyToolRegistry } from './core/tools/vault-registry';
import { AgyConversationReader } from './core/sessions/conversation-reader';
import type { ConversationReader } from './core/types/sessions';
import { ConversationRuntime } from './core/conversation-runtime';
import { CHART_FENCE } from './core/charts/spec';
import { BUNDLED_SKILLS } from './core/skills/bundled';
import { renderChartBlock } from './obsidian/chart-block';
import { type Agent, DEFAULT_AGENT_SYSTEM_PROMPT } from './core/agent';
import { registerCommands } from './obsidian/commands';
import { SlashCommandRegistry } from './obsidian/commands/slash-commands';
import { SkillCommandCatalog } from './obsidian/skill-catalog';
import { InlineDiffController } from './obsidian/editor/inline-diff';
import { getSelectionHighlightExtension } from './obsidian/editor/selection-highlight';
import { InlineEditController } from './obsidian/editor/inline-edit';
import { InlineEditService } from './core/inline-edit/service';
import type { SideChatService } from './core/side-chat/service';
import { loadLegacySettings } from './obsidian/legacy-settings';
import { ANTIDIAN_HOVER_SOURCE } from './obsidian/views/note-link';
import { askWebAddress } from './obsidian/views/ask-web-address';
import { registerUntrustedMarkdown } from './obsidian/views/untrusted-markdown';
import { ANTIDIAN_ICON, registerAntidianIcon } from './obsidian/icon';
import { createWorkspaceTrustGuard } from './obsidian/workspace-trust';
import { CliPathChoice, takeVaultCliPath, withVaultCliPath } from './obsidian/cli-path';
import { confirmAction } from './obsidian/views/confirm-action';
import { createAntidianApi, type AntidianApi } from './obsidian/api';
import { renderPromptButton } from './obsidian/prompt-button';
import { ObsidianNoteTemplateService } from './obsidian/adapters/note-templates';

export default class AntidianPlugin extends Plugin {
	settings!: AntidianSettings;
	/** This device's own choice of CLI, and the one the vault's `data.json` names, if any. */
	private cliPathChoice!: CliPathChoice;
	private vaultCliPath = '';
	workspaceAdapter!: ObsidianWorkspaceAdapter;
	/** The files `.antidianignore` keeps from the agent. */
	ignoreFile!: ObsidianIgnoreFile;
	vaultAdapter!: ObsidianVaultAdapter;
	validator!: ChangeSetValidator;
	diffGenerator!: ChangeSetDiffGenerator;
	applicator!: ChangeSetApplicator;
	private readonly fileQueue = new FileQueue();
	/** Each conversation's turn timings, for traces reopened later. */
	savedTurns!: ObsidianSavedTurnStore;
	/** Custom titles, forks, side threads, pinned and deleted conversations. */
	conversations!: ObsidianConversationIndexStore;
	inlineDiffController!: InlineDiffController;
	inlineEditService!: InlineEditService;
	inlineEditController!: InlineEditController;
	/** Slash commands and skills to offer: `agy`'s list with the vault's skills as they are now. */
	skillCommands!: SkillCommandCatalog;
	/** For other plugins: `app.plugins.plugins.antidian.api` (see `src/obsidian/api.ts`). */
	api!: AntidianApi;
	/**
	 * The first conversation tab's runtime, started with the plugin. It also
	 * answers account questions (sign-in, models, quota, slash commands) for
	 * every tab.
	 */
	primaryRuntime!: ConversationRuntime;
	/** Runtimes of the other open conversation tabs. */
	private readonly tabRuntimes = new Set<ConversationRuntime>();
	private primaryOwner: AntidianView | null = null;
	/** The conversation tab used last, which commands and the API act on. */
	private lastActiveView: AntidianView | null = null;
	private readOnlyTools!: ToolRegistry;
	private conversationReader!: ConversationReader;
	private noteTemplates!: ObsidianNoteTemplateService;
	private trustGuard!: () => Promise<void>;

	/** The backend for account-wide state; a tab's own session is on its runtime. */
	get antigravityProvider(): AntigravityProvider {
		return this.primaryRuntime.provider;
	}

	get agent(): Agent {
		return this.primaryRuntime.agent;
	}

	get sideChatService(): SideChatService {
		return this.primaryRuntime.sideChat;
	}

	async onload(): Promise<void> {
		await this.loadSettings();

		this.ignoreFile = new ObsidianIgnoreFile(this.app, () => this.workspaceAdapter?.refresh());
		await this.ignoreFile.refresh();
		this.registerDomEvent(window, 'focus', () => void this.ignoreFile.refresh());
		this.registerEvent(this.app.vault.on('rename', (file, oldPath) => this.ignoreFile.renamed(file, oldPath)));
		this.workspaceAdapter = new ObsidianWorkspaceAdapter(this.app, {
			includeOpenTabs: () => this.settings.includeOpenTabs === true,
			ignored: this.ignoreFile,
		});
		this.vaultAdapter = new ObsidianVaultAdapter(this.app, this.ignoreFile);
		this.validator = new ChangeSetValidator(this.vaultAdapter);
		this.diffGenerator = new ChangeSetDiffGenerator(this.vaultAdapter);
		const pluginDir =
			this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`;
		const changeHistory = new ChangeHistory(
			new ObsidianChangeHistoryStorage(this.app, `${pluginDir}/change-history.json`),
		);
		void changeHistory.load();
		this.savedTurns = new ObsidianSavedTurnStore(this.app, `${pluginDir}/sessions`);
		this.conversations = new ObsidianConversationIndexStore(this.app, `${pluginDir}/sessions/index.json`);
		await this.loadConversationIndex();
		this.applicator = new ChangeSetApplicator(
			this.vaultAdapter,
			this.validator,
			changeHistory,
			this.fileQueue,
		);

		this.noteTemplates = new ObsidianNoteTemplateService(this.app, this.ignoreFile);
		this.conversationReader = new AgyConversationReader(() => this.conversations.data);
		this.readOnlyTools = createReadOnlyToolRegistry({
			vault: this.vaultAdapter,
			templates: this.noteTemplates,
			beforeToolCall: () => this.ignoreFile.refresh(),
		});
		this.trustGuard = createWorkspaceTrustGuard(this.app);
		this.primaryRuntime = this.createRuntime();

		this.inlineDiffController = new InlineDiffController(this.app);
		this.registerEditorExtension(
			this.inlineDiffController.getEditorExtension(),
		);
		this.registerEditorExtension(getSelectionHighlightExtension());

		this.inlineEditService = new InlineEditService({
			cliPath: this.settings.cliPath,
			caCertificates: this.settings.caCertificates,
			cwd: this.vaultBasePath(),
			model: this.settings.model || undefined,
			thoughtLevel: this.settings.thoughtLevel,
			readOnlyTools: this.readOnlyTools,
			askWebAddress: askWebAddress(this.app),
			guardWorkspace: this.trustGuard,
			bundledSkills: BUNDLED_SKILLS,
		});
		this.inlineEditController = new InlineEditController({
			app: this.app,
			service: this.inlineEditService,
			ignored: this.ignoreFile,
			getModelLabel: () => {
				const cfg = this.antigravityProvider.getModelConfig();
				const currentVal = this.settings.model || cfg?.model.current || '';
				const matched = cfg?.model.options.find((o) => o.value === currentVal);
				return {
					name: matched?.name || currentVal || 'Default',
					effort: this.settings.thoughtLevel || cfg?.thoughtLevel?.current,
				};
			},
			getPermissionMode: () => this.settings.permissionMode ?? 'ask',
		});
		this.registerEditorExtension(
			this.inlineEditController.getEditorExtension(),
		);

		registerAntidianIcon();
		this.registerView(
			ANTIDIAN_VIEW_TYPE,
			(leaf: WorkspaceLeaf) => new AntidianView(leaf, this),
		);
		this.registerHoverLinkSource(ANTIDIAN_HOVER_SOURCE, {
			display: 'Antidian',
			defaultMod: true,
		});

		this.addRibbonIcon(ANTIDIAN_ICON, `Open ${this.manifest.name}`, () => {
			void this.activateView();
		});
		// Restored tabs come in unloaded, also after the first one opened.
		this.app.workspace.onLayoutReady(() => {
			this.loadRestoredTabs();
			void this.confirmVaultCliPath();
		});
		this.registerEvent(this.app.workspace.on('layout-change', () => this.loadRestoredTabs()));
		this.registerEvent(
			this.app.workspace.on('active-leaf-change', (leaf) => {
				if (leaf?.view instanceof AntidianView) this.lastActiveView = leaf.view;
			}),
		);

		registerCommands(this);
		this.api = createAntidianApi(this);
		registerUntrustedMarkdown(this);
		this.registerMarkdownCodeBlockProcessor('antidian', (source, el) =>
			renderPromptButton(source, el, this.api),
		);
		// Charts the agent writes, drawn in its answers and in notes.
		this.registerMarkdownCodeBlockProcessor(CHART_FENCE, (source, el, ctx) =>
			renderChartBlock(this.app, source, el, ctx),
		);

		// One "Run /name" command per slash command or skill, known from the cache before a session starts.
		const slashCommands = new SlashCommandRegistry(this);
		this.skillCommands = new SkillCommandCatalog(
			this.app,
			() => this.antigravityProvider.getAvailableCommands(),
			BUNDLED_SKILLS.map((skill) => skill.name),
		);
		slashCommands.sync(this.skillCommands.commands());
		this.register(this.skillCommands.onChange(() => slashCommands.sync(this.skillCommands.commands())));
		this.register(this.antigravityProvider.onCommandsChange(() => this.skillCommands.notify()));
		void this.skillCommands.refresh();

		this.addSettingTab(new AntidianSettingTab(this.app, this));
		// No backend starts here: a conversation tab connects once it is shown
		// (see AntidianView.whenShown), so a vault where Antidian goes
		// unused never runs `agy`.
	}

	onunload(): void {
		this.inlineDiffController?.clearAll();
		this.inlineEditController?.dismiss(false);
		this.workspaceAdapter?.destroy();
		void this.primaryRuntime?.destroy();
		for (const runtime of this.tabRuntimes) void runtime.destroy();
		this.tabRuntimes.clear();
		void this.inlineEditService?.destroy();
	}

	private vaultBasePath(): string | undefined {
		return (this.app.vault.adapter as { basePath?: string }).basePath;
	}

	private createRuntime(): ConversationRuntime {
		const backend = {
			cliPath: this.settings.cliPath,
			caCertificates: this.settings.caCertificates,
			cwd: this.vaultBasePath(),
			model: this.settings.model || undefined,
			thoughtLevel: this.settings.thoughtLevel,
			guardWorkspace: this.trustGuard,
			bundledSkills: BUNDLED_SKILLS,
		};
		return new ConversationRuntime({
			vault: this.vaultAdapter,
			templates: this.noteTemplates,
			conversations: this.conversationReader,
			beforeToolCall: () => this.ignoreFile.refresh(),
			validator: this.validator,
			diffGenerator: this.diffGenerator,
			applicator: this.applicator,
			fileQueue: this.fileQueue,
			readOnlyTools: this.readOnlyTools,
			sideChatOptions: { ...backend, askWebAddress: askWebAddress(this.app) },
			providerOptions: {
				...backend,
				systemPrompt: DEFAULT_AGENT_SYSTEM_PROMPT,
				getCompanionMcpServers: () => {
					const disabled = new Set(this.settings.disabledCompanionMcps ?? []);
					return discoverCompanionMcpServers(this.app).filter(
						(server) => isCompanionMcpServerRunning(server) && !disabled.has(server.pluginId),
					);
				},
				initialCache: this.settings.cachedMetadata,
				onCacheUpdate: (cache) => {
					this.settings.cachedMetadata = cache;
					void this.writeSettings();
				},
			},
		});
	}

	/**
	 * The runtime a newly opened conversation tab runs on: the primary one while
	 * no other tab uses it, else a new one with its own `agy` process.
	 */
	claimRuntime(view: AntidianView): ConversationRuntime {
		if (!this.primaryOwner) {
			this.primaryOwner = view;
			return this.primaryRuntime;
		}
		const runtime = this.createRuntime();
		this.tabRuntimes.add(runtime);
		return runtime;
	}

	/** Called when a tab closes: stops its runtime, or frees the primary one for the next tab. */
	releaseRuntime(view: AntidianView, runtime: ConversationRuntime): void {
		if (this.lastActiveView === view) this.lastActiveView = null;
		if (runtime === this.primaryRuntime) {
			if (this.primaryOwner === view) this.primaryOwner = null;
			// The next tab starts its own conversation, not this one's.
			void runtime.agent.resetSession();
		} else {
			this.tabRuntimes.delete(runtime);
			void runtime.destroy();
		}
		this.notifyTabsChanged();
	}

	/**
	 * Loads conversation tabs Obsidian restored without showing them, so every
	 * tab's list has them all. They start no backend until used.
	 */
	loadRestoredTabs(): void {
		for (const leaf of this.app.workspace.getLeavesOfType(ANTIDIAN_VIEW_TYPE)) {
			if (leaf.isDeferred) void leaf.loadIfDeferred();
		}
	}

	/** Open conversation tabs, in workspace order. */
	listViews(): AntidianView[] {
		return this.app.workspace
			.getLeavesOfType(ANTIDIAN_VIEW_TYPE)
			.map((leaf) => leaf.view)
			.filter((view): view is AntidianView => view instanceof AntidianView);
	}

	/** Redraws every tab's list of conversation tabs (titles, what they need) and conversation column. */
	notifyTabsChanged(): void {
		for (const view of this.listViews()) view.refreshTabs();
	}

	/** Turns the conversation column on or off in every tab, so it stays when going from one to another. */
	setSessionColumn(on: boolean): void {
		this.settings.sessionColumn = on || undefined;
		void this.saveSettings();
		for (const view of this.listViews()) view.updateSessionColumn();
	}

	/** The conversation tab used last (or the first one), without opening one. */
	findView(): AntidianView | null {
		const views = this.listViews();
		if (this.lastActiveView && views.includes(this.lastActiveView)) return this.lastActiveView;
		return views[0] ?? null;
	}

	/** The tab already showing `sessionId`, if any. */
	findViewWithSession(sessionId: string, except?: AntidianView): AntidianView | null {
		return (
			this.listViews().find(
				(view) => view !== except && view.getSessionId() === sessionId,
			) ?? null
		);
	}

	/**
	 * Opens a new conversation tab next to `from` (in its sidebar, tab group,
	 * or window), or in the right sidebar.
	 */
	async openConversationTab(from?: AntidianView | null): Promise<AntidianView | null> {
		const { workspace } = this.app;
		const anchor = from ?? this.findView();
		let leaf: WorkspaceLeaf | null = null;
		const parent = anchor?.leaf.parent;
		if (anchor && parent) {
			// A tab group is not typed as having children, but has them.
			const index = (parent as unknown as { children: unknown[] }).children.indexOf(anchor.leaf);
			leaf = workspace.createLeafInParent(parent, index + 1);
		} else {
			leaf = workspace.getRightLeaf(false);
		}
		if (!leaf) return null;
		await leaf.setViewState({ type: ANTIDIAN_VIEW_TYPE, active: true });
		await workspace.revealLeaf(leaf);
		const view = leaf.view instanceof AntidianView ? leaf.view : null;
		if (view) {
			this.lastActiveView = view;
			view.focusPrompt();
		}
		return view;
	}

	/** Shows a conversation tab and makes it the one commands act on. */
	async revealView(view: AntidianView): Promise<void> {
		this.lastActiveView = view;
		await this.app.workspace.revealLeaf(view.leaf);
		view.focusPrompt();
	}

	async activateView(options?: { focusPrompt?: boolean }): Promise<AntidianView | null> {
		const { workspace } = this.app;
		// A tab restored with the workspace stays unloaded until shown.
		let leaf = this.findView()?.leaf ?? workspace.getLeavesOfType(ANTIDIAN_VIEW_TYPE)[0];

		if (!leaf) {
			const rightLeaf = workspace.getRightLeaf(false);
			if (rightLeaf) {
				await rightLeaf.setViewState({
					type: ANTIDIAN_VIEW_TYPE,
					active: true,
				});
				leaf = rightLeaf;
			}
		}

		if (leaf) {
			await workspace.revealLeaf(leaf);
			await leaf.loadIfDeferred();
			const view = leaf.view instanceof AntidianView ? leaf.view : null;
			if (options?.focusPrompt !== false) {
				view?.focusPrompt();
			}
			return view;
		}
		return null;
	}

	/** Sends `/name` in the sidebar, with an editor selection as its input. */
	async runSlashCommand(name: string, selection?: SelectionSnippet): Promise<void> {
		if (this.ignoreFile.refuses(selection?.filePath)) return;
		const view = await this.activateView();
		await view?.runSlashCommand(name, selection);
	}

	async addSelectionToChat(snippet: SelectionSnippet): Promise<void> {
		if (this.ignoreFile.refuses(snippet.filePath)) return;
		const view = await this.activateView();
		view?.addSelectionToPrompt(snippet);
	}

	async addFilesToChat(files: TFile[]): Promise<void> {
		const view = await this.activateView();
		await view?.addFilesToPrompt(files);
	}

	async loadSettings(): Promise<void> {
		const stored = (await this.loadData()) as Partial<AntidianSettings> | null;
		const legacy = stored ? null : await loadLegacySettings(this.app);
		const { settings, vaultCliPath } = takeVaultCliPath<Partial<AntidianSettings>>(stored ?? legacy);
		this.vaultCliPath = vaultCliPath;
		this.cliPathChoice = new CliPathChoice(this.vaultBasePath() ?? '', window.localStorage);
		this.settings = Object.assign({}, DEFAULT_SETTINGS, settings, { cliPath: this.cliPathChoice.load() ?? '' });
		if (legacy) await this.writeSettings();
		this.applyRuntimeSettings();
	}

	/** Writes the settings to the vault, all but this device's CLI path. */
	private async writeSettings(): Promise<void> {
		await this.saveData(withVaultCliPath(this.settings, this.vaultCliPath));
	}

	/** Uses `cliPath` on this device ('' for Antidian's own copy). */
	async setCliPath(cliPath: string): Promise<void> {
		this.cliPathChoice.save(cliPath);
		this.settings.cliPath = cliPath;
		await this.saveSettings();
	}

	/** Asks, once per device, before running the CLI that the vault's settings name. */
	private async confirmVaultCliPath(): Promise<void> {
		const { vaultCliPath } = this;
		if (!vaultCliPath || this.cliPathChoice.load() !== null) return;
		const confirmed = await confirmAction(this.app, {
			title: 'Run the program this vault names?',
			message:
				'The settings in this vault name the program below as the Antigravity CLI. It would run with full access to your computer whenever you use Antidian. Use it only if you set it yourself.',
			details: [vaultCliPath],
			cta: 'Use this program',
			tone: 'warning',
		});
		// Chosen in the settings meanwhile.
		if (this.cliPathChoice.load() !== null) return;
		await this.setCliPath(confirmed ? vaultCliPath : '');
		if (confirmed) for (const view of this.listViews()) view.reconnect();
		else new Notice('Antidian uses its own copy of the Antigravity CLI. You can choose another in Settings → Antidian.');
	}

	/**
	 * Loads the conversation index, moving the fields older versions kept in
	 * `data.json` into it. They leave `data.json` only once the index is saved.
	 */
	private async loadConversationIndex(): Promise<void> {
		const raw = this.settings as unknown as Record<string, unknown>;
		const legacy = readLegacyConversationIndex(raw);
		await this.conversations.load(legacy);
		const deleted = this.conversations.data.deletedSessions;
		const kept = pruneDeletedSessions(deleted, (id) => agySessionDataExists(id));
		const pruned = (kept?.length ?? 0) !== (deleted?.length ?? 0);
		if (pruned) this.conversations.data.deletedSessions = kept;
		if (!legacy && !pruned) return;
		try {
			await this.conversations.save();
		} catch (err) {
			console.error('Antidian: could not save the conversation index', err);
			return;
		}
		if (legacy) {
			for (const key of CONVERSATION_INDEX_KEYS) delete raw[key];
			await this.writeSettings();
		}
	}

	async saveSettings(): Promise<void> {
		this.inlineEditController?.refreshPermissionMode();
		await this.writeSettings();
		this.applyRuntimeSettings();
	}

	private applyRuntimeSettings(): void {
		const backend = {
			cliPath: this.settings.cliPath,
			caCertificates: this.settings.caCertificates,
			model: this.settings.model,
			thoughtLevel: this.settings.thoughtLevel,
		};
		this.primaryRuntime?.applySettings(backend);
		for (const runtime of this.tabRuntimes) runtime.applySettings(backend);
		if (this.inlineEditService) {
			this.inlineEditService.setCliPath(this.settings.cliPath);
			this.inlineEditService.setCaCertificates(this.settings.caCertificates);
			this.inlineEditService.setModel(this.settings.model || undefined);
			this.inlineEditService.setThoughtLevel(this.settings.thoughtLevel);
		}
	}
}
