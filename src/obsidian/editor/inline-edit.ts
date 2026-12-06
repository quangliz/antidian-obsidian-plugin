import {
	StateEffect,
	StateField,
	type Extension,
	type Text,
} from '@codemirror/state';
import {
	Decoration,
	type DecorationSet,
	EditorView,
	WidgetType,
} from '@codemirror/view';
import {
	App,
	Editor,
	MarkdownView,
	Notice,
	TFile,
	prepareFuzzySearch,
	renderResults,
	setIcon,
	setTooltip,
} from 'obsidian';
import {
	buildCursorContext,
	type CursorContext,
	type InlineEditContextFile,
	type InlineEditMode,
	type InlineEditRequest,
} from '../../core/inline-edit/prompt';
import {
	buildInlineDiffPairs,
	computeInlineDiffOps,
	type InlineLinePair,
	type InlineWordToken,
} from '../../core/inline-edit/diff';
import { InlineEditService } from '../../core/inline-edit/service';
import type { AvailableCommand } from '../../core/models/antigravity-acp';
import type { PermissionMode } from '../../settings';
import { ANTIDIAN_ICON } from '../icon';

const MAX_CONTEXT_FILES = 5;
const MAX_CONTEXT_FILE_CHARS = 12_000;

type InlineEditWidgetState =
	| {
			phase: 'input';
			pos: number;
			selFrom: number;
			selTo: number;
	  }
	| {
			phase: 'preview';
			pos: number;
			selFrom: number;
			selTo: number;
			pairs: InlineLinePair[];
	  };

const setInlineEditEffect = StateEffect.define<InlineEditWidgetState | null>();

class InlineEditWidget extends WidgetType {
	constructor(
		private readonly session: ActiveInlineEditSession,
		private readonly phase: 'input' | 'preview',
		private readonly pairs: InlineLinePair[] = [],
	) {
		super();
	}

	override eq(other: InlineEditWidget): boolean {
		return this.session === other.session && this.phase === other.phase && this.pairs === other.pairs;
	}

	override toDOM(): HTMLElement {
		return this.phase === 'input'
			? this.session.buildInputDOM()
			: this.session.buildPreviewDOM(this.pairs);
	}

	override destroy(dom: HTMLElement): void {
		this.session.onWidgetDestroyed(dom);
	}

	override ignoreEvent(): boolean {
		return true;
	}
}

function buildDecorations(
	doc: Text,
	payload: InlineEditWidgetState | null,
	session: ActiveInlineEditSession | null,
): DecorationSet {
	if (!payload || !session) return Decoration.none;
	const clampedPos = Math.max(0, Math.min(payload.pos, doc.length));
	const line = doc.lineAt(clampedPos);
	const items = [];

	if (payload.phase === 'input') {
		items.push(
			Decoration.line({ class: 'antidian-inline-edit-anchor-line' }).range(line.from),
		);
		items.push(
			Decoration.widget({
				widget: new InlineEditWidget(session, 'input'),
				block: true,
				side: -1,
			}).range(line.from),
		);
	} else {
		if (payload.selTo > payload.selFrom) {
			const from = Math.max(0, Math.min(payload.selFrom, doc.length));
			const to = Math.max(from, Math.min(payload.selTo, doc.length));
			if (to > from) {
				items.push(
					Decoration.mark({ class: 'antidian-inline-edit-selected-range' }).range(from, to),
				);
			}
		}
		items.push(
			Decoration.widget({
				widget: new InlineEditWidget(session, 'preview', payload.pairs),
				block: true,
				side: 1,
			}).range(line.to),
		);
	}

	return Decoration.set(items, true);
}

export interface InlineEditControllerDeps {
	app: App;
	service: InlineEditService;
	getAvailableCommands: () => AvailableCommand[];
	getModelLabel: () => { name: string; effort?: string };
	getPermissionMode?: () => PermissionMode;
}

class ActiveInlineEditSession {
	readonly mode: InlineEditMode;
	readonly notePath: string;
	readonly selectedText: string;
	readonly cursorContext: CursorContext | null;
	readonly startLine: number;
	readonly lineCount: number;
	fromOffset: number;
	toOffset: number;

	private isRunning = false;
	private hasConversationTurn = false;
	private clarificationText: string | null = null;
	private errorText: string | null = null;
	private statusText = '';
	private proposedText: string | null = null;
	private lastInstruction = '';

