import { AbstractInputSuggest, type App, debounce, TFolder } from 'obsidian';
import { applyDraft, type ChartDraft, draftOf, formatChartJson } from '../core/charts/edit';
import { CHART_PERIODS } from '../core/charts/dates';
import { CHART_AGGREGATES } from '../core/charts/source';
import { CHART_TYPES, parseChartSpec } from '../core/charts/spec';
import { type ChartColumn, chartColumns } from './chart-source';
import { AntidianModal, createButton } from './views/ui';

export interface ChartEditorOptions {
	/** The block's JSON; what the form doesn't show is kept. */
	raw: Record<string, unknown>;
	/** The note the chart is in: links and `"#^id"` tables resolve from it. */
	sourcePath: string;
	isNew: boolean;
	/** Draws a chart block into `el`; the result removes it. */
	preview(el: HTMLElement, json: string): () => void;
	/** Writes the block; false keeps the form open. */
	save(json: string): Promise<boolean>;
}

const TYPE_NAMES: Record<string, string> = {
	bar: 'Bar',
	line: 'Line',
	pie: 'Pie',
	doughnut: 'Doughnut',
	radar: 'Radar',
	polarArea: 'Polar area',
	scatter: 'Scatter',
	bubble: 'Bubble',
};
const AGGREGATE_NAMES: Record<string, string> = { sum: 'Sum', avg: 'Average', min: 'Lowest', max: 'Highest', count: 'Count' };
const GOAL_TYPES = ['bar', 'line', 'scatter', 'bubble'];
const PREVIEW_DELAY_MS = 300;
const MAX_CHIPS = 40;
const MAX_SUGGESTIONS = 50;

const capitalized = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** Suggests from a list while typing; anything else can still be typed. */
class ListSuggest extends AbstractInputSuggest<string> {
	constructor(
		app: App,
		private readonly input: HTMLInputElement,
		private readonly items: () => string[],
	) {
		super(app, input);
	}

	protected getSuggestions(query: string): string[] {
		const wanted = query.trim().toLowerCase();
		return this.items()
			.filter((item) => item.toLowerCase().includes(wanted))
			.slice(0, MAX_SUGGESTIONS);
	}

	renderSuggestion(value: string, el: HTMLElement): void {
		el.setText(value);
	}

	selectSuggestion(value: string): void {
		this.setValue(value);
		this.input.trigger('input');
		this.close();
	}
}

