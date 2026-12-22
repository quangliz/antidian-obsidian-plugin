import {
	App,
	Component,
	debounce,
	type Editor,
	Keymap,
	type MarkdownPostProcessorContext,
	MarkdownRenderChild,
	MarkdownView,
	Menu,
	Notice,
	type TAbstractFile,
	TFile,
} from 'obsidian';
import {
	BarController,
	BarElement,
	BubbleController,
	CategoryScale,
	Chart,
	type ChartConfiguration,
	type Plugin as ChartPlugin,
	DoughnutController,
	Filler,
	Legend,
	LinearScale,
	LineController,
	LineElement,
	PieController,
	PointElement,
	PolarAreaController,
	RadarController,
	RadialLinearScale,
	ScatterController,
	ArcElement,
	Title,
	Tooltip,
	LogarithmicScale,
} from 'chart.js';
import { chartBlock, chartValues, findChartLines, NEW_CHART, parseChartJson, replaceChartBlock, type ValueTable } from '../core/charts/edit';
import type { ChartOrigin } from '../core/charts/rows';
import { type ChartGoal, colorsPerValue, parseChartSpec, type ChartSpec, type LiveChartSpec } from '../core/charts/spec';
import { ChartEditorModal } from './chart-editor-modal';
import { addChartMenuItems } from './chart-menu';
import { chartReadsFile, loadChartData } from './chart-source';

Chart.register(
	BarController,
	BarElement,
	BubbleController,
	CategoryScale,
	DoughnutController,
	Filler,
	Legend,
	LinearScale,
	LogarithmicScale,
	LineController,
	LineElement,
	PieController,
	PointElement,
	PolarAreaController,
	RadarController,
	RadialLinearScale,
	ScatterController,
	ArcElement,
	Title,
	Tooltip,
);

/** Theme colors charts take their series colors from, in order. */
const PALETTE_VARS = [
	'--color-blue',
	'--color-orange',
	'--color-green',
	'--color-purple',
	'--color-red',
	'--color-cyan',
	'--color-yellow',
	'--color-pink',
];
const FALLBACK_PALETTE = ['#4c8bf5', '#e8833a', '#3fa45b', '#9b6bdf', '#e05252', '#2bb3c0', '#d4a72c', '#d660a6'];

interface ChartTheme {
	palette: string[];
	text: string;
	muted: string;
	grid: string;
	font: string;
}

/** Theme colors, from the body: a block being rendered is often not on the page yet. */
function readTheme(el: HTMLElement): ChartTheme {
	const style = getComputedStyle(el.isConnected ? el : el.doc.body);
	const css = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
	return {
		palette: PALETTE_VARS.map((name, i) => css(name, FALLBACK_PALETTE[i] ?? '#888888')),
		text: css('--text-normal', '#333333'),
		muted: css('--text-muted', '#777777'),
		grid: css('--background-modifier-border', 'rgba(128,128,128,0.25)'),
		font: css('--font-interface', 'sans-serif'),
	};
}

/** `color` at the given opacity, as `rgba(...)`; the canvas normalizes any CSS color. */
function withAlpha(color: string, alpha: number): string {
	const ctx = activeDocument.createElement('canvas').getContext('2d');
	if (!ctx) return color;
	ctx.fillStyle = '#000000';
	ctx.fillStyle = color;
	const normalized = String(ctx.fillStyle);
	const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(normalized);
	if (hex) {
		const [r, g, b] = [hex[1], hex[2], hex[3]].map((h) => parseInt(h ?? '0', 16));
		return `rgba(${r}, ${g}, ${b}, ${alpha})`;
	}
	const rgba = /^rgba?\(([^,]+),([^,]+),([^,)]+)/i.exec(normalized);
	return rgba ? `rgba(${rgba[1]?.trim()}, ${rgba[2]?.trim()}, ${rgba[3]?.trim()}, ${alpha})` : color;
}