	private rootEl: HTMLElement | null = null;
	private inputEl: HTMLTextAreaElement | null = null;
	private statusEl: HTMLElement | null = null;
	private submitBtnEl: HTMLButtonElement | null = null;
	private menuEl: HTMLElement | null = null;
	private menuRows: HTMLElement[] = [];
	private menuIndex = 0;

	constructor(
		private readonly controller: InlineEditController,
		private readonly editor: Editor,
		private readonly cm: EditorView,
		opts: {
			mode: InlineEditMode;
			notePath: string;
			selectedText: string;
			cursorContext: CursorContext | null;
			startLine: number;
			lineCount: number;
			fromOffset: number;
			toOffset: number;
		},
	) {
		this.mode = opts.mode;
		this.notePath = opts.notePath;
		this.selectedText = opts.selectedText;
		this.cursorContext = opts.cursorContext;
		this.startLine = opts.startLine;
		this.lineCount = opts.lineCount;
		this.fromOffset = opts.fromOffset;
		this.toOffset = opts.toOffset;
	}

	open(): void {
		void this.controller.deps.service.resetSession();
		this.dispatchState({
			phase: 'input',
			pos: this.fromOffset,
			selFrom: this.fromOffset,
			selTo: this.toOffset,
		});
		window.setTimeout(() => this.inputEl?.focus(), 20);
	}

	close(restoreEditorFocus = true): void {
		this.controller.deps.service.cancel();
		this.closeMenu();
		this.cm.dispatch({ effects: setInlineEditEffect.of(null) });
		if (restoreEditorFocus) {
			this.cm.focus();
		}
	}

	onWidgetDestroyed(dom: HTMLElement): void {
		if (this.rootEl === dom) {
			this.closeMenu();
			this.rootEl = null;
			this.inputEl = null;
			this.statusEl = null;
			this.submitBtnEl = null;
		}
	}

	private dispatchState(state: InlineEditWidgetState): void {
		this.cm.dispatch({ effects: setInlineEditEffect.of(state) });
	}

