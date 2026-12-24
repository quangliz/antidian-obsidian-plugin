import type { ChangeStagingManager, StagedVaultOverlay } from '../transactions';
import type { NoteTemplateService } from '../types/templates';
import type { VaultService } from '../types/vault';
import {
	ToolRegistry,
	createAppendNoteTool,
	createCreateNoteTool,
	createDeleteNoteTool,
	createEditNoteTool,
	createGetNoteOutlineTool,
	createGetVaultOverviewTool,
	createInspectLinksTool,
	createListNotesTool,
	createMoveNoteTool,
	createPatchNoteTool,
	createReadNoteTool,
	createReplaceBlockTool,
	createSearchNotesTool,
	createUpdateFocusTool,
	createUpdateFrontmatterTool,
} from './index';
import { createGetDailyNoteTool, createGetTemplateTool } from './templates';
import { createReadConversationTool } from './conversations';
import type { ConversationReader } from '../types/sessions';

export interface VaultToolDeps {
	vault: VaultService;
	templates: NoteTemplateService;
	/** Earlier conversations, for `read_conversation`; without it the tool is not offered. */
	conversations?: ConversationReader;
	/** Runs before every tool call, so the tools see the vault's ignore rules as they are now. */
	beforeToolCall?: () => Promise<void>;
}

/** The tools that only read the vault. */
export function createReadOnlyToolRegistry(deps: VaultToolDeps): ToolRegistry {
	const registry = new ToolRegistry(deps.beforeToolCall);
	registry.register(createGetVaultOverviewTool(deps.vault));
	registry.register(createListNotesTool(deps.vault));
	registry.register(createGetNoteOutlineTool(deps.vault));
	registry.register(createInspectLinksTool(deps.vault));
	registry.register(createSearchNotesTool(deps.vault));
	registry.register(createReadNoteTool(deps.vault));
	registry.register(createGetDailyNoteTool(deps.templates));
	registry.register(createGetTemplateTool(deps.templates));
	return registry;
}

/**
 * Every `antidian-vault` tool of one conversation: writes are staged in
 * `staging`, and reads see the staged changes through `overlay`.
 */
export function createVaultToolRegistry(
	deps: VaultToolDeps & { staging: ChangeStagingManager; overlay: StagedVaultOverlay },
): ToolRegistry {
	const { vault, staging, overlay } = deps;
	const registry = new ToolRegistry(deps.beforeToolCall);
	registry.register(createGetVaultOverviewTool(vault));
	registry.register(createListNotesTool(vault));
	registry.register(createGetNoteOutlineTool(vault, overlay));
	registry.register(createInspectLinksTool(vault));
	registry.register(createSearchNotesTool(vault));
	registry.register(createReadNoteTool(vault, overlay));
	registry.register(createCreateNoteTool(staging));
	registry.register(createPatchNoteTool(staging));
	registry.register(createReplaceBlockTool(staging));
	registry.register(createAppendNoteTool(staging));
	registry.register(createUpdateFrontmatterTool(staging));
	registry.register(createEditNoteTool(staging));
	registry.register(createMoveNoteTool(staging));
	registry.register(createDeleteNoteTool(staging));
	registry.register(createGetDailyNoteTool(deps.templates));
	registry.register(createGetTemplateTool(deps.templates));
	if (deps.conversations) registry.register(createReadConversationTool(deps.conversations));
	registry.register(createUpdateFocusTool());
	return registry;
}