/** Puts theme colors on datasets that have none. */
function colorDatasets(spec: ChartSpec, theme: ChartTheme): ChartSpec['data'] {
	const pick = (i: number) => theme.palette[i % theme.palette.length] ?? '#888888';
	const datasets = spec.data.datasets.map((dataset, i) => {
		const own = { ...dataset };
		const type = dataset.type ?? spec.type;
		if (colorsPerValue(type)) {
			const colors = dataset.data.map((_, j) => pick(j));
			own.backgroundColor ??= colors.map((c) => withAlpha(c, 0.85));
			own.borderColor ??= 'transparent';
			return own;
		}
		// An average over bars of its own color would be lost in them.
		const color = dataset.overBars ? theme.text : pick(typeof dataset.colorIndex === 'number' ? dataset.colorIndex : i);
		own.borderColor ??= color;
		own.backgroundColor ??= withAlpha(color, type === 'line' || type === 'radar' ? 0.15 : 0.7);
		if (type === 'line') {
			own.pointBackgroundColor ??= color;
			own.borderWidth ??= 2;
		}
		return own;
	});
	return { ...spec.data, datasets };
}

/** Deep merge for plain objects; `over` wins. */
function merge(base: Record<string, unknown>, over: Record<string, unknown>): Record<string, unknown> {
	const out: Record<string, unknown> = { ...base };
	for (const [key, value] of Object.entries(over)) {
		const prev = out[key];
		out[key] =
			value && typeof value === 'object' && !Array.isArray(value) && prev && typeof prev === 'object' && !Array.isArray(prev)
				? merge(prev as Record<string, unknown>, value as Record<string, unknown>)
				: value;
	}
	return out;
}

/** Draws the goal lines across the whole chart, each with its label at the end. */
function goalLines(goals: readonly ChartGoal[], horizontal: boolean, theme: ChartTheme): ChartPlugin {
	return {
		id: 'antidian-goals',
		afterDatasetsDraw(chart) {
			const scale = chart.scales[horizontal ? 'x' : 'y'];
			if (!scale) return;
			const { ctx, chartArea: area } = chart;
			ctx.save();
			ctx.strokeStyle = theme.muted;
			ctx.fillStyle = theme.text;
			ctx.lineWidth = 1.5;
			ctx.setLineDash([4, 4]);
			ctx.font = `11px ${theme.font}`;
			for (const goal of goals) {
				const at = scale.getPixelForValue(goal.value);
				if (!Number.isFinite(at) || at < (horizontal ? area.left : area.top) - 1 || at > (horizontal ? area.right : area.bottom) + 1) continue;
				ctx.beginPath();
				ctx.moveTo(horizontal ? at : area.left, horizontal ? area.top : at);
				ctx.lineTo(horizontal ? at : area.right, horizontal ? area.bottom : at);
				ctx.stroke();
				if (!goal.label) continue;
				// Beside the line, on the side with room.
				if (horizontal) {
					const left = at > (area.left + area.right) / 2;
					ctx.textAlign = left ? 'right' : 'left';
					ctx.textBaseline = 'top';
					ctx.fillText(goal.label, at + (left ? -4 : 4), area.top + 2);
				} else {
					const below = at - area.top < 16;
					ctx.textAlign = 'right';
					ctx.textBaseline = below ? 'top' : 'bottom';
					ctx.fillText(goal.label, area.right - 4, at + (below ? 3 : -3));
				}
			}
			ctx.restore();
		},
	};
}

/** What a click on a value opens. */
type OpenValue = (dataset: number, index: number, event: MouseEvent) => void;

function chartConfig(spec: ChartSpec, theme: ChartTheme, open?: { has(dataset: number, index: number): boolean; run: OpenValue }): ChartConfiguration {
	const radial = spec.type === 'radar' || spec.type === 'polarArea';
	const axes = !colorsPerValue(spec.type) || spec.type === 'polarArea';
	const scale = { grid: { color: theme.grid }, ticks: { color: theme.muted }, border: { color: theme.grid } };
	const goals = spec.goals ?? [];
	const horizontal = spec.options.indexAxis === 'y';
	const values = goals.map((g) => g.value);
	// Room for the goals, also when every value stays on one side of them.
	const valueScale = goals.length > 0 ? { ...scale, suggestedMin: Math.min(...values), suggestedMax: Math.max(...values) } : scale;
	const rightAxis = spec.data.datasets.some((d) => d.yAxisID === 'y2');
	const defaults: Record<string, unknown> = {
		animation: false,
		color: theme.text,
		font: { family: theme.font },
		plugins: {
			legend: {
				display: spec.data.datasets.length > 1 || colorsPerValue(spec.type),
				labels: {
					color: theme.text,
					// As written: Chart.js would sort by what is drawn in front.
					sort: (a: { datasetIndex?: number }, b: { datasetIndex?: number }) => (a.datasetIndex ?? 0) - (b.datasetIndex ?? 0),
				},
			},
			...(spec.title ? { title: { display: true, text: spec.title, color: theme.text } } : {}),
		},
		...(axes
			? {
					scales: radial
						? { r: { ...scale, angleLines: { color: theme.grid }, pointLabels: { color: theme.muted }, ticks: { color: theme.muted, backdropColor: 'transparent' } } }
						: {
								x: horizontal ? valueScale : scale,
								y: horizontal ? scale : valueScale,
								...(rightAxis ? { y2: { ...scale, position: 'right', grid: { drawOnChartArea: false } } } : {}),
							},
				}
			: {}),
	};
	const clicks: ChartConfiguration['options'] = open
		? {
				onClick: (event, elements) => {
					const hit = elements[0];
					if (hit && event.native) open.run(hit.datasetIndex, hit.index, event.native as MouseEvent);
				},
				onHover: (_, elements, chart) => {
					const hit = elements[0];
					chart.canvas.toggleClass('is-clickable', !!hit && open.has(hit.datasetIndex, hit.index));
				},
			}
		: {};
	return {
		type: spec.type,
		data: colorDatasets(spec, theme),
		// `ChartBlock` sizes the chart (see `draw`).
		options: { ...merge(defaults, spec.options), responsive: false, maintainAspectRatio: false, ...clicks },
		plugins: goals.length > 0 ? [goalLines(goals, horizontal, theme)] : [],
	} as ChartConfiguration;
}