	buildInputDOM(): HTMLElement {
		const card = createDiv({ cls: 'antidian-inline-edit-card' });
		this.rootEl = card;

		const header = card.createDiv({ cls: 'antidian-inline-edit-header' });
		const titleWrap = header.createDiv({ cls: 'antidian-inline-edit-title' });
		const iconEl = titleWrap.createSpan({ cls: 'antidian-inline-edit-icon' });
		setIcon(iconEl, ANTIDIAN_ICON);
		titleWrap.createSpan({
			text: this.mode === 'selection' ? 'Edit selection' : 'Insert at cursor',
		});

		const modelInfo = this.controller.deps.getModelLabel();
		if (modelInfo.name) {
			header.createSpan({
				cls: 'antidian-inline-edit-model',
				text: modelInfo.effort ? `${modelInfo.name} · ${modelInfo.effort}` : modelInfo.name,
			});
		}

		const closeBtn = header.createEl('button', {
			cls: 'antidian-inline-edit-close',
			attr: { type: 'button', 'aria-label': 'Close inline edit' },
		});
		setIcon(closeBtn, 'x');
		setTooltip(closeBtn, 'Cancel (Esc)');
		closeBtn.onclick = () => this.controller.dismiss();

		if (this.clarificationText) {
			const clarifyEl = card.createDiv({ cls: 'antidian-inline-edit-clarification' });
			clarifyEl.setText(this.clarificationText);
		}
		if (this.errorText) {
			const errEl = card.createDiv({ cls: 'antidian-inline-edit-error' });
			errEl.setText(this.errorText);
		}

		const inputWrap = card.createDiv({ cls: 'antidian-inline-edit-input-wrap' });
		const textarea = inputWrap.createEl('textarea', {
			cls: 'antidian-inline-edit-textarea',
			attr: {
				rows: '1',
				placeholder:
					this.mode === 'selection'
						? 'Describe how to rewrite the selection (@ to link notes, / for commands)'
						: 'Describe what to write at the cursor (@ to link notes, / for commands)',
			},
		});
		textarea.value = this.lastInstruction;
		this.inputEl = textarea;

		const footer = card.createDiv({ cls: 'antidian-inline-edit-footer' });
		this.statusEl = footer.createSpan({
			cls: 'antidian-inline-edit-status',
			text: this.statusText || 'Enter to apply · Esc to cancel',
		});

		const actions = footer.createDiv({ cls: 'antidian-inline-edit-actions' });
		const submitBtn = actions.createEl('button', {
			cls: 'antidian-inline-edit-submit mod-cta',
			text: this.isRunning ? 'Stop' : 'Generate',
			attr: { type: 'button' },
		});
		this.submitBtnEl = submitBtn;
		submitBtn.onclick = () => {
			if (this.isRunning) {
				this.controller.deps.service.cancel();
				this.setRunning(false, 'Cancelled');
			} else {
				void this.submit();
			}
		};

		textarea.addEventListener('input', () => {
			this.lastInstruction = textarea.value;
			textarea.style.removeProperty('height');
			textarea.setCssProps({ height: `${Math.min(textarea.scrollHeight, 140)}px` });
			this.updateAutocomplete();
		});

		textarea.addEventListener('keydown', (e: KeyboardEvent) => {
			if (this.menuEl && this.menuRows.length > 0) {
				if (e.key === 'ArrowDown') {
					e.preventDefault();
					this.menuIndex = (this.menuIndex + 1) % this.menuRows.length;
					this.highlightMenuRow();
					return;
				}
				if (e.key === 'ArrowUp') {
					e.preventDefault();
					this.menuIndex = (this.menuIndex - 1 + this.menuRows.length) % this.menuRows.length;
					this.highlightMenuRow();
					return;
				}
				if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
					e.preventDefault();
					this.menuRows[this.menuIndex]?.click();
					return;
				}
				if (e.key === 'Escape') {
					e.preventDefault();
					this.closeMenu();
					return;
				}
			}

			if (e.key === 'Escape') {
				e.preventDefault();
				if (this.isRunning) {
					this.controller.deps.service.cancel();
					this.setRunning(false, 'Cancelled');
				} else {
					this.controller.dismiss();
				}
				return;
			}

			if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
				e.preventDefault();
				if (!this.isRunning) {
					void this.submit();
				}
			}
		});

		return card;
	}

	buildPreviewDOM(pairs: InlineLinePair[]): HTMLElement {
		const card = createDiv({ cls: 'antidian-inline-edit-card is-preview' });
		this.rootEl = card;

		const header = card.createDiv({ cls: 'antidian-inline-edit-header' });
		const titleWrap = header.createDiv({ cls: 'antidian-inline-edit-title' });
		const iconEl = titleWrap.createSpan({ cls: 'antidian-inline-edit-icon' });
		setIcon(iconEl, ANTIDIAN_ICON);
		titleWrap.createSpan({
			text: this.mode === 'selection' ? 'Proposed edit' : 'Proposed insertion',
		});

		const actions = header.createDiv({ cls: 'antidian-inline-edit-actions' });
		const isPlanMode = this.controller.deps.getPermissionMode?.() === 'plan';
		const acceptBtn = actions.createEl('button', {
			cls: 'antidian-inline-edit-btn is-accept',
			text: 'Accept',
			attr: {
				type: 'button',
				...(isPlanMode ? { disabled: 'true' } : {}),
			},
		});
		if (isPlanMode) {
			setTooltip(acceptBtn, 'Blocked in Plan mode. Switch to Ask or Auto to apply.');
		}
		acceptBtn.onclick = () => this.accept();

		const refineBtn = actions.createEl('button', {
			cls: 'antidian-inline-edit-btn',
			text: 'Refine',
			attr: { type: 'button' },
		});
		refineBtn.onclick = () => this.returnToInput();

		const rejectBtn = actions.createEl('button', {
			cls: 'antidian-inline-edit-btn is-reject',
			text: 'Reject',
			attr: { type: 'button' },
		});
		rejectBtn.onclick = () => this.controller.dismiss();

		const diffBody = card.createDiv({ cls: 'antidian-inline-edit-diff' });
		for (const pair of pairs) {
			if (pair.kind === 'equal') {
				const row = diffBody.createDiv({ cls: 'antidian-inline-diff-row is-equal' });
				row.createSpan({ cls: 'antidian-inline-diff-gutter', text: ' ' });
				row.createSpan({ cls: 'antidian-inline-diff-text', text: pair.oldLine || ' ' });
			} else if (pair.kind === 'delete') {
				this.renderDiffRow(diffBody, 'delete', pair.oldLine ?? '');
			} else if (pair.kind === 'insert') {
				this.renderDiffRow(diffBody, 'insert', pair.newLine ?? '');
			} else {
				this.renderDiffRow(diffBody, 'delete', pair.oldLine ?? '', pair.oldTokens);
				this.renderDiffRow(diffBody, 'insert', pair.newLine ?? '', pair.newTokens);
			}
		}

		card.tabIndex = -1;
		card.addEventListener('keydown', (e: KeyboardEvent) => {
			if (e.key === 'Enter' && !e.shiftKey) {
				e.preventDefault();
				this.accept();
			} else if (e.key === 'Escape') {
				e.preventDefault();
				this.controller.dismiss();
			} else if (e.key.toLowerCase() === 'r' && !e.ctrlKey && !e.metaKey) {
				e.preventDefault();
				this.returnToInput();
			}
		});

		window.setTimeout(() => card.focus(), 20);
		return card;
	}

	private renderDiffRow(
		parent: HTMLElement,
		kind: 'delete' | 'insert',
		line: string,
		tokens?: InlineWordToken[],
	): void {
		const row = parent.createDiv({
			cls: `antidian-inline-diff-row ${kind === 'delete' ? 'is-delete' : 'is-insert'}`,
		});
		row.createSpan({
			cls: 'antidian-inline-diff-gutter',
			text: kind === 'delete' ? '-' : '+',
		});
		const textEl = row.createSpan({ cls: 'antidian-inline-diff-text' });
		if (tokens && tokens.length > 0) {
			for (const tok of tokens) {
				if (tok.type === 'equal') {
					textEl.appendText(tok.text);
				} else {
					textEl.createSpan({
						cls:
							tok.type === 'delete'
								? 'antidian-inline-word-del'
								: 'antidian-inline-word-ins',
						text: tok.text,
					});
				}
			}
		} else {
			textEl.setText(line || ' ');
		}
	}

	private setRunning(running: boolean, status?: string): void {
		this.isRunning = running;
		this.statusText = status ?? (running ? 'Generating…' : 'Enter to apply · Esc to cancel');
		if (this.statusEl) this.statusEl.setText(this.statusText);
		if (this.submitBtnEl) {
			this.submitBtnEl.setText(running ? 'Stop' : 'Generate');
			this.submitBtnEl.toggleClass('mod-cta', !running);
		}
	}

	private async resolveMentionedNotes(instruction: string): Promise<InlineEditContextFile[]> {
		const files: InlineEditContextFile[] = [];
		const seen = new Set<string>();
		const regex = /\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/g;
		let match: RegExpExecArray | null;
		while ((match = regex.exec(instruction)) !== null && files.length < MAX_CONTEXT_FILES) {
			const linkText = match[1]?.trim();
			if (!linkText) continue;
			const target = this.controller.deps.app.metadataCache.getFirstLinkpathDest(
				linkText,
				this.notePath,
			);
			if (!(target instanceof TFile) || seen.has(target.path)) continue;
			seen.add(target.path);
			try {
				const raw = await this.controller.deps.app.vault.cachedRead(target);
				files.push({
					path: target.path,
					content:
						raw.length > MAX_CONTEXT_FILE_CHARS
							? `${raw.slice(0, MAX_CONTEXT_FILE_CHARS)}\n…(truncated)`
							: raw,
				});
			} catch {
				// Ignore unreadable files
			}
		}
		return files;
	}

	private async submit(): Promise<void> {
		const instruction = (this.inputEl?.value ?? this.lastInstruction).trim();
		if (!instruction || this.isRunning) return;
		this.lastInstruction = instruction;
		this.errorText = null;
		this.clarificationText = null;
		this.setRunning(true, 'Generating…');

		const contextFiles = await this.resolveMentionedNotes(instruction);
		const request: InlineEditRequest =
			this.mode === 'selection'
				? {
						mode: 'selection',
						instruction,
						notePath: this.notePath,
						selectedText: this.selectedText,
						startLine: this.startLine,
						lineCount: this.lineCount,
						contextFiles,
					}
				: {
						mode: 'cursor',
						instruction,
						notePath: this.notePath,
						cursorContext: this.cursorContext!,
						contextFiles,
					};

		const result = this.hasConversationTurn
			? await this.controller.deps.service.sendFollowUp(
					instruction,
					this.mode,
					this.cursorContext?.isInbetweenLines ?? false,
					{ onStatus: (msg) => this.setRunning(true, msg) },
				)
			: await this.controller.deps.service.runEdit(request, {
					onStatus: (msg) => this.setRunning(true, msg),
				});

		if (this.controller.activeSession !== this) return;

		this.setRunning(false);

		if (!result.success) {
			this.errorText = result.error ?? 'Failed to generate edit.';
			this.dispatchState({
				phase: 'input',
				pos: this.fromOffset,
				selFrom: this.fromOffset,
				selTo: this.toOffset,
			});
			window.setTimeout(() => this.inputEl?.focus(), 20);
			return;
		}

		this.hasConversationTurn = true;

		if (result.clarification) {
			this.clarificationText = result.clarification;
			this.lastInstruction = '';
			this.dispatchState({
				phase: 'input',
				pos: this.fromOffset,
				selFrom: this.fromOffset,
				selTo: this.toOffset,
			});
			window.setTimeout(() => this.inputEl?.focus(), 20);
			return;
		}

		const nextText =
			this.mode === 'selection' ? result.editedText : result.insertedText;
		if (nextText === undefined) {
			this.errorText = 'Model returned an empty edit.';
			this.dispatchState({
				phase: 'input',
				pos: this.fromOffset,
				selFrom: this.fromOffset,
				selTo: this.toOffset,
			});
			return;
		}

		this.proposedText = nextText;
		const oldText = this.mode === 'selection' ? this.selectedText : '';
		const ops = computeInlineDiffOps(oldText, nextText);
		const pairs = buildInlineDiffPairs(ops);
		this.dispatchState({
			phase: 'preview',
			pos: this.toOffset,
			selFrom: this.fromOffset,
			selTo: this.toOffset,
			pairs,
		});
	}

	private returnToInput(): void {
		this.lastInstruction = '';
		this.dispatchState({
			phase: 'input',
			pos: this.fromOffset,
			selFrom: this.fromOffset,
			selTo: this.toOffset,
		});
		window.setTimeout(() => this.inputEl?.focus(), 20);
	}

	private accept(): void {
		if (this.proposedText === null) return;
		if (this.controller.deps.getPermissionMode?.() === 'plan') {
			new Notice('Cannot apply inline edit in Plan mode. Switch to Ask or Auto first.');
			return;
		}
		const fromPos = this.cm.state.doc.lineAt(
			Math.min(this.fromOffset, this.cm.state.doc.length),
		);
		const fromLine = fromPos.number - 1;
		const fromCh = Math.max(0, this.fromOffset - fromPos.from);
		const toPos = this.cm.state.doc.lineAt(
			Math.min(this.toOffset, this.cm.state.doc.length),
		);
		const toLine = toPos.number - 1;
		const toCh = Math.max(0, this.toOffset - toPos.from);

		const textToApply = this.proposedText;
		this.close(false);
		this.editor.replaceRange(
			textToApply,
			{ line: fromLine, ch: fromCh },
			{ line: toLine, ch: toCh },
		);
		this.cm.focus();
		new Notice(this.mode === 'selection' ? 'Inline edit applied.' : 'Inserted at cursor.');
	}

	private updateAutocomplete(): void {
		const textarea = this.inputEl;
		if (!textarea || !this.rootEl) {
			this.closeMenu();
			return;
		}
		const caret = textarea.selectionStart ?? textarea.value.length;
		const before = textarea.value.slice(0, caret);

		const slashMatch = before.match(/^\/(\S*)$/);
		if (slashMatch) {
			const query = (slashMatch[1] ?? '').toLowerCase();
			const commands = this.controller.deps
				.getAvailableCommands()
				.filter((c) => !query || c.name.toLowerCase().includes(query))
				.slice(0, 8);
			if (commands.length === 0) {
				this.closeMenu();
				return;
			}
			this.showMenu(
				commands.map((c) => ({
					label: `/${c.name}`,
					desc: c.description,
					onSelect: () => {
						textarea.value = `/${c.name} `;
						this.lastInstruction = textarea.value;
						this.closeMenu();
						textarea.focus();
					},
				})),
			);
			return;
		}

		const atMatch = before.match(/(?:^|\s)@([^\s]*)$/);
		if (atMatch) {
			const query = atMatch[1] ?? '';
			const files = this.controller.deps.app.vault.getMarkdownFiles();
			const fuzzy = query ? prepareFuzzySearch(query) : null;
			const scored = files
				.map((f) => ({
					file: f,
					match: fuzzy ? fuzzy(f.path) : null,
				}))
				.filter((item) => !fuzzy || item.match !== null)
				.sort((a, b) => (b.match?.score ?? 0) - (a.match?.score ?? 0))
				.slice(0, 8);
			if (scored.length === 0) {
				this.closeMenu();
				return;
			}
			const tokenStart = before.length - query.length - 1;
			this.showMenu(
				scored.map((item) => ({
					label: item.file.basename,
					desc: item.file.path,
					match: item.match ?? undefined,
					onSelect: () => {
						const after = textarea.value.slice(caret);
						const replacement = `[[${item.file.path}]] `;
						textarea.value =
							textarea.value.slice(0, tokenStart) + replacement + after;
						this.lastInstruction = textarea.value;
						const nextCaret = tokenStart + replacement.length;
						textarea.setSelectionRange(nextCaret, nextCaret);
						this.closeMenu();
						textarea.focus();
					},
				})),
			);
			return;
		}

		this.closeMenu();
	}

	private showMenu(
		items: Array<{
			label: string;
			desc: string;
			match?: ReturnType<ReturnType<typeof prepareFuzzySearch>>;
			onSelect: () => void;
		}>,
	): void {
		this.closeMenu();
		if (!this.rootEl) return;
		const menu = this.rootEl.createDiv({ cls: 'antidian-inline-edit-menu' });
		this.menuEl = menu;
		this.menuRows = [];
		this.menuIndex = 0;

		for (const item of items) {
			const row = menu.createDiv({ cls: 'antidian-inline-edit-menu-row' });
			const labelEl = row.createSpan({ cls: 'antidian-inline-edit-menu-label' });
			if (item.match) {
				renderResults(labelEl, item.label, item.match);
			} else {
				labelEl.setText(item.label);
			}
			if (item.desc) {
				row.createSpan({ cls: 'antidian-inline-edit-menu-desc', text: item.desc });
			}
			row.onclick = () => item.onSelect();
			this.menuRows.push(row);
		}
		this.highlightMenuRow();
	}

	private highlightMenuRow(): void {
		this.menuRows.forEach((row, idx) => {
			row.toggleClass('is-active', idx === this.menuIndex);
		});
	}

	private closeMenu(): void {
		this.menuEl?.remove();
		this.menuEl = null;
		this.menuRows = [];
		this.menuIndex = 0;
	}
}

