/**
 * Charts in answers and notes: an `achart` code block holds a Chart.js
 * config as JSON. This module checks it; drawing is in `src/obsidian/chart-block.ts`.
 * A block with `source` instead of `data` follows note data (see `source.ts`).
 * Pure, so the checks are unit-testable without Obsidian or a canvas.
 */
import { isRecord, parseChartQuery, type ChartQuery } from './source';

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

/** A line across the chart at a value to reach or stay under. */
export interface ChartGoal {
	value: number;
	label?: string;
}

interface ChartFrame {
	type: ChartType;
	goals?: ChartGoal[];
	options: Record<string, unknown>;
	title?: string;
	/** Height in pixels; the width follows the page. */
	height: number;
}

/** A checked chart: what Chart.js gets, plus a title and height. */
export interface ChartSpec extends ChartFrame {
	data: { labels?: unknown[]; datasets: ChartDatasetSpec[] };
}

/** A checked chart whose values are read from notes when it is drawn. */
export interface LiveChartSpec extends ChartFrame {
	query: ChartQuery;
}

export type ChartParseResult = { ok: true; spec: ChartSpec | LiveChartSpec } | { ok: false; error: string };

function isChartType(value: unknown): value is ChartType {
	return typeof value === 'string' && (CHART_TYPES as readonly string[]).includes(value);
}

const GOAL_TYPES: readonly ChartType[] = ['bar', 'line', 'scatter', 'bubble'];
const MAX_GOALS = 10;

/** Reads `goal`: a number, `{"value", "label"?}`, or a list of those. */
function parseGoals(raw: unknown, type: ChartType): ChartGoal[] | string {
	if (raw === undefined) return [];
	if (!GOAL_TYPES.includes(type)) return `"goal" works in ${GOAL_TYPES.join(', ')} charts only.`;
	const items: unknown[] = Array.isArray(raw) ? raw : [raw];
	if (items.length > MAX_GOALS) return `At most ${MAX_GOALS} goals can be drawn.`;
	const goals: ChartGoal[] = [];
	for (const item of items) {
		const value = isRecord(item) ? item.value : item;
		if (typeof value !== 'number' || !Number.isFinite(value)) return '"goal" must be a number, or {"value": 8, "label": "Target"}.';
		const label = isRecord(item) && typeof item.label === 'string' ? item.label.trim() : '';
		goals.push({ value, ...(label ? { label } : {}) });
	}
	return goals;
}

const TYPE_LIST = CHART_TYPES.join(', ');

/**
 * Reads an `achart` block. The block is model output or note text,
 * so only data comes through: JSON has no functions, and keys other than
 * `type`, `title`, `height`, `goal`, `data`, and `options` (such as inline
 * Chart.js plugins) are dropped. With a `source` in place of `data`, the
 * result has a `query` to fill in from the notes.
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
	if (raw.options !== undefined && !isRecord(raw.options)) {
		return { ok: false, error: '"options" must be an object.' };
	}
	const title = typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : undefined;
	const goals = parseGoals(raw.goal, raw.type);
	if (typeof goals === 'string') return { ok: false, error: goals };
	const frame: ChartFrame = {
		type: raw.type,
		...(goals.length > 0 ? { goals } : {}),
		options: isRecord(raw.options) ? raw.options : {},
		...(title ? { title } : {}),
		height:
			typeof raw.height === 'number' && Number.isFinite(raw.height)
				? Math.min(MAX_CHART_HEIGHT, Math.max(MIN_CHART_HEIGHT, Math.round(raw.height)))
				: DEFAULT_CHART_HEIGHT,
	};
	if (raw.source !== undefined) {
		if (raw.data !== undefined) return { ok: false, error: 'Use "data" or "source", not both.' };
		const parsed = parseChartQuery(raw, raw.type);
		return parsed.ok ? { ok: true, spec: { ...frame, query: parsed.query } } : parsed;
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
	return { ok: true, spec: { ...frame, data: { ...(data.labels ? { labels: data.labels } : {}), datasets } } };
}

/** Charts drawn one color per value (a slice), not one per dataset. */
export function colorsPerValue(type: ChartType): boolean {
	return type === 'pie' || type === 'doughnut' || type === 'polarArea';
}

/**
 * What the agent is told about charts (part of its system prompt): enough to
 * draw fixed numbers in an answer. The bundled `achart` skill has the rest.
 */
export const CHART_PROMPT = `- When numbers read better as a chart, add an \`${CHART_FENCE}\` code block: JSON {"type": ${CHART_TYPES.join('|')}, "title"?, "goal"?: number, "data": {"labels": [...], "datasets": [{"label", "data": [...]}]}, "options"? (Chart.js)}. It is drawn in chat and in notes. Chart only data you have, no colors, and keep the numbers in your text. To put a chart in a note, or change one, read the \`achart\` skill first: it explains charts that stay up to date with note properties, Dataview fields, or tables. Diagrams go in \`mermaid\` blocks, math in $...$.`;