/** One chart on the page: drawn when shown, redrawn when the theme changes, freed when unloaded. */
class ChartBlock extends MarkdownRenderChild {
	private chart: Chart | null = null;
	private sizeObserver: ResizeObserver | null = null;

	constructor(
		protected readonly app: App,
		containerEl: HTMLElement,
		protected spec: ChartSpec | null,
	) {
		super(containerEl);
	}

	onload(): void {
		this.draw();
		this.registerEvent(this.app.workspace.on('css-change', () => this.draw()));
	}

	onunload(): void {
		this.clear();
	}

	get title(): string | undefined {
		return this.spec?.title;
	}

	/** What is drawn, or null while there is no chart to see. */
	canvas(): HTMLCanvasElement | null {
		return this.chart?.canvas ?? null;
	}

	values(): ValueTable | null {
		return this.spec ? chartValues(this.spec.data, this.spec.type, this.labelName()) : null;
	}

	/** Heading for the labels in the table of values. */
	protected labelName(): string | undefined {
		return undefined;
	}

	/** Click handling, for charts that know where their values come from. */
	protected opener(): Parameters<typeof chartConfig>[2] {
		return undefined;
	}

	protected clear(): void {
		this.sizeObserver?.disconnect();
		this.sizeObserver = null;
		this.chart?.destroy();
		this.chart = null;
	}

	protected draw(): void {
		if (!this.spec) return;
		this.clear();
		this.containerEl.empty();
		this.containerEl.removeClass('antidian-chart-invalid');
		const frame = this.containerEl.createDiv({ cls: 'antidian-chart-frame' });
		frame.style.setProperty('--antidian-chart-height', `${this.spec.height}px`);
		const canvas = frame.createEl('canvas', { attr: { role: 'img', 'aria-label': this.spec.title ?? 'Chart' } });
		try {
			this.chart = new Chart(canvas, chartConfig(this.spec, readTheme(this.containerEl), this.opener()));
			// Chart.js's own `responsive` loses the drawing when Obsidian takes a block
			// out of the page and puts it back while a resize is waiting for its frame.
			this.sizeObserver = new ResizeObserver((entries) => {
				const { width, height } = entries[entries.length - 1]?.contentRect ?? { width: 0, height: 0 };
				if (width > 0 && height > 0) this.chart?.resize(width, height);
			});
			this.sizeObserver.observe(frame);
		} catch (err) {
			this.chart = null;
			showError(this.containerEl, err instanceof Error ? err.message : String(err));
		}
	}
}

/** Wait after a note changes, so a run of edits redraws the chart once. */
const REFRESH_DELAY_MS = 500;
/** How often a chart with a moving time range checks whether a new day began. */
const DAY_CHECK_MS = 10 * 60 * 1000;
/** Notes listed for a value that several notes add up to. */
const MAX_LISTED_NOTES = 30;

