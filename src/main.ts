import { Plugin, TFile, WorkspaceLeaf } from 'obsidian';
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
import { discoverCompanionMcpServers } from './obsidian/adapters/companion-mcp';
import { AntigravityProvider } from './core/models/antigravity-provider';
import { McpToolServer } from './core/models/mcp-tool-server';
import {
	ChangeStagingManager,
	ChangeSetValidator,
	ChangeSetDiffGenerator,
	ChangeSetApplicator,
	StagedVaultOverlay,
	MutationGate,
	ChangeHistory,
} from './core/transactions';
import { ObsidianChangeHistoryStorage } from './obsidian/adapters/change-history';
import { ContextCompiler } from './core/context/compiler';
import {
	ToolRegistry,
	createGetVaultOverviewTool,
	createListNotesTool,
	createGetNoteOutlineTool,
	createInspectLinksTool,
	createSearchNotesTool,
	createReadNoteTool,
	createCreateNoteTool,
	createEditNoteTool,
	createPatchNoteTool,
	createReplaceBlockTool,
	createAppendNoteTool,
	createUpdateFrontmatterTool,
	createMoveNoteTool,
	createDeleteNoteTool,
	createUpdateFocusTool,
} from './core/tools';
import { Agent, DEFAULT_AGENT_SYSTEM_PROMPT } from './core/agent';
import { registerCommands } from './obsidian/commands';
import { SlashCommandRegistry } from './obsidian/commands/slash-commands';
import { InlineDiffController } from './obsidian/editor/inline-diff';
import { InlineEditController } from './obsidian/editor/inline-edit';
import { getSelectionHighlightExtension } from './obsidian/editor/selection-highlight';
import { InlineEditService } from './core/inline-edit/service';
import { resolveHostMappedValue } from './core/models/host-settings';
import { SessionTitleService } from './core/sessions/title-service';
import { ZenModeController } from './obsidian/views/zen-mode';
import { loadLegacySettings } from './obsidian/legacy-settings';
import { ANTIDIAN_HOVER_SOURCE } from './obsidian/views/note-link';
import { ANTIDIAN_ICON, registerAntidianIcon } from './obsidian/icon';

export default class AntidianPlugin extends Plugin {
	settings!: AntidianSettings;
	workspaceAdapter!: ObsidianWorkspaceAdapter;
	vaultAdapter!: ObsidianVaultAdapter;
	stagingManager!: ChangeStagingManager;
	vaultOverlay!: StagedVaultOverlay;
	contextCompiler!: ContextCompiler;
	validator!: ChangeSetValidator;
	diffGenerator!: ChangeSetDiffGenerator;
	applicator!: ChangeSetApplicator;
	mcpToolServer!: McpToolServer;
	antigravityProvider!: AntigravityProvider;
	inlineDiffController!: InlineDiffController;
	inlineEditService!: InlineEditService;
	inlineEditController!: InlineEditController;
	sessionTitleService!: SessionTitleService;
	zenModeController!: ZenModeController;
	toolRegistry!: ToolRegistry;
	agent!: Agent;