export class InlineEditController {
	readonly deps: InlineEditControllerDeps;
	activeSession: ActiveInlineEditSession | null = null;
	private readonly extension: Extension;

	constructor(deps: InlineEditControllerDeps) {
		this.deps = deps;
		this.extension = StateField.define<DecorationSet>({
			create: () => Decoration.none,
			update: (decorations, tr) => {
				for (const effect of tr.effects) {
					if (effect.is(setInlineEditEffect)) {
						return buildDecorations(tr.state.doc, effect.value, this.activeSession);
					}
				}
				if (tr.docChanged) {
					if (this.activeSession) {
						this.activeSession.fromOffset = tr.changes.mapPos(
							this.activeSession.fromOffset,
							1,
						);
						this.activeSession.toOffset = tr.changes.mapPos(
							this.activeSession.toOffset,
							-1,
						);
					}
					return decorations.map(tr.changes);
				}
				return decorations;
			},
			provide: (f) => EditorView.decorations.from(f),
		});
	}

	getEditorExtension(): Extension {
		return this.extension;
	}

	open(editor: Editor, view: MarkdownView): void {
		if (view.getMode() === 'preview') {
			new Notice('Switch to editing view to use inline edit.');
			return;
		}
		const cm = (editor as unknown as { cm?: EditorView }).cm;
		if (!cm) {
			new Notice('Inline edit is unavailable in this editor.');
			return;
		}

		this.dismiss(false);

		const selectedText = editor.getSelection();
		const notePath = view.file?.path || 'Untitled';
		const isSelection = selectedText.trim().length > 0;
		const fromCursor = editor.getCursor('from');
		const toCursor = editor.getCursor('to');
		const fromOffset = editor.posToOffset(fromCursor);
		const toOffset = editor.posToOffset(toCursor);

		const cursorContext = isSelection
			? null
			: buildCursorContext(
					(line) => editor.getLine(line),
					editor.lineCount(),
					fromCursor.line,
					fromCursor.ch,
				);

		const session = new ActiveInlineEditSession(this, editor, cm, {
			mode: isSelection ? 'selection' : 'cursor',
			notePath,
			selectedText,
			cursorContext,
			startLine: fromCursor.line + 1,
			lineCount: Math.max(1, toCursor.line - fromCursor.line + 1),
			fromOffset,
			toOffset,
		});
		this.activeSession = session;
		session.open();
	}

	dismiss(restoreEditorFocus = true): void {
		if (!this.activeSession) return;
		const current = this.activeSession;
		this.activeSession = null;
		current.close(restoreEditorFocus);
	}
}