/** A chart with a `source`: reads its values from the vault, again whenever the notes it reads change. */
class LiveChartBlock extends ChartBlock {
	/** What is shown, to leave the chart alone when a change didn't touch its values. */
	private shown = '';
	/** Rows and values the chart leaves out, said below it. */
	private leftOut: string[] = [];
	private origins: ChartOrigin[][][] = [];
	/** Numbers the reads, so a slow one can't replace a newer one; unloading ends them all. */
	private reads = 0;
	private readonly scheduleRefresh = debounce(() => void this.refresh(), REFRESH_DELAY_MS, true);

	constructor(
		app: App,
		containerEl: HTMLElement,
		private readonly live: LiveChartSpec,
		private readonly sourcePath: string,
	) {
		super(app, containerEl, null);
	}

	onload(): void {
		super.onload();
		const { metadataCache, vault } = this.app;
		const onFile = (file: TAbstractFile) => {
			if (chartReadsFile(this.app, this.live, this.sourcePath, file.path)) this.scheduleRefresh();
		};
		this.registerEvent(metadataCache.on('changed', onFile));
		// Notes indexed after the chart was drawn, such as while Obsidian starts.
		this.registerEvent(metadataCache.on('resolved', () => this.scheduleRefresh()));
		// Renames and deletions can also move notes out of the source, or change where a link leads.
		this.registerEvent(vault.on('rename', () => this.scheduleRefresh()));
		this.registerEvent(vault.on('delete', () => this.scheduleRefresh()));
		if (this.live.query.last) this.registerInterval(window.setInterval(() => this.scheduleRefresh(), DAY_CHECK_MS));
		void this.refresh();
	}

	onunload(): void {
		this.reads++;
		this.scheduleRefresh.cancel();
		super.onunload();
	}

	protected draw(): void {
		super.draw();
		if (!this.spec || this.leftOut.length === 0) return;
		this.containerEl.createDiv({ cls: 'antidian-chart-note', text: `Left out: ${this.leftOut.join(', ')}.` });
	}

	protected labelName(): string {
		return this.live.query.by ?? this.live.query.x;
	}

	protected opener(): Parameters<typeof chartConfig>[2] {
		const at = (dataset: number, index: number) => this.origins[dataset]?.[index] ?? [];
		return {
			has: (dataset, index) => at(dataset, index).length > 0,
			run: (dataset, index, event) => openOrigins(this.app, at(dataset, index), event),
		};
	}

	private async refresh(): Promise<void> {
		const read = ++this.reads;
		const result = await loadChartData(this.app, this.live, this.sourcePath).catch((err: unknown) => ({
			ok: false as const,
			error: err instanceof Error ? err.message : String(err),
		}));
		if (read !== this.reads) return;
		// Where the values come from can change without the values: a renamed note, or lines added above a table.
		this.origins = result.ok ? result.origins : [];
		const shown = JSON.stringify(result.ok ? { ...result, origins: null } : result);
		if (shown === this.shown) return;
		this.shown = shown;
		if (!result.ok) {
			this.spec = null;
			this.clear();
			showError(this.containerEl, result.error);
			return;
		}
		const { type, title, height, options, goals } = this.live;
		const count = (n: number, one: string, many: string) => (n > 0 ? [n === 1 ? `1 ${one}` : `${n} ${many}`] : []);
		this.leftOut = [
			...count(result.skipped, 'value that is not a number', 'values that are not numbers'),
			...count(result.undated, 'label without a date', 'labels without a date'),
		];
		this.spec = { type, title, height, options, goals, data: result.data };
		this.draw();
	}
}

/** Opens the note (and line) behind a value, or lists them when there are several. */
function openOrigins(app: App, origins: readonly ChartOrigin[], event: MouseEvent): void {
	const open = (origin: ChartOrigin, evt: MouseEvent | KeyboardEvent) => {
		const file = app.vault.getAbstractFileByPath(origin.path);
		if (!(file instanceof TFile)) return;
		const state = origin.line === undefined ? undefined : { eState: { line: origin.line } };
		void app.workspace.getLeaf(Keymap.isModEvent(evt)).openFile(file, state);
	};
	const unique = [...new Map(origins.map((o) => [`${o.path}\n${o.line ?? ''}`, o])).values()];
	const [first] = unique;
	if (!first) return;
	if (unique.length === 1) {
		open(first, event);
		return;
	}
	const nameOf = ({ path, line }: ChartOrigin) =>
		(path.split('/').pop() ?? path).replace(/\.md$/, '') + (line === undefined ? '' : `, line ${line + 1}`);
	const menu = new Menu();
	for (const origin of unique.slice(0, MAX_LISTED_NOTES)) {
		menu.addItem((item) => item.setTitle(nameOf(origin)).setIcon('file-text').onClick((evt) => open(origin, evt)));
	}
	if (unique.length > MAX_LISTED_NOTES) {
		menu.addItem((item) => item.setTitle(`${unique.length - MAX_LISTED_NOTES} more`).setDisabled(true));
	}
	menu.showAtMouseEvent(event);
}