/** Links to the tables in the vault, by block ID or the heading above; those of the chart's own note first. */
function tableLinks(app: App, sourcePath: string): string[] {
	const own: string[] = [];
	const others: string[] = [];
	for (const file of app.vault.getMarkdownFiles()) {
		const cache = app.metadataCache.getFileCache(file);
		for (const section of cache?.sections ?? []) {
			if (section.type !== 'table') continue;
			const line = section.position.start.line;
			const heading = cache?.headings?.filter((h) => h.position.start.line < line).pop()?.heading;
			const place = section.id ? `^${section.id}` : heading?.replace(/[#^|[\]]/g, ' ').trim();
			if (file.path === sourcePath) own.push(place ? `#${place}` : app.metadataCache.fileToLinktext(file, sourcePath, true));
			else others.push(app.metadataCache.fileToLinktext(file, sourcePath, true) + (place ? `#${place}` : ''));
		}
	}
	return [...new Set([...own, ...others.sort((a, b) => a.localeCompare(b))])];
}

/** Edits an `achart` block as a form, with the chart drawn above it. */
export class ChartEditorModal extends AntidianModal {
	private readonly draft: ChartDraft;
	private columns: ChartColumn[] = [];
	private columnsFor = '';
	private formEl!: HTMLElement;
	private chipsEl: HTMLElement | null = null;
	private previewEl!: HTMLElement;
	private saveBtn!: HTMLButtonElement;
	private removePreview: (() => void) | null = null;
	private readonly refresh = debounce(() => void this.update(), PREVIEW_DELAY_MS, true);

	constructor(
		app: App,
		private readonly opts: ChartEditorOptions,
	) {
		super(app, {
			icon: 'chart-line',
			title: opts.isNew ? 'Insert chart' : 'Edit chart',
			cls: 'antidian-chart-editor-modal',
		});
		this.draft = draftOf(opts.raw);
	}

	onOpen(): void {
		this.buildFrame();
		this.previewEl = this.bodyEl.createDiv({ cls: 'antidian-chart-editor-preview' });
		this.formEl = this.bodyEl.createDiv({ cls: 'antidian-chart-editor-form' });
		createButton(this.footerEl, { text: 'Cancel', variant: 'ghost', onClick: () => this.close() });
		this.saveBtn = createButton(this.footerEl, {
			text: this.opts.isNew ? 'Insert' : 'Save',
			variant: 'primary',
			onClick: () => void this.save(),
		});
		this.renderForm();
		void this.update();
	}

	onClose(): void {
		this.refresh.cancel();
		this.removePreview?.();
		this.removePreview = null;
		super.onClose();
	}

	private json(): string {
		return formatChartJson(applyDraft(this.opts.raw, this.draft));
	}

	private async save(): Promise<void> {
		const json = this.json();
		if (!parseChartSpec(json).ok) return;
		if (await this.opts.save(json)) this.close();
	}

	/** Draws the chart again, and the columns to choose from when the source changed. */
	private async update(): Promise<void> {
		const { draft } = this;
		const json = this.json();
		this.saveBtn.disabled = !parseChartSpec(json).ok;
		this.removePreview?.();
		this.previewEl.empty();
		if (draft.kind === 'table' && !draft.table.trim()) this.hint('Choose a table.');
		else if (draft.kind !== 'data' && draft.y.length === 0 && draft.aggregate !== 'count') this.hint('Choose the values to draw.');
		else this.removePreview = this.opts.preview(this.previewEl.createDiv(), json);

		if (draft.kind === 'data') return;
		const { source } = applyDraft(this.opts.raw, draft);
		const key = JSON.stringify(source);
		if (key === this.columnsFor) return;
		this.columnsFor = key;
		const columns = await chartColumns(this.app, source, this.opts.sourcePath);
		if (key !== this.columnsFor) return;
		this.columns = columns;
		this.renderChips();
	}

	private hint(text: string): void {
		this.removePreview = null;
		this.previewEl.createDiv({ cls: 'antidian-chart-editor-hint', text });
	}

	/** Changes the draft; `rebuild` when other fields come or go with it. */
	private change(values: Partial<ChartDraft>, rebuild = false): void {
		Object.assign(this.draft, values);
		if (rebuild) this.renderForm();
		this.refresh();
	}

	private field(label: string, wide = false): HTMLElement {
		const el = this.formEl.createEl('label', { cls: ['antidian-chart-editor-field', ...(wide ? ['is-wide'] : [])] });
		el.createSpan({ cls: 'antidian-chart-editor-label', text: label });
		return el;
	}

	private text(label: string, value: string, onChange: (value: string) => void, placeholder = '', wide = false): HTMLInputElement {
		const input = this.field(label, wide).createEl('input', { type: 'text', value, placeholder });
		input.addEventListener('input', () => onChange(input.value));
		return input;
	}

	private select(label: string, value: string, options: [value: string, name: string][], onChange: (value: string) => void): void {
		const select = this.field(label).createEl('select', { cls: 'dropdown' });
		for (const [option, name] of options) select.createEl('option', { value: option, text: name });
		select.value = value;
		select.addEventListener('change', () => onChange(select.value));
	}

	private renderForm(): void {
		const { draft } = this;
		this.formEl.empty();
		this.chipsEl = null;
		const live = draft.kind !== 'data';
		const types = CHART_TYPES.filter((type) => !live || type !== 'bubble');
		this.select('Type', draft.type, types.map((type) => [type, TYPE_NAMES[type] ?? type]), (type) => this.change({ type }, true));
		this.text('Title', draft.title, (title) => this.change({ title }));

		const kinds: [string, string][] = [
			['notes', 'Note properties'],
			['table', 'Markdown table'],
		];
		// Fixed numbers are edited in the note, so only a chart that has them can keep them.
		if (this.opts.raw.data !== undefined) kinds.unshift(['data', 'Fixed values']);
		this.select('Values from', draft.kind, kinds, (kind) => this.change({ kind: kind as ChartDraft['kind'] }, true));
		if (draft.goal !== null && GOAL_TYPES.includes(draft.type)) {
			this.text('Goal line', draft.goal, (goal) => this.change({ goal }), 'None');
		}
		if (!live) return;

		if (draft.kind === 'table') {
			const input = this.text('Table', draft.table, (table) => this.change({ table }), 'Budget#^expenses', true);
			const links = tableLinks(this.app, this.opts.sourcePath);
			new ListSuggest(this.app, input, () => links);
		} else {
			const folder = this.text('Folder', draft.folder, (value) => this.change({ folder: value }), 'Whole vault');
			new ListSuggest(this.app, folder, () =>
				this.app.vault
					.getAllLoadedFiles()
					.filter((file): file is TFolder => file instanceof TFolder && !file.isRoot())
					.map((file) => file.path)
					.sort((a, b) => a.localeCompare(b)),
			);
			this.text('Tag', draft.tag, (tag) => this.change({ tag }), 'Any');
		}

		const x = this.text(draft.type === 'scatter' ? 'Horizontal values' : 'Labels', draft.x, (value) => this.change({ x: value }));
		new ListSuggest(this.app, x, () => this.columns.map((c) => c.name));
		const y = this.text(
			'Values',
			draft.y.join(', '),
			(value) => {
				this.change({ y: value.split(',').map((name) => name.trim()).filter(Boolean) });
				this.renderChips();
			},
			'Choose below',
		);
		this.chipsEl = this.formEl.createDiv({ cls: 'antidian-chart-editor-chips is-wide' });
		this.chipsEl.addEventListener('click', () => {
			y.value = this.draft.y.join(', ');
		});
		this.renderChips();

		if (draft.type !== 'scatter') {
			const none: [string, string] = ['', 'None'];
			this.select('Combine same labels', draft.aggregate, [none, ...CHART_AGGREGATES.map((a): [string, string] => [a, AGGREGATE_NAMES[a] ?? a])], (aggregate) =>
				this.change({ aggregate }),
			);
			this.select('Group dates by', draft.by, [none, ...CHART_PERIODS.map((p): [string, string] => [p, capitalized(p)])], (by) =>
				// Dates can't be grouped without saying how their values combine.
				this.change({ by, ...(by && !this.draft.aggregate ? { aggregate: 'sum' } : {}) }, true),
			);
			this.text('Time range', draft.last, (last) => this.change({ last }), 'All, or such as 30 days');
		}
		if (draft.kind === 'notes') {
			const field = this.field('Inline fields (key:: value)');
			const toggle = field.createEl('input', { type: 'checkbox' });
			toggle.checked = draft.inlineFields;
			toggle.addEventListener('change', () => this.change({ inlineFields: toggle.checked }));
		}
	}

	/** Columns holding numbers, to switch on and off. */
	private renderChips(): void {
		const el = this.chipsEl;
		if (!el) return;
		el.empty();
		const { y } = this.draft;
		const names = [...new Set([...y, ...this.columns.filter((c) => c.numeric).map((c) => c.name)])].slice(0, MAX_CHIPS);
		for (const name of names) {
			const on = y.includes(name);
			const chip = el.createEl('button', {
				cls: ['antidian-chart-editor-chip', ...(on ? ['is-on'] : [])],
				text: name,
				attr: { type: 'button', 'aria-pressed': String(on) },
			});
			chip.addEventListener('click', () => {
				this.change({ y: on ? this.draft.y.filter((n) => n !== name) : [...this.draft.y, name] });
				this.renderChips();
			});
		}
		el.toggle(names.length > 0);
	}
}
