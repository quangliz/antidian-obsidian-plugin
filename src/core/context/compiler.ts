import { canvasSelectionKey, excalidrawSelectionCount, excalidrawSelectionKey } from './selection';
import type { ActiveContext, ContextReference } from '../types/context';
import type { NoteOutline, VaultService } from '../types/vault';
import type { HarnessPermissionMode } from '../tools';
import { hashContent } from '../transactions/history';
import { folderInstructionCandidates, truncateRuleFile } from '../vault-instructions';

type ContextVaultService = Pick<VaultService, 'getNoteOutline'> &
	Partial<Pick<VaultService, 'readNote'>>;

export interface ContextCompilerOptions {
	vaultService?: ContextVaultService;
}

export interface CompiledTurnContext {
	/** Sent beside the user's text as an embedded resource; unset when nothing is new. */
	context?: string;
	contextRefs: ContextReference[];
}

export interface ForkedTurn {
	userText: string;
	agentText: string;
}

const FORK_BLOCK_START = '[Forked Conversation Context:\n';
const FORK_BLOCK_END = '\n</forked-context>]';
const MAX_FORK_CONTEXT_CHARS = 24_000;
/** Open tabs described per turn, and headings listed for each. */
export const MAX_OPEN_NOTES = 8;
const MAX_OPEN_NOTE_HEADINGS = 6;

/**
 * Names the context sent with a prompt. No such file exists: the CLI inlines
 * embedded resources with other URI schemes into the user's text, while a
 * `file:` one stays apart from it, in slash commands and in replayed history.
 */
export const CONTEXT_RESOURCE_URI = 'file:///antidian/obsidian-context.md';

/** Shown for `/compact`, which the CLI completes without a reply. */
export const COMPACTED_REPLY = 'Conversation compacted.';

/** Whether the prompt is the CLI's `/compact` command (with arguments it is an ordinary prompt). */
export function isCompactCommand(prompt: string): boolean {
	return prompt.trim() === '/compact';
}

/**
 * Whether the prompt is the CLI's `/usage` command, which agy answers itself
 * (no model call), and only when it is the whole prompt: with a context block
 * beside it, the model gets it as an ordinary message.
 */
export function isUsageCommand(prompt: string): boolean {
	return prompt.trim().toLowerCase() === '/usage';
}

/**
 * The turns as `User:` / `Assistant:` text, keeping the most recent ones that
 * fit in `maxChars`.
 */
export function formatConversationTurns(
	turns: readonly ForkedTurn[],
	maxChars: number = MAX_FORK_CONTEXT_CHARS,
): string {
	const segments: string[] = [];
	let total = 0;
	for (let i = turns.length - 1; i >= 0; i--) {
		const t = turns[i]!;
		const parts: string[] = [];
		if (t.userText.trim()) parts.push(`User: ${t.userText.trim()}`);
		if (t.agentText.trim()) parts.push(`Assistant: ${t.agentText.trim()}`);
		if (parts.length === 0) continue;
		const block = parts.join('\n');
		if (total + block.length > maxChars && segments.length > 0) {
			break;
		}
		segments.push(block);
		total += block.length + 2;
	}
	segments.reverse();
	return segments.join('\n\n').slice(-maxChars);
}

/** Mentions with an ID, each conversation once, in order. */
function uniqueMentions(
	mentions: ActiveContext['mentionedConversations'],
): Array<{ id: string; title: string }> {
	const seen = new Set<string>();
	const out: Array<{ id: string; title: string }> = [];
	for (const m of mentions ?? []) {
		const id = m.id.trim();
		if (!id || seen.has(id)) continue;
		seen.add(id);
		out.push({ id, title: m.title.replace(/\s+/g, ' ').trim() || 'Untitled' });
	}
	return out;
}