	async onload(): Promise<void> {
		await this.loadSettings();

		this.workspaceAdapter = new ObsidianWorkspaceAdapter(this.app, {
			includeOpenTabs: () => this.settings.includeOpenTabs === true,
		});
		this.vaultAdapter = new ObsidianVaultAdapter(this.app);
		this.stagingManager = new ChangeStagingManager();
		this.vaultOverlay = new StagedVaultOverlay(
			this.vaultAdapter,
			this.stagingManager,
		);
		this.contextCompiler = new ContextCompiler({
			vaultService: this.vaultAdapter,
		});
		this.validator = new ChangeSetValidator(this.vaultAdapter);
		this.diffGenerator = new ChangeSetDiffGenerator(this.vaultAdapter);
		const pluginDir =
			this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`;
		const changeHistory = new ChangeHistory(
			new ObsidianChangeHistoryStorage(this.app, `${pluginDir}/change-history.json`),
		);
		void changeHistory.load();
		this.applicator = new ChangeSetApplicator(
			this.vaultAdapter,
			this.validator,
			changeHistory,
		);

		this.toolRegistry = new ToolRegistry();
		this.toolRegistry.register(createGetVaultOverviewTool(this.vaultAdapter));
		this.toolRegistry.register(createListNotesTool(this.vaultAdapter));
		this.toolRegistry.register(
			createGetNoteOutlineTool(this.vaultAdapter, this.vaultOverlay),
		);
		this.toolRegistry.register(createInspectLinksTool(this.vaultAdapter));
		this.toolRegistry.register(createSearchNotesTool(this.vaultAdapter));
		this.toolRegistry.register(
			createReadNoteTool(this.vaultAdapter, this.vaultOverlay),
		);
		this.toolRegistry.register(createCreateNoteTool(this.stagingManager));
		this.toolRegistry.register(createPatchNoteTool(this.stagingManager));
		this.toolRegistry.register(createReplaceBlockTool(this.stagingManager));
		this.toolRegistry.register(createAppendNoteTool(this.stagingManager));
		this.toolRegistry.register(
			createUpdateFrontmatterTool(this.stagingManager),
		);
		this.toolRegistry.register(createEditNoteTool(this.stagingManager));
		this.toolRegistry.register(createMoveNoteTool(this.stagingManager));
		this.toolRegistry.register(createDeleteNoteTool(this.stagingManager));
		this.toolRegistry.register(createUpdateFocusTool());

		this.mcpToolServer = new McpToolServer(this.toolRegistry);

		const vaultBasePath = (
			this.app.vault.adapter as { basePath?: string }
		).basePath;

		const effectiveCliPath = this.getEffectiveCliPath();
		const effectiveCaCertificates = this.getEffectiveCaCertificates();

		this.antigravityProvider = new AntigravityProvider({
			cliPath: effectiveCliPath,
			caCertificates: effectiveCaCertificates,
			cwd: vaultBasePath,
			model: this.settings.model || undefined,
			thoughtLevel: this.settings.thoughtLevel,
			systemPrompt: DEFAULT_AGENT_SYSTEM_PROMPT,
			mcpToolServer: this.mcpToolServer,
			getCompanionMcpServers: () => {
				const disabled = new Set(this.settings.disabledCompanionMcps ?? []);
				return discoverCompanionMcpServers(this.app).filter(
					(server) => !disabled.has(server.pluginId),
				);
			},
			initialCache: this.settings.cachedMetadata,
			onCacheUpdate: (cache) => {
				this.settings.cachedMetadata = cache;
				void this.saveData(this.settings);
			},
		});

		this.inlineDiffController = new InlineDiffController(this.app);
		this.registerEditorExtension(
			this.inlineDiffController.getEditorExtension(),
		);

		const readOnlyTools = new ToolRegistry();
		readOnlyTools.register(createGetVaultOverviewTool(this.vaultAdapter));
		readOnlyTools.register(createListNotesTool(this.vaultAdapter));
		readOnlyTools.register(createGetNoteOutlineTool(this.vaultAdapter));
		readOnlyTools.register(createInspectLinksTool(this.vaultAdapter));
		readOnlyTools.register(createSearchNotesTool(this.vaultAdapter));
		readOnlyTools.register(createReadNoteTool(this.vaultAdapter));

		this.inlineEditService = new InlineEditService({
			cliPath: effectiveCliPath,
			caCertificates: effectiveCaCertificates,
			cwd: vaultBasePath,
			model: this.settings.model || undefined,
			thoughtLevel: this.settings.thoughtLevel,
			readOnlyTools,
		});
		this.sessionTitleService = new SessionTitleService({
			cliPath: effectiveCliPath,
			caCertificates: effectiveCaCertificates,
			cwd: vaultBasePath,
			model: this.settings.model || undefined,
		});
		this.inlineEditController = new InlineEditController({
			app: this.app,
			service: this.inlineEditService,
			getAvailableCommands: () => this.antigravityProvider.getAvailableCommands(),
			getModelLabel: () => {
				const cfg = this.antigravityProvider.getModelConfig();
				const currentVal = this.settings.model || cfg?.model.current || '';
				const matched = cfg?.model.options.find((o) => o.value === currentVal);
				return {
					name: matched?.name || currentVal || 'Default',
					effort: this.settings.thoughtLevel || cfg?.thoughtLevel?.current,
				};
			},
		});
		this.registerEditorExtension(
			this.inlineEditController.getEditorExtension(),
		);
		this.registerEditorExtension(getSelectionHighlightExtension());

		this.agent = new Agent({
			provider: this.antigravityProvider,
			tools: this.toolRegistry,
			stagingManager: this.stagingManager,
			mutationGate: new MutationGate({
				staging: this.stagingManager,
				validator: this.validator,
				diffGenerator: this.diffGenerator,
				applicator: this.applicator,
				vault: this.vaultAdapter,
			}),
			contextCompiler: this.contextCompiler,
		});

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

		registerCommands(this);

		// One "Run /name" command per slash command or skill, known from the cache before a session starts.
		const slashCommands = new SlashCommandRegistry(this);
		slashCommands.sync(this.antigravityProvider.getAvailableCommands());
		this.register(
			this.antigravityProvider.onCommandsChange((commands) => slashCommands.sync(commands)),
		);

		this.addSettingTab(new AntidianSettingTab(this.app, this));

		this.zenModeController = new ZenModeController({
			app: this.app,
			viewType: ANTIDIAN_VIEW_TYPE,
			isEnabled: () => this.settings.enableZenMode ?? true,
			getPosition: () => this.settings.zenModePosition ?? null,
			savePosition: (pos) => {
				this.settings.zenModePosition = pos;
				void this.saveData(this.settings);
			},
		});
		this.zenModeController.start();

		this.antigravityProvider.warmup();
	}

	onunload(): void {
		this.zenModeController?.dispose();
		this.inlineDiffController?.clearAll();
		this.inlineEditController?.dismiss(false);
		this.workspaceAdapter?.destroy();
		void this.sessionTitleService?.destroy();
		void this.inlineEditService?.destroy();
		void this.antigravityProvider?.destroy();
	}

	getEffectiveCliPath(): string | undefined {
		const resolved = resolveHostMappedValue(
			this.settings?.cliPathsByHost,
			this.settings?.cliPath,
		);
		return resolved || undefined;
	}

	getEffectiveCaCertificates(): string | undefined {
		const resolved = resolveHostMappedValue(
			this.settings?.caCertificatesByHost,
			this.settings?.caCertificates,
		);
		return resolved || undefined;
	}

	/** The open sidebar view, without opening one. */
	findView(): AntidianView | null {
		const view = this.app.workspace.getLeavesOfType(ANTIDIAN_VIEW_TYPE)[0]?.view;
		return view instanceof AntidianView ? view : null;
	}

	async activateView(options?: { focusPrompt?: boolean }): Promise<AntidianView | null> {
		const { workspace } = this.app;
		let leaf = workspace.getLeavesOfType(ANTIDIAN_VIEW_TYPE)[0];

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
			const view = leaf.view instanceof AntidianView ? leaf.view : null;
			if (options?.focusPrompt !== false) {
				view?.focusPrompt();
			}
			return view;
		}
		return null;
	}

	private findZenActiveView(): AntidianView | null {
		const source = this.zenModeController?.getActiveSource();
		return source instanceof AntidianView ? source : null;
	}

	private async resolveTargetView(): Promise<AntidianView | null> {
		return this.findZenActiveView() ?? (await this.activateView());
	}

	/** Sends `/name` in the sidebar, with an editor selection as its input. */
	async runSlashCommand(name: string, selection?: SelectionSnippet): Promise<void> {
		const view = await this.resolveTargetView();
		await view?.runSlashCommand(name, selection);
	}

	async addSelectionToChat(snippet: SelectionSnippet): Promise<void> {
		const view = await this.resolveTargetView();
		view?.addSelectionToPrompt(snippet);
		view?.focusPrompt();
	}

	async addFilesToChat(files: TFile[]): Promise<void> {
		const view = await this.resolveTargetView();
		await view?.addFilesToPrompt(files);
		view?.focusPrompt();
	}

	async loadSettings(): Promise<void> {
		const stored = (await this.loadData()) as Partial<AntidianSettings> | null;
		const legacy = stored ? null : await loadLegacySettings(this.app);
		this.settings = Object.assign({}, DEFAULT_SETTINGS, stored ?? legacy);
		if (legacy) await this.saveData(this.settings);
		this.applyRuntimeSettings();
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
		this.applyRuntimeSettings();
	}

	private applyRuntimeSettings(): void {
		const cliPath = this.getEffectiveCliPath();
		const caCertificates = this.getEffectiveCaCertificates();
		if (this.antigravityProvider) {
			this.antigravityProvider.setCliPath(cliPath);
			this.antigravityProvider.setCaCertificates(caCertificates);
			if (this.settings.model) {
				this.antigravityProvider.setModel(this.settings.model);
			}
			if (this.settings.thoughtLevel) {
				this.antigravityProvider.setThoughtLevel(this.settings.thoughtLevel);
			}
		}
		if (this.inlineEditService) {
			this.inlineEditService.setCliPath(cliPath);
			this.inlineEditService.setCaCertificates(caCertificates);
			this.inlineEditService.setModel(this.settings.model || undefined);
			this.inlineEditService.setThoughtLevel(this.settings.thoughtLevel);
		}
		if (this.sessionTitleService) {
			this.sessionTitleService.setCliPath(cliPath);
			this.sessionTitleService.setCaCertificates(caCertificates);
			this.sessionTitleService.setModel(this.settings.model || undefined);
		}
	}
}
