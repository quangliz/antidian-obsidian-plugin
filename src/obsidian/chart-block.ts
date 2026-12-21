import { App, MarkdownRenderChild } from 'obsidian';
import {
	BarController,
	BarElement,
	BubbleController,
	CategoryScale,
	Chart,
	type ChartConfiguration,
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
import { colorsPerValue, parseChartSpec, type ChartSpec } from '../core/charts/spec';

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
		const color = pick(i);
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

function chartConfig(spec: ChartSpec, theme: ChartTheme): ChartConfiguration {
	const radial = spec.type === 'radar' || spec.type === 'polarArea';
	const axes = !colorsPerValue(spec.type) || spec.type === 'polarArea';
	const scale = { grid: { color: theme.grid }, ticks: { color: theme.muted }, border: { color: theme.grid } };
	const defaults: Record<string, unknown> = {
		responsive: true,
		maintainAspectRatio: false,
		animation: false,
		color: theme.text,
		font: { family: theme.font },
		plugins: {
			legend: {
				display: spec.data.datasets.length > 1 || colorsPerValue(spec.type),
				labels: { color: theme.text },
			},
			...(spec.title ? { title: { display: true, text: spec.title, color: theme.text } } : {}),
		},
		...(axes
			? {
					scales: radial
						? { r: { ...scale, angleLines: { color: theme.grid }, pointLabels: { color: theme.muted }, ticks: { color: theme.muted, backdropColor: 'transparent' } } }
						: { x: scale, y: scale },
				}
			: {}),
	};
	return {
		type: spec.type,
		data: colorDatasets(spec, theme),
		options: merge(defaults, spec.options),
	} as ChartConfiguration;
}

/** One chart on the page: drawn when shown, redrawn when the theme changes, freed when unloaded. */
class ChartBlock extends MarkdownRenderChild {
	private chart: Chart | null = null;

	constructor(
		private readonly app: App,
		containerEl: HTMLElement,
		private readonly spec: ChartSpec,
	) {
		super(containerEl);
	}

	onload(): void {
		this.draw();
		this.registerEvent(this.app.workspace.on('css-change', () => this.draw()));
	}

	onunload(): void {
		this.chart?.destroy();
		this.chart = null;
	}

	private draw(): void {
		this.chart?.destroy();
		this.containerEl.empty();
		const frame = this.containerEl.createDiv({ cls: 'antidian-chart-frame' });
		frame.style.setProperty('--antidian-chart-height', `${this.spec.height}px`);
		const canvas = frame.createEl('canvas', { attr: { role: 'img', 'aria-label': this.spec.title ?? 'Chart' } });
		try {
			this.chart = new Chart(canvas, chartConfig(this.spec, readTheme(this.containerEl)));
		} catch (err) {
			this.chart = null;
			showError(this.containerEl, err instanceof Error ? err.message : String(err));
		}
	}
}

function showError(el: HTMLElement, message: string): void {
	el.empty();
	el.addClass('antidian-chart-invalid');
	el.createDiv({ cls: 'antidian-chart-error', text: `Can't draw this chart: ${message}` });
}

/** Draws an `achart` code block, in notes and in Antidian's answers. */
export function renderChartBlock(
	app: App,
	source: string,
	el: HTMLElement,
	ctx: { addChild(child: MarkdownRenderChild): void },
): void {
	el.addClass('antidian-chart');
	const parsed = parseChartSpec(source);
	if (!parsed.ok) {
		showError(el, parsed.error);
		el.createEl('pre', { cls: 'antidian-chart-source', text: source });
		return;
	}
	ctx.addChild(new ChartBlock(app, el, parsed.spec));
}