/** The context block naming the conversations the user mentioned with `@`. */
export function formatMentionedConversations(mentions: Array<{ id: string; title: string }>): string {
	const lines = mentions.map((m) => `- @${m.title} (conversation ID: ${m.id})`);
	return `[Conversations the user mentioned (earlier Antidian conversations in this vault; their content is not included). When the request needs what was said there, read one with read_conversation:\n${lines.join('\n')}\n]`;
}

/** The context block saying which file each `@` note of the message is: notes can share a name. */
export function formatMentionedNotes(mentions: ReadonlyArray<{ name: string; path: string }>): string {
	const lines = [...new Set(mentions.map((m) => `- @${m.name} (path: ${m.path})`))];
	return `[Notes the user mentioned (their content is not included). Use these paths for them, since other notes can have the same name:\n${lines.join('\n')}\n]`;
}

/**
 * Conversations a context block (see `formatMentionedConversations`) named,
 * for a reopened conversation: what it mentioned stays readable.
 */
export function parseMentionedConversations(contextText: string | undefined): Array<{ id: string; title: string }> {
	if (!contextText || !contextText.includes('[Conversations the user mentioned')) return [];
	const out: Array<{ id: string; title: string }> = [];
	for (const m of contextText.matchAll(/^- @(.+) \(conversation ID: ([A-Za-z0-9_-]+)\)$/gm)) {
		out.push({ title: m[1]!, id: m[2]! });
	}
	return out;
}

export class ContextCompiler {
	private vaultService?: ContextVaultService;
	private lastActiveFile: string | undefined;
	/** Folder instruction files sent this session, with a hash of what was sent. */
	private sentFolderRules = new Map<string, string>();
	private lastSelection: string | undefined;
	/** Open tabs last described, as a key; undefined when none were. */
	private lastOpenFiles: string | undefined;
	private lastCanvasSelectionKey: string | undefined;
	private lastExcalidrawSelectionKey: string | undefined;
	private pendingForkTurns: ForkedTurn[] | null = null;

	constructor(options: ContextCompilerOptions = {}) {
		this.vaultService = options.vaultService;
	}

	reset(): void {
		this.lastActiveFile = undefined;
		this.lastSelection = undefined;
		this.lastOpenFiles = undefined;
		this.lastCanvasSelectionKey = undefined;
		this.lastExcalidrawSelectionKey = undefined;
		this.pendingForkTurns = null;
		this.sentFolderRules.clear();
	}

	/**
	 * Prepares a brand-new session forked from an earlier conversation: the
	 * parent turns are injected once on the next prompt so the model continues
	 * seamlessly from the fork point.
	 */
	seedForkedHistory(turns: ForkedTurn[]): void {
		this.reset();
		const nonEmpty = turns.filter(
			(t) => t.userText.trim().length > 0 || t.agentText.trim().length > 0,
		);
		this.pendingForkTurns = nonEmpty.length > 0 ? nonEmpty : null;
	}

