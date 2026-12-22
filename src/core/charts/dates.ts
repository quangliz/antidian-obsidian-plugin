/**
 * Calendar arithmetic for charts: reading a label's date, moving windows
 * (`last`), and week, month, quarter, and year groups (`by`). Pure. Days are
 * counted from 1970-01-01 without a time zone, so clock changes don't matter.
 */

export const CHART_PERIODS = ['day', 'week', 'month', 'quarter', 'year'] as const;
export type ChartPeriod = (typeof CHART_PERIODS)[number];

export interface ChartWindow {
	count: number;
	unit: 'day' | 'week' | 'month' | 'year';
}

const DAY_MS = 86_400_000;
const MONTHS: Record<Exclude<ChartPeriod, 'day' | 'week'>, number> = { month: 1, quarter: 3, year: 12 };

const dayOf = (year: number, month0: number, date: number): number => Date.UTC(year, month0, date) / DAY_MS;
const pad = (n: number): string => String(n).padStart(2, '0');

function partsOf(day: number): { year: number; month0: number; date: number } {
	const d = new Date(day * DAY_MS);
	return { year: d.getUTCFullYear(), month0: d.getUTCMonth(), date: d.getUTCDate() };
}

/** The local calendar day of a moment. */
export function localDay(ms: number): number {
	const d = new Date(ms);
	return dayOf(d.getFullYear(), d.getMonth(), d.getDate());
}

export function formatDay(day: number): string {
	const { year, month0, date } = partsOf(day);
	return `${year}-${pad(month0 + 1)}-${pad(date)}`;
}

/** The day a label starts with: `2026-12-22`, `2026-12-22 Tuesday`, `20261222`, or `2026-12` (its first day). */
export function parseDay(label: string): number | null {
	const m = /^(\d{4})-(\d{2})(?:-(\d{2})(?!\d)|(?![\d-]))/.exec(label) ?? /^(\d{4})(\d{2})(\d{2})(?!\d)/.exec(label);
	if (!m) return null;
	const [year, month, date] = [Number(m[1]), Number(m[2]), Number(m[3] ?? 1)];
	const day = dayOf(year, month - 1, date);
	const back = partsOf(day);
	return back.month0 === month - 1 && back.date === date ? day : null;
}

/** Reads `last`: `"30 days"`, `"12w"`, `"6 months"`, `"1 year"`. */
export function parseWindow(value: unknown): ChartWindow | null {
	const m = typeof value === 'string' ? /^\s*(\d{1,4})\s*(d|days?|w|weeks?|m|months?|y|years?)\s*$/i.exec(value) : null;
	const count = Number(m?.[1] ?? 0);
	if (!m || count < 1) return null;
	const units = { d: 'day', w: 'week', m: 'month', y: 'year' } as const;
	return { count, unit: units[(m[2] ?? 'd').charAt(0).toLowerCase() as keyof typeof units] };
}

/** `day` moved by whole months, kept inside the target month. */
function addMonths(day: number, months: number): number {
	const { year, month0, date } = partsOf(day);
	const lastDate = partsOf(dayOf(year, month0 + months + 1, 0)).date;
	return dayOf(year, month0 + months, Math.min(date, lastDate));
}

/** First day of the period a day is in; weeks start on Monday. */
export function periodStart(day: number, by: ChartPeriod): number {
	if (by === 'day') return day;
	// 1970-01-01 was a Thursday.
	if (by === 'week') return day - ((((day + 3) % 7) + 7) % 7);
	const { year, month0 } = partsOf(day);
	return dayOf(year, month0 - (month0 % MONTHS[by]), 1);
}

export function addPeriods(start: number, by: ChartPeriod, count: number): number {
	if (by === 'day') return start + count;
	if (by === 'week') return start + 7 * count;
	return addMonths(start, MONTHS[by] * count);
}

/** `2026-12-22`, `2026-W52` (ISO week), `2026-12`, `2026-Q4`, or `2026`. */
export function periodLabel(start: number, by: ChartPeriod): string {
	if (by === 'day') return formatDay(start);
	if (by === 'week') {
		// An ISO week belongs to the year its Thursday is in.
		const { year } = partsOf(start + 3);
		const week = Math.floor((start + 3 - dayOf(year, 0, 1)) / 7) + 1;
		return `${year}-W${pad(week)}`;
	}
	const { year, month0 } = partsOf(start);
	if (by === 'month') return `${year}-${pad(month0 + 1)}`;
	return by === 'quarter' ? `${year}-Q${Math.floor(month0 / 3) + 1}` : String(year);
}

/**
 * First day of a window ending today. With `by`, whole periods are kept: "6
 * months" by month is this month and the five before it, never half a month.
 */
export function windowStart(window: ChartWindow, today: number, by?: ChartPeriod): number {
	const { count, unit } = window;
	if (by === unit) return addPeriods(periodStart(today, by), by, 1 - count);
	const start =
		unit === 'day' ? today - count + 1 : unit === 'week' ? today - 7 * count + 1 : addMonths(today, -count * (unit === 'year' ? 12 : 1)) + 1;
	return by ? periodStart(start, by) : start;
}
