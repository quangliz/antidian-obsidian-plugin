/**
 * Charts in answers and notes: an `achart` code block holds a Chart.js
 * config as JSON. This module checks it; drawing is in `src/obsidian/chart-block.ts`.
 * Pure, so the checks are unit-testable without Obsidian or a canvas.
 */

/** The code block language Antidian draws as a chart. */
export const CHART_FENCE = 'achart';

/** Chart types Chart.js draws without extra plugins. */
export const CHART_TYPES = ['bar', 'line', 'pie', 'doughnut', 'radar', 'polarArea', 'scatter', 'bubble'] as const;
export type ChartType = (typeof CHART_TYPES)[number];

/** Most values a chart draws, over all its datasets: more is not readable, and slow. */
export const MAX_CHART_POINTS = 5000;
export const DEFAULT_CHART_HEIGHT = 280;
const MIN_CHART_HEIGHT = 120;
const MAX_CHART_HEIGHT = 800;

export interface ChartDatasetSpec {
	data: unknown[];
	label?: string;
	/** A dataset can be drawn another way than the chart, e.g. a line over bars. */
	type?: ChartType;
	[key: string]: unknown;
}

/** A checked chart: what Chart.js gets, plus a title and height. */
export interface ChartSpec {
	type: ChartType;
	data: { labels?: unknown[]; datasets: ChartDatasetSpec[] };
	options: Record<string, unknown>;
	title?: string;
	/** Height in pixels; the width follows the page. */
	height: number;
}

export type ChartParseResult = { ok: true; spec: ChartSpec } | { ok: false; error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isChartType(value: unknown): value is ChartType {
	return typeof value === 'string' && (CHART_TYPES as readonly string[]).includes(value);
}

const TYPE_LIST = CHART_TYPES.join(', ');

/**
 * Reads an `achart` block. The block is model output or note text,
 * so only data comes through: JSON has no functions, and keys other than
 * `type`, `title`, `height`, `data`, and `options` (such as inline Chart.js
 * plugins) are dropped.
 */
export function parseChartSpec(source: string): ChartParseResult {
	const text = source.trim();
	if (!text) return { ok: false, error: 'The chart block is empty.' };
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch (err) {
		return { ok: false, error: `The chart is not valid JSON (${err instanceof Error ? err.message : String(err)}).` };
	}
	if (!isRecord(raw)) return { ok: false, error: 'The chart must be a JSON object with "type" and "data".' };
	if (!isChartType(raw.type)) {
		return { ok: false, error: `Unknown chart type ${JSON.stringify(raw.type ?? null)}. Use one of: ${TYPE_LIST}.` };
	}
	const data = raw.data;
	if (!isRecord(data) || !Array.isArray(data.datasets) || data.datasets.length === 0) {
		return { ok: false, error: 'The chart needs "data" with at least one dataset in "datasets".' };
	}
	if (data.labels !== undefined && !Array.isArray(data.labels)) {
		return { ok: false, error: '"labels" must be a list.' };
	}
	let points = 0;
	const datasets: ChartDatasetSpec[] = [];
	for (const [i, dataset] of data.datasets.entries()) {
		if (!isRecord(dataset) || !Array.isArray(dataset.data)) {
			return { ok: false, error: `Dataset ${i + 1} needs a "data" list.` };
		}
		if (dataset.type !== undefined && !isChartType(dataset.type)) {
			return { ok: false, error: `Dataset ${i + 1} has an unknown type. Use one of: ${TYPE_LIST}.` };
		}
		points += dataset.data.length;
		datasets.push(dataset as ChartDatasetSpec);
	}
	if (points > MAX_CHART_POINTS) {
		return { ok: false, error: `The chart has ${points} values; at most ${MAX_CHART_POINTS} can be drawn.` };
	}
	if (raw.options !== undefined && !isRecord(raw.options)) {
		return { ok: false, error: '"options" must be an object.' };
	}
	const height =
		typeof raw.height === 'number' && Number.isFinite(raw.height)
			? Math.min(MAX_CHART_HEIGHT, Math.max(MIN_CHART_HEIGHT, Math.round(raw.height)))
			: DEFAULT_CHART_HEIGHT;
	const title = typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : undefined;
	return {
		ok: true,
		spec: {
			type: raw.type,
			data: { ...(data.labels ? { labels: data.labels } : {}), datasets },
			options: isRecord(raw.options) ? raw.options : {},
			...(title ? { title } : {}),
			height,
		},
	};
}

/** Charts drawn one color per value (a slice), not one per dataset. */
export function colorsPerValue(type: ChartType): boolean {
	return type === 'pie' || type === 'doughnut' || type === 'polarArea';
}

/** What the agent is told about charts (part of its system prompt). */
export const CHART_PROMPT = `- When numbers are clearer as a chart (a trend, a comparison, shares of a whole), you may add one as a fenced code block with the language \`${CHART_FENCE}\` holding a Chart.js config as strict JSON: {"type": one of ${CHART_TYPES.map((t) => `"${t}"`).join(', ')}, "title"?: string, "data": {"labels": [...], "datasets": [{"label": string, "data": [...]}]}, "options"?: {...}}. Chart only data you have (from notes, tools, or the user), leave colors out (the user's theme supplies them), and keep the numbers in your text too. The chart is drawn in the chat and in notes, so it can go into a note. Draw diagrams as \`mermaid\` blocks and math with \`$...$\`.`;