	async compile(
		userMessage: string,
		context?: ActiveContext,
		permissionMode: HarnessPermissionMode = 'ask',
	): Promise<CompiledTurnContext> {
		// Nothing reaches the model: keep what is pending for the next prompt.
		if (isUsageCommand(userMessage)) return { contextRefs: [] };
		if (isCompactCommand(userMessage)) {
			// Summarizing needs no context, and may drop what was sent: re-send it next turn.
			this.lastActiveFile = undefined;
			this.lastSelection = undefined;
			this.lastOpenFiles = undefined;
			this.lastCanvasSelectionKey = undefined;
			this.sentFolderRules.clear();
			return { contextRefs: [] };
		}

		const blocks: string[] = [];
		const contextRefs: ContextReference[] = [];

		// 1. If this session was forked from a previous conversation, inject its prefix once.
		if (this.pendingForkTurns && this.pendingForkTurns.length > 0) {
			const turns = this.pendingForkTurns;
			this.pendingForkTurns = null;
			const formatted = formatConversationTurns(turns);
			if (formatted) {
				blocks.push(`${FORK_BLOCK_START}${formatted}${FORK_BLOCK_END}`);
			}
		}

		// 1b. Conversations the user mentioned: references only; the model reads one if it needs to.
		const mentioned = uniqueMentions(context?.mentionedConversations);
		if (mentioned.length > 0) {
			blocks.push(formatMentionedConversations(mentioned));
		}

		// 1c. Notes the user mentioned: which file each name stands for.
		const mentionedNotes = context?.mentionedNotes ?? [];
		if (mentionedNotes.length > 0) {
			blocks.push(formatMentionedNotes(mentionedNotes));
			for (const path of new Set(mentionedNotes.map((note) => note.path))) {
				contextRefs.push({ path, reason: 'Mentioned note' });
			}
		}

		// 2. Mode notice for Plan (read-only) mode
		if (permissionMode === 'plan') {
			blocks.push(
				'[Mode: Plan (read-only). Do not call mutation tools; analyze and present your proposed edits in markdown.]',
			);
		}

		// 3. Deduplicated active note & selection context
		const activeFile = context?.activeFile;
		const selection = context?.selection;
		const fileChanged = activeFile !== this.lastActiveFile;
		const selectionChanged = selection !== this.lastSelection;

		if (activeFile && (fileChanged || (selection && selectionChanged))) {
			const noteName = activeFile
				.replace(/\.md$/, '')
				.split('/')
				.pop();
			let noteBlock = `[Current Active Note: [[${noteName}]] (path: ${activeFile})]`;

			if (fileChanged && this.vaultService?.getNoteOutline) {
				try {
					const outline =
						await this.vaultService.getNoteOutline(activeFile);
					if (outline) {
						noteBlock += this.formatOutlineHint(outline);
					}
				} catch {
					// Ignore outline fetch errors
				}
			}

			if (selection) {
				noteBlock += `\n[Selected Text in Editor:\n${selection}\n]`;
			}

			blocks.push(noteBlock);
			contextRefs.push({
				path: activeFile,
				reason: 'Active note',
			});
			if (selection) {
				contextRefs.push({
					path: activeFile,
					reason: 'Selection',
					snippet: selection.length > 200 ? `${selection.slice(0, 200)}…` : selection,
				});
			}
		} else if (selection && selectionChanged) {
			blocks.push(`[Selected Text in Editor:\n${selection}\n]`);
			contextRefs.push({
				path: 'Editor selection',
				reason: 'Selection',
				snippet: selection.length > 200 ? `${selection.slice(0, 200)}…` : selection,
			});
		}

		this.lastActiveFile = activeFile;
		this.lastSelection = selection;

		// 3b. Instructions of the active note's folders, new or changed since last sent
		if (activeFile) {
			for (const rule of await this.readFolderRules(activeFile)) {
				const folder = rule.path.slice(0, rule.path.lastIndexOf('/'));
				blocks.push(
					`[Folder instructions from ${rule.path}, for notes in ${folder}/. Follow them, after the vault's own instructions, when working on those notes:\n${rule.content}\n]`,
				);
				contextRefs.push({ path: rule.path, reason: 'Folder instructions' });
			}
		}

		// 4. Other open tabs, as outlines only, when they changed since last described
		const openFiles = [...new Set(context?.openFiles ?? [])]
			.filter((path) => path && path !== activeFile)
			.slice(0, MAX_OPEN_NOTES);
		// Switching between tabs that are already open sends nothing new.
		const openKey =
			openFiles.length > 0 ? [...openFiles, activeFile ?? ''].sort().join('\n') : undefined;
		if (openKey && openKey !== this.lastOpenFiles) {
			blocks.push(await this.formatOpenNotes(openFiles));
			for (const path of openFiles) contextRefs.push({ path, reason: 'Open tab' });
		}
		this.lastOpenFiles = openKey;

		// 5. Canvas selection (deduplicated)
		const canvasSel = context?.canvasSelection;
		const canvasKey = canvasSelectionKey(canvasSel);
		if (canvasSel && canvasKey && canvasKey !== this.lastCanvasSelectionKey) {
			const lines =
				canvasSel.nodeSummaries && canvasSel.nodeSummaries.length > 0
					? canvasSel.nodeSummaries
					: canvasSel.nodeIds.map((id) => `- Node ${id}`);
			blocks.push(
				`[Selected Canvas Nodes in ${canvasSel.canvasPath} (${canvasSel.nodeIds.length}):\n${lines.join('\n')}\n]`,
			);
			contextRefs.push({
				path: canvasSel.canvasPath,
				reason: 'Canvas selection',
				snippet: `${canvasSel.nodeIds.length} node${canvasSel.nodeIds.length === 1 ? '' : 's'}`,
			});
		}
		this.lastCanvasSelectionKey = canvasKey;

		// 6. Excalidraw selection (deduplicated)
		const excalidrawSel = context?.excalidrawSelection;
		const excalidrawKey = excalidrawSelectionKey(excalidrawSel);
		if (excalidrawSel && excalidrawKey && excalidrawKey !== this.lastExcalidrawSelectionKey) {
			const lines =
				excalidrawSel.elementSummaries && excalidrawSel.elementSummaries.length > 0
					? excalidrawSel.elementSummaries
					: excalidrawSel.elementIds.map((id) => `- Element ${id}`);
			const shown = excalidrawSel.elementIds.length;
			const total = excalidrawSelectionCount(excalidrawSel);
			const countLabel = total > shown ? `first ${shown} of ${total}` : `${total}`;
			blocks.push(
				`[Selected Excalidraw Elements in ${excalidrawSel.filePath} (${countLabel}):\n${lines.join('\n')}\n]`,
			);
			contextRefs.push({
				path: excalidrawSel.filePath,
				reason: 'Excalidraw selection',
				snippet: `${total} element${total === 1 ? '' : 's'}`,
			});
		}
		this.lastExcalidrawSelectionKey = excalidrawKey;

		return {
			context: blocks.length > 0 ? blocks.join('\n\n') : undefined,
			contextRefs,
		};
	}

