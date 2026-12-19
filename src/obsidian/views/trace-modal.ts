import { App, ButtonComponent, Modal, Notice, setIcon, setTooltip } from 'obsidian';
import { DEFAULT_AGENT_SYSTEM_PROMPT } from '../../core/agent';
import {
	formatBytes,
	formatCount,
	formatSentRecordMarkdown,
	summarizeSent,
	type SentFile,
	type TurnSentRecord,
} from '../../core/sessions/sent-to-model';
import {
	buildTurnTrace,
	formatDuration,
	formatTick,
	niceTicks,
	type TraceSpan,
	type TurnTrace,
} from '../../core/sessions/turn-trace';

/** Text past this length is shown cut, with a button to show the rest. */
const PREVIEW_CHARS = 6000;
const ROOT_ID = 'root';

const pct = (ms: number, total: number): string =>
	`${total > 0 ? Math.min(100, Math.max(0, (ms / total) * 100)) : 0}%`;

/** 1234 → "1.2k", 1234567 → "1.2M". */
function compactNumber(n: number): string {
	if (n < 1_000) return String(n);
	if (n < 1_000_000) return `${(n / 1_000).toFixed(n < 10_000 ? 1 : 0)}k`;
	return `${(n / 1_000_000).toFixed(1)}M`;
}

const MODE_LABEL: Record<NonNullable<TurnSentRecord['mode']>, string> = {
	ask: 'Ask mode',
	plan: 'Plan mode',
	auto: 'Auto mode',
};

const TIMES_FROM_TIP: Record<NonNullable<TurnSentRecord['timesFrom']>, string> = {
	live: 'Timed by Antidian as the turn ran.',
	saved: "Timed by Antidian when the turn ran (saved in the plugin folder), with model calls from agy's transcript.",
	transcript: "From agy's transcript, to the second. Antidian has no saved timing for this turn.",
};

function firstLine(text: string, max = 70): string {
	const line = text.split('\n').find((l) => l.trim())?.trim() ?? '';
	return line.length > max ? `${line.slice(0, max - 1)}…` : line || 'Turn';
}

/**
 * The trace of one turn: a timeline of model work, tool calls, and waits, and,
 * for each step, exactly what the model received (the context inspector).
 */
export class TurnTraceModal extends Modal {
	private record: TurnSentRecord;
	private trace: TurnTrace;
	private selectedId = ROOT_ID;
	private expanded = true;
	private query = '';
	private rowsEl!: HTMLElement;
	private detailEl!: HTMLElement;
	private searchEl!: HTMLInputElement;
	private rowEls = new Map<string, HTMLElement>();

	constructor(app: App, record: TurnSentRecord) {
		super(app);
		this.record = record;
		this.trace = buildTurnTrace(record);
	}

	onOpen(): void {
		this.modalEl.addClass('antidian-trace-modal');
		this.scope.register(['Mod'], 'f', () => {
			this.searchEl.focus();
			this.searchEl.select();
			return false;
		});
		this.render();
	}

	onClose(): void {
		this.contentEl.empty();
		this.rowEls.clear();
	}

