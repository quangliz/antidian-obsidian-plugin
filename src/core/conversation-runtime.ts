import { Agent } from './agent';
import { ContextCompiler } from './context/compiler';
import { AntigravityProvider, type AntigravityProviderOptions } from './models/antigravity-provider';
import { McpToolServer } from './models/mcp-tool-server';
import { SideChatService, type SideChatServiceOptions } from './side-chat/service';
import { createVaultToolRegistry, type VaultToolDeps } from './tools/vault-registry';
import type { ToolRegistry } from './tools';
import {
	type ChangeSetApplicator,
	type ChangeSetDiffGenerator,
	type ChangeSetValidator,
	ChangeStagingManager,
	type FileQueue,
	MutationGate,
	StagedVaultOverlay,
} from './transactions';

export interface ConversationRuntimeDeps extends VaultToolDeps {
	validator: ChangeSetValidator;
	diffGenerator: ChangeSetDiffGenerator;
	/** Shared by every conversation, so undo history stays in one place. */
	applicator: ChangeSetApplicator;
	/** Shared by every conversation, so two of them never write one file at the same time. */
	fileQueue: FileQueue;
	/** Read when the runtime is built: the current CLI, model, and backend settings. */
	providerOptions: Omit<AntigravityProviderOptions, 'mcpToolServer'>;
	sideChatOptions: Omit<SideChatServiceOptions, 'readOnlyTools'>;
	readOnlyTools: ToolRegistry;
}

/**
 * Everything one conversation runs on: its own `agy` process, MCP server,
 * staged changes, and review state. Conversation tabs each get one, so their
 * turns can run at the same time without sharing a turn context or staging.
 */
export class ConversationRuntime {
	readonly provider: AntigravityProvider;
	readonly agent: Agent;
	readonly sideChat: SideChatService;
	private destroyed = false;

	constructor(deps: ConversationRuntimeDeps) {
		const staging = new ChangeStagingManager();
		const overlay = new StagedVaultOverlay(deps.vault, staging);
		const tools = createVaultToolRegistry({ ...deps, staging, overlay });
		this.provider = new AntigravityProvider({
			...deps.providerOptions,
			mcpToolServer: new McpToolServer(tools),
		});
		this.agent = new Agent({
			provider: this.provider,
			tools,
			stagingManager: staging,
			mutationGate: new MutationGate({
				staging,
				validator: deps.validator,
				diffGenerator: deps.diffGenerator,
				applicator: deps.applicator,
				vault: deps.vault,
				queue: deps.fileQueue,
			}),
			contextCompiler: new ContextCompiler({ vaultService: deps.vault }),
		});
		this.sideChat = new SideChatService({
			...deps.sideChatOptions,
			readOnlyTools: deps.readOnlyTools,
		});
	}

	isDestroyed(): boolean {
		return this.destroyed;
	}

	/** Passes changed settings on; a running turn keeps the ones it started with. */
	applySettings(settings: {
		cliPath?: string;
		caCertificates?: string;
		model?: string;
		thoughtLevel?: string;
	}): void {
		this.provider.setCliPath(settings.cliPath);
		this.provider.setCaCertificates(settings.caCertificates);
		if (settings.model) this.provider.setModel(settings.model);
		if (settings.thoughtLevel) this.provider.setThoughtLevel(settings.thoughtLevel);
		this.sideChat.setCliPath(settings.cliPath);
		this.sideChat.setCaCertificates(settings.caCertificates);
		this.sideChat.setModel(settings.model || undefined);
		this.sideChat.setThoughtLevel(settings.thoughtLevel);
	}

	/** Stops the turn, the `agy` process, and its MCP server. */
	async destroy(): Promise<void> {
		if (this.destroyed) return;
		this.destroyed = true;
		this.agent.cancel();
		await Promise.allSettled([this.provider.destroy(), this.sideChat.destroy()]);
	}
}