	/** Folder instruction files for the note that were not sent yet, or changed since. */
	private async readFolderRules(notePath: string): Promise<{ path: string; content: string }[]> {
		const readNote = this.vaultService?.readNote?.bind(this.vaultService);
		if (!readNote) return [];
		const out: { path: string; content: string }[] = [];
		for (const path of folderInstructionCandidates(notePath)) {
			let note;
			try {
				note = await readNote({ path });
			} catch {
				continue;
			}
			// readNote may resolve a link to another file of the same name.
			if (!note || note.path !== path || !note.content.trim()) continue;
			const content = truncateRuleFile(note.content.trim());
			const hash = hashContent(content);
			if (this.sentFolderRules.get(path) === hash) continue;
			this.sentFolderRules.set(path, hash);
			out.push({ path, content });
		}
		return out;
	}

	private async formatOpenNotes(paths: string[]): Promise<string> {
		const lines: string[] = [];
		for (const path of paths) {
			const name = path.replace(/\.md$/, '').split('/').pop();
			let line = `- [[${name}]] (path: ${path})`;
			try {
				const outline = await this.vaultService?.getNoteOutline?.(path);
				const parts: string[] = [];
				if (outline?.tags.length) parts.push(`tags: ${outline.tags.slice(0, 5).join(', ')}`);
				if (outline?.headings.length) {
					parts.push(
						`headings: ${outline.headings
							.slice(0, MAX_OPEN_NOTE_HEADINGS)
							.map((h) => h.heading)
							.join(' | ')}`,
					);
				}
				if (parts.length > 0) line += ` — ${parts.join('; ')}`;
			} catch {
				// Ignore outline fetch errors
			}
			lines.push(line);
		}
		return `[Other Notes Open in Tabs (outlines only; read one with read_note if it matters):\n${lines.join('\n')}\n]`;
	}