	private render(): void {
		const { contentEl, trace, record } = this;
		contentEl.empty();

		const header = contentEl.createDiv({ cls: 'antidian-trace-header' });
		const title = header.createDiv({ cls: 'antidian-trace-title', text: 'Trace' });
		if (record.mode) {
			const chip = title.createSpan({ cls: 'antidian-trace-mode', text: MODE_LABEL[record.mode] });
			setTooltip(chip, 'The permission mode this turn ran in.');
		}
		const search = header.createDiv({ cls: 'antidian-trace-search' });
		this.searchEl = search.createEl('input', {
			type: 'search',
			attr: { placeholder: 'Search steps', 'aria-label': 'Search steps' },
		});
		search.createSpan({ cls: 'antidian-trace-kbd', text: 'Ctrl F' });
		this.searchEl.addEventListener('input', () => {
			this.query = this.searchEl.value.trim().toLowerCase();
			this.applyFilter();
		});

		const sent = summarizeSent(record);
		const stats = contentEl.createDiv({ cls: 'antidian-trace-stats' });
		const stat = (label: string, value: string, tip?: string) => {
			const el = stats.createDiv({ cls: 'antidian-trace-stat' });
			el.createDiv({ cls: 'antidian-trace-stat-label', text: label });
			el.createDiv({ cls: 'antidian-trace-stat-value', text: value });
			if (tip) setTooltip(el, tip);
			return el;
		};
		stat('Duration', formatDuration(trace.durationMs), TIMES_FROM_TIP[record.timesFrom ?? 'live']);
		stat(
			'Model calls',
			trace.estimated ? `~${trace.modelCalls}` : String(trace.modelCalls),
			trace.estimated
				? 'Estimated: the time between tool calls, when the model was thinking or writing. The real count appears once agy has logged the turn.'
				: 'From agy\'s transcript: each time the model was called this turn.',
		);
		stat('Tool calls', String(trace.toolCalls));
		const errors = stat('Errors', String(trace.errors));
		if (trace.errors > 0) errors.addClass('has-errors');
		stat(
			'Sent',
			formatCount(sent.messageChars + sent.contextChars + sent.toolChars, 'char'),
			'Your message, the Obsidian context, and the tool results the model received this turn.',
		);
		if (trace.tokens) {
			stat(
				'Tokens',
				`${compactNumber(trace.tokens.input)} in · ${compactNumber(trace.tokens.output)} out`,
				`Over this turn's model calls, as agy logged them. ${trace.tokens.cacheRead.toLocaleString()} input tokens were read from the cache.`,
			);
		}
		if (record.stopped) {
			const note = contentEl.createDiv({ cls: 'antidian-trace-banner' });
			setIcon(note.createSpan({ cls: 'antidian-trace-icon' }), 'square');
			note.createSpan({ text: 'You stopped this turn: steps after the stop are not shown.' });
		}
		if (record.timesFrom === 'transcript') {
			const note = contentEl.createDiv({ cls: 'antidian-trace-banner' });
			setIcon(note.createSpan({ cls: 'antidian-trace-icon' }), 'clock');
			note.createSpan({
				text: "Times are from agy's transcript, to the second: calls under a second show as 0ms, and the last model call has no end time.",
			});
		}

		const grid = contentEl.createDiv({ cls: 'antidian-trace-grid' });
		this.renderAxis(grid);
		this.rowsEl = grid.createDiv({ cls: 'antidian-trace-rows' });
		this.renderRows();

		this.detailEl = contentEl.createDiv({ cls: 'antidian-trace-detail' });
		this.renderDetail();

		const footer = contentEl.createDiv({ cls: 'antidian-trace-footer' });
		const legend = footer.createDiv({ cls: 'antidian-trace-legend' });
		for (const [cls, text] of [
			['is-model', 'Model'],
			['is-tool', 'Tool call'],
			['is-waiting', 'Waiting'],
			['is-failed', 'Failed'],
		] as const) {
			const item = legend.createSpan({ cls: 'antidian-trace-legend-item' });
			item.createSpan({ cls: `antidian-trace-swatch ${cls}` });
			item.createSpan({ text });
		}
		new ButtonComponent(footer).setButtonText('Copy as Markdown').onClick(async () => {
			try {
				await navigator.clipboard.writeText(formatSentRecordMarkdown(record));
				new Notice('Copied.');
			} catch {
				new Notice('Could not copy to the clipboard.');
			}
		});
	}