function showError(el: HTMLElement, message: string): void {
	el.empty();
	el.addClass('antidian-chart-invalid');
	el.createDiv({ cls: 'antidian-chart-error', text: `Can't draw this chart: ${message}` });
}

type ChartContext = Pick<MarkdownPostProcessorContext, 'sourcePath' | 'addChild' | 'getSectionInfo'>;

/** Draws an `achart` code block, in notes and in Antidian's answers. */
export function renderChartBlock(app: App, source: string, el: HTMLElement, ctx: ChartContext): void {
	const block = drawChart(app, source, el, ctx.sourcePath, (child) => ctx.addChild(child));
	el.addEventListener('contextmenu', (event) => {
		// Answers have no section in a note, so there is nothing to write an edit to.
		const section = ctx.getSectionInfo(el);
		const file = app.vault.getAbstractFileByPath(ctx.sourcePath);
		const raw = parseChartJson(source);
		const editable = section && raw && file instanceof TFile;
		if (!block && !editable) return;
		const menu = new Menu();
		if (block) addChartMenuItems(app, menu, block, ctx.sourcePath);
		if (editable) {
			menu.addItem((item) =>
				item
					.setTitle('Edit chart')
					.setIcon('sliders-horizontal')
					.onClick(() => editChart(app, raw, ctx.sourcePath, (json) => writeChart(app, file, source, json, section.lineStart))),
			);
		}
		event.preventDefault();
		event.stopPropagation();
		menu.showAtMouseEvent(event);
	});
}

function drawChart(
	app: App,
	source: string,
	el: HTMLElement,
	sourcePath: string,
	addChild: (child: MarkdownRenderChild) => void,
): ChartBlock | null {
	el.addClass('antidian-chart');
	const parsed = parseChartSpec(source);
	if (!parsed.ok) {
		showError(el, parsed.error);
		el.createEl('pre', { cls: 'antidian-chart-source', text: source });
		return null;
	}
	const { spec } = parsed;
	const block = 'query' in spec ? new LiveChartBlock(app, el, spec, sourcePath) : new ChartBlock(app, el, spec);
	addChild(block);
	return block;
}

/** Opens the chart form; `save` gets the new JSON and says whether it was written. */
function editChart(app: App, raw: Record<string, unknown>, sourcePath: string, save: (json: string) => Promise<boolean>, isNew = false): void {
	new ChartEditorModal(app, {
		raw,
		sourcePath,
		isNew,
		save,
		preview: (el, json) => {
			const component = new Component();
			component.load();
			drawChart(app, json, el, sourcePath, (child) => component.addChild(child));
			return () => component.unload();
		},
	}).open();
}

/** Puts new JSON in the chart's block: through the editor when the note is being edited, so it can be undone there. */
async function writeChart(app: App, file: TFile, before: string, json: string, line: number): Promise<boolean> {
	const views = app.workspace.getLeavesOfType('markdown').map((leaf) => leaf.view);
	const view = views.find((v): v is MarkdownView => v instanceof MarkdownView && v.file === file && v.getMode() === 'source');
	let written = false;
	if (view) {
		const at = findChartLines(view.editor.getValue(), before, line);
		if (at) {
			view.editor.replaceRange(`${json}\n`, { line: at.from, ch: 0 }, { line: at.to, ch: 0 });
			written = true;
		}
	} else {
		await app.vault.process(file, (text) => {
			const next = replaceChartBlock(text, before, json, line);
			written = next !== null;
			return next ?? text;
		});
	}
	if (!written) new Notice('The chart was not saved: its block changed, or is inside a list or quote. Edit it in the note.');
	return written;
}

/** Opens the chart form for a new chart, put at the cursor. */
export function insertChart(app: App, editor: Editor, sourcePath: string): void {
	const save = (json: string) => {
		const { line, ch } = editor.getCursor();
		// A code block starts on a line of its own.
		editor.replaceSelection(`${ch > 0 && editor.getLine(line).trim() ? '\n\n' : ''}${chartBlock(json)}\n`);
		return Promise.resolve(true);
	};
	editChart(app, NEW_CHART, sourcePath, save, true);
}