	private formatOutlineHint(outline: NoteOutline): string {
		const parts: string[] = [];
		if (outline.tags.length > 0) {
			parts.push(`tags: ${outline.tags.slice(0, 8).join(', ')}`);
		}
		if (outline.headings.length > 0) {
			const headingList = outline.headings
				.slice(0, 12)
				.map((h) => `${'#'.repeat(h.level)} ${h.heading}`)
				.join(' | ');
			parts.push(`headings: ${headingList}`);
		}
		if (outline.backlinks.length > 0) {
			parts.push(`backlinks: ${outline.backlinks.length}`);
		}
		if (parts.length === 0) return '';
		return `\n[Active Note Outline: ${parts.join('; ')}]`;
	}
}

/**
 * Recovers the text the user typed in sessions from before context was sent as
 * a resource, when its blocks were prepended to the prompt. Blocks are only
 * stripped from the start, so user text is never altered.
 */
export function stripCompiledContext(prompt: string): string {
	let rest = prompt;
	for (;;) {
		const end = compiledBlockEnd(rest);
		if (end === null) return rest;
		rest = rest.slice(end);
	}
}

/** Length of the leading context block plus its `\n\n` separator, or null. */
function compiledBlockEnd(text: string): number | null {
	// The two skill blocks are only in sessions from before agy discovered skills.
	const singleLine = [
		'[Vault Skills: none configured]',
		'[Mode: Plan (read-only).',
	];
	if (text.startsWith(FORK_BLOCK_START)) {
		return endAfter(text, `${FORK_BLOCK_END}\n\n`);
	}
	if (text.startsWith('[Available Vault Skills')) {
		return endAfter(text, '\n]\n\n');
	}
	if (singleLine.some((p) => text.startsWith(p))) {
		return endAfter(text, ']\n\n');
	}
	if (text.startsWith('[Current Active Note: ')) {
		// Optional outline line, then an optional multi-line selection block.
		const selection = text.indexOf('\n[Selected Text in Editor:\n');
		const firstBreak = text.indexOf('\n\n');
		if (selection !== -1 && (firstBreak === -1 || selection < firstBreak)) {
			return endAfter(text, '\n]\n\n', selection);
		}
		return endAfter(text, ']\n\n');
	}
	return null;
}

function endAfter(text: string, marker: string, from = 0): number | null {
	const i = text.indexOf(marker, from);
	if (i !== -1) return i + marker.length;
	// An image-only prompt has no typed text, and the CLI trims the trailing `\n\n`.
	return text.trimEnd().endsWith(marker.trimEnd()) ? text.length : null;
}

/**
 * Extracts the parent conversation turns from a `[Forked Conversation Context:]`
 * block injected into a forked session's first prompt, if present.
 */
export function extractForkedContext(prompt: string): ForkedTurn[] {
	const startIdx = prompt.indexOf(FORK_BLOCK_START);
	if (startIdx === -1) return [];
	const bodyStart = startIdx + FORK_BLOCK_START.length;
	const endIdx = prompt.indexOf(FORK_BLOCK_END, bodyStart);
	if (endIdx === -1) return [];

	const body = prompt.slice(bodyStart, endIdx);
	const turns: ForkedTurn[] = [];
	let current: ForkedTurn | null = null;
	let field: 'user' | 'agent' | null = null;

	const flush = () => {
		if (!current) return;
		current.userText = current.userText.trim();
		current.agentText = current.agentText.trim();
		if (current.userText || current.agentText) {
			turns.push(current);
		}
		current = null;
		field = null;
	};

	for (const line of body.split(/\r?\n/)) {
		if (line.startsWith('User: ')) {
			flush();
			current = { userText: line.slice('User: '.length), agentText: '' };
			field = 'user';
		} else if (line.startsWith('Assistant: ')) {
			if (!current) {
				current = { userText: '', agentText: '' };
			}
			current.agentText = line.slice('Assistant: '.length);
			field = 'agent';
		} else if (current && field === 'user') {
			current.userText += `\n${line}`;
		} else if (current && field === 'agent') {
			current.agentText += `\n${line}`;
		}
	}
	flush();
	return turns;
}