	private renderAxis(grid: HTMLElement): void {
		const axis = grid.createDiv({ cls: 'antidian-trace-row antidian-trace-axis' });
		const label = axis.createDiv({ cls: 'antidian-trace-label' });
		setIcon(label.createSpan({ cls: 'antidian-trace-icon' }), 'list-tree');
		label.createSpan({ text: 'Steps' });
		const track = axis.createDiv({ cls: 'antidian-trace-track' });
		for (const tick of niceTicks(this.trace.durationMs)) {
			const el = track.createSpan({ cls: 'antidian-trace-tick', text: formatTick(tick) });
			el.setCssProps({ '--at': pct(tick, this.trace.durationMs) });
		}
	}

	private renderRows(): void {
		const { trace } = this;
		this.rowsEl.empty();
		this.rowEls.clear();

		// The turn itself: every step drawn on one bar.
		const root = this.createRow(ROOT_ID, 0);
		const chevron = root.label.createSpan({ cls: 'antidian-trace-chevron' });
		setIcon(chevron, 'chevron-down');
		chevron.toggleClass('is-collapsed', !this.expanded);
		chevron.addEventListener('click', (e) => {
			e.stopPropagation();
			this.expanded = !this.expanded;
			chevron.toggleClass('is-collapsed', !this.expanded);
			this.applyFilter();
		});
		setIcon(root.label.createSpan({ cls: 'antidian-trace-icon' }), 'message-square');
		root.label.createSpan({ cls: 'antidian-trace-name is-root', text: firstLine(this.record.userText) });
		for (const span of trace.spans) this.drawBar(root.track, span, false);
		root.track.createSpan({
			cls: 'antidian-trace-duration',
			text: formatDuration(trace.durationMs),
		}).setCssProps({ '--at': '100%' });

		for (const span of trace.spans) {
			const row = this.createRow(span.id, 1);
			const icon = row.label.createSpan({ cls: 'antidian-trace-icon' });
			setIcon(
				icon,
				span.kind === 'model' ? 'sparkles' : span.kind === 'waiting' ? 'hourglass' : span.failed ? 'circle-x' : 'wrench',
			);
			row.label.createSpan({ cls: 'antidian-trace-name', text: span.label });
			if (span.target) row.label.createSpan({ cls: 'antidian-trace-target', text: span.target });
			setTooltip(row.label, span.target ? `${span.label} · ${span.target}` : span.label);
			this.drawBar(row.track, span, true);
			const after = row.track.createSpan({ cls: 'antidian-trace-duration' });
			// Near the right edge the label goes before the bar, so it is not cut off.
			const flip = trace.durationMs > 0 && span.end / trace.durationMs > 0.8;
			after.toggleClass('is-before', flip);
			after.setCssProps({ '--at': pct(flip ? span.start : span.end, trace.durationMs) });
			after.createSpan({ text: formatDuration(span.end - span.start) });
			if (span.id === trace.slowestId) after.createSpan({ cls: 'antidian-trace-badge', text: 'Slowest' });
			if (span.unfinished) after.createSpan({ cls: 'antidian-trace-badge is-muted', text: 'No answer' });
			if (span.noEnd) after.createSpan({ cls: 'antidian-trace-badge is-muted', text: 'End not logged' });
			if (span.usage) after.createSpan({ cls: 'antidian-trace-tokens', text: `${compactNumber(span.usage.input + span.usage.cacheRead)} → ${compactNumber(span.usage.output)}` });
		}
		this.applyFilter();
	}

	private createRow(id: string, depth: number): { row: HTMLElement; label: HTMLElement; track: HTMLElement } {
		const row = this.rowsEl.createDiv({ cls: 'antidian-trace-row is-step' });
		row.toggleClass('is-selected', id === this.selectedId);
		row.setAttr('tabindex', '0');
		row.setAttr('role', 'button');
		row.setCssProps({ '--depth': String(depth) });
		const label = row.createDiv({ cls: 'antidian-trace-label' });
		const track = row.createDiv({ cls: 'antidian-trace-track' });
		for (const tick of niceTicks(this.trace.durationMs)) {
			track.createSpan({ cls: 'antidian-trace-gridline' }).setCssProps({ '--at': pct(tick, this.trace.durationMs) });
		}
		const select = () => this.select(id);
		row.addEventListener('click', select);
		row.addEventListener('keydown', (e) => {
			if (e.key === 'Enter' || e.key === ' ') {
				e.preventDefault();
				select();
			}
		});
		this.rowEls.set(id, row);
		return { row, label, track };
	}

	private drawBar(track: HTMLElement, span: TraceSpan, labelled: boolean): void {
		const bar = track.createSpan({ cls: `antidian-trace-bar is-${span.kind}` });
		if (span.failed) bar.addClass('is-failed');
		if (span.unfinished || span.noEnd) bar.addClass('is-unfinished');
		bar.setCssProps({
			'--start': pct(span.start, this.trace.durationMs),
			'--width': pct(span.end - span.start, this.trace.durationMs),
		});
		if (!labelled) setTooltip(bar, `${span.label} · ${formatDuration(span.end - span.start)}`);
	}

	private matches(span: TraceSpan): boolean {
		const q = this.query;
		if (!q) return true;
		return [span.label, span.target, span.sent?.text, span.thought, span.answer]
			.some((text) => text?.toLowerCase().includes(q));
	}

	private applyFilter(): void {
		for (const span of this.trace.spans) {
			const row = this.rowEls.get(span.id);
			row?.toggleClass('is-hidden', !this.expanded || !this.matches(span));
		}
	}

	private select(id: string): void {
		this.selectedId = id;
		for (const [rowId, row] of this.rowEls) row.toggleClass('is-selected', rowId === id);
		this.renderDetail();
	}

	private renderDetail(): void {
		const el = this.detailEl;
		el.empty();
		const span = this.trace.spans.find((s) => s.id === this.selectedId);
		if (!span) {
			this.renderTurnDetail(el);
			return;
		}
		const head = el.createDiv({ cls: 'antidian-trace-detail-head' });
		head.createSpan({ cls: 'antidian-trace-detail-title', text: span.label });
		if (span.target) head.createSpan({ cls: 'antidian-trace-target', text: span.target });
		head.createSpan({
			cls: 'antidian-trace-detail-meta',
			text: span.noEnd
				? `${formatDuration(span.start)} → end not logged`
				: `${formatDuration(span.start)} → ${formatDuration(span.end)} · ${formatDuration(span.end - span.start)}`,
		});

		if (span.kind === 'model') {
			if (this.trace.estimated) {
				this.note(
					el,
					'Estimated from the time between tool calls: the model was reading results, thinking, or writing. What it received is in the tool results around it.',
				);
			} else {
				const facts = el.createEl('ul', { cls: 'antidian-trace-notes' });
				if (span.model) facts.createEl('li', { text: `Model: ${span.model}` });
				if (span.usage) {
					const u = span.usage;
					facts.createEl('li', {
						text: `Input: ${(u.input + u.cacheRead).toLocaleString()} tokens (${u.cacheRead.toLocaleString()} from the cache)`,
					});
					facts.createEl('li', {
						text: `Output: ${u.output.toLocaleString()} tokens${u.thought > 0 ? `, ${u.thought.toLocaleString()} of them reasoning` : ''}`,
					});
				}
				if (span.noEnd) {
					facts.createEl('li', { text: 'agy logs when a call starts, not when it ends: the bar runs to the end of the turn as known.' });
				}
			}
			if (span.thought) this.block(el, 'Reasoning', span.thought);
			if (span.answer) this.block(el, 'Answer', span.answer);
			return;
		}
		if (span.toolName === undefined) {
			this.note(el, 'The turn waited for you to answer.');
			return;
		}
		if (span.failed) this.note(el, 'This call failed; the error below is what the model received.', true);
		if (span.unfinished) this.note(el, 'The turn ended before this call answered.');
		if (span.args && Object.keys(span.args).length > 0) {
			this.block(el, 'Arguments', JSON.stringify(span.args, null, 2), false);
		}
		if (span.sent) {
			const files = span.sent.files.length > 0 ? ` + ${span.sent.files.length} file` : '';
			this.block(
				el,
				`Sent to the model · ${formatCount(span.sent.text.length, 'char')}${files}`,
				span.sent.text || '(empty)',
			);
			if (span.sent.source === 'builtin') this.note(el, 'Built-in agy tool: shown as agy reported its result.');
			if (span.sent.files.length > 0) this.files(el, span.sent.files);
		} else {
			this.note(el, 'No result was recorded for this call.');
		}
	}

	/** The turn row: what the prompt itself carried. */
	private renderTurnDetail(el: HTMLElement): void {
		const { record } = this;
		const s = summarizeSent(record);
		const head = el.createDiv({ cls: 'antidian-trace-detail-head' });
		head.createSpan({ cls: 'antidian-trace-detail-title', text: 'Sent to the model with your message' });
		head.createSpan({
			cls: 'antidian-trace-detail-meta',
			text: 'Select a step to see what it sent.',
		});
		this.block(el, `Your message · ${formatCount(s.messageChars, 'char')}`, record.userText || '(no text)');
		if (record.contextText) {
			this.block(el, `Obsidian context (obsidian-context.md) · ${formatCount(s.contextChars, 'char')}`, record.contextText);
		} else {
			this.note(
				el,
				'Obsidian context: nothing new this turn. The active note, selection, and folder rules were already sent earlier in this conversation, or there were none.',
			);
		}
		if (record.media.length > 0) {
			el.createDiv({ cls: 'antidian-trace-block-title', text: `Attachments (${record.media.length})` });
			this.files(el, record.media);
		}
		const once = el.createEl('details', { cls: 'antidian-trace-once' });
		once.createEl('summary', { text: 'Sent once per conversation' });
		const list = once.createEl('ul', { cls: 'antidian-trace-notes' });
		list.createEl('li', { text: "Antidian's instructions to the model (below), when the conversation starts." });
		list.createEl('li', {
			text: 'agy reads the vault instructions (AGENTS.md or GEMINI.md, and .agents/rules/) and your skills itself.',
		});
		list.createEl('li', {
			text: 'Results from other MCP servers (mcp_config.json and companion plugins) do not pass through Antidian: they are listed as agy reported them when it does, and may be missing.',
		});
		list.createEl('li', { text: 'Earlier turns are kept by agy: each turn sends only what is new.' });
		this.pre(once, DEFAULT_AGENT_SYSTEM_PROMPT);
	}

	private block(parent: HTMLElement, title: string, text: string, open = true): void {
		const details = parent.createEl('details', { cls: 'antidian-trace-block' });
		details.open = open;
		details.createEl('summary', { cls: 'antidian-trace-block-title', text: title });
		this.pre(details, text);
	}

	private note(parent: HTMLElement, text: string, warning = false): void {
		parent.createEl('p', { cls: `antidian-trace-note${warning ? ' is-warning' : ''}`, text });
	}

	private pre(parent: HTMLElement, text: string): void {
		const pre = parent.createEl('pre', { cls: 'antidian-trace-pre' });
		if (text.length <= PREVIEW_CHARS) {
			pre.setText(text);
			return;
		}
		pre.setText(`${text.slice(0, PREVIEW_CHARS)}…`);
		const more = parent.createEl('button', {
			cls: 'antidian-trace-more',
			text: `Show all ${formatCount(text.length, 'char')}`,
			attr: { type: 'button' },
		});
		more.onclick = () => {
			pre.setText(text);
			more.remove();
		};
	}

	private files(parent: HTMLElement, files: SentFile[]): void {
		const list = parent.createEl('ul', { cls: 'antidian-trace-files' });
		for (const file of files) {
			list.createEl('li', {
				text: `${file.name ?? 'Unnamed file'} · ${file.mimeType} · ${formatBytes(file.bytes)}`,
			});
		}
	}
}
