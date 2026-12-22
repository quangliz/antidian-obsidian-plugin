/** How chart values are read from properties and table cells: numbers as people write them, and labels. Pure. */

/** Link text as shown: `[[Note|Alias]]` → `Alias`, `[text](url)` → `text`; bold, highlight, and code marks dropped. */
export function plainText(text: string): string {
	return text
		.replace(/\\\|/g, '|')
		.replace(/!?\[\[([^\]|]*)(?:\|([^\]]*))?\]\]/g, (_, target: string, alias?: string) => alias ?? target.split('/').pop() ?? target)
		.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
		.replace(/\*\*|==|~~|`/g, '')
		.trim();
}

export const isEmptyValue = (v: unknown): boolean =>
	v === undefined || v === null || (typeof v === 'string' && v.trim() === '') || (Array.isArray(v) && v.length === 0);

/** An optional currency before the number, and a unit, currency, or `%` after it. */
const NUMBER_TEXT = /^([-+−]?)\s*(?:[A-Z]{3}|[A-Z]{0,2}\p{Sc})?\s*([-+−]?)(\d[\d.,]*|\.\d+)\s*([\p{L}\p{Sc}%°/²³.]*)$/u;
const POINT_NUMBER = /^(?:\d{1,3}(?:,\d{3})+|\d+)?(?:\.\d+)?$/;
const COMMA_NUMBER = /^(?:\d{1,3}(?:\.\d{3})+|\d+)(?:,\d+)?$/;
const MULTIPLIERS: Record<string, number> = { k: 1e3, K: 1e3, M: 1e6, B: 1e9 };

function splitNumber(text: string): { sign: number; digits: string; factor: number } | null {
	const m = NUMBER_TEXT.exec(text.replace(/[*_]/g, '').replace(/(\d)[\u00A0\u202F ](?=\d{3}(?!\d))/g, '$1').trim());
	if (!m) return null;
	const minus = [m[1], m[2]].some((s) => s === '-' || s === '−');
	return { sign: minus ? -1 : 1, digits: m[3] ?? '', factor: MULTIPLIERS[m[4] ?? ''] ?? 1 };
}

/** Whether a number can only be read with `,` as its decimal mark: `1.200.000`, `1.200,5`, `3,5`. */
const isCommaDecimal = (digits: string): boolean => COMMA_NUMBER.test(digits) && !POINT_NUMBER.test(digits);

/**
 * Reads a column's values as numbers. `1.200` alone could be 1.2 or 1200, so a
 * column is read with `,` as decimal mark when one of its values needs that.
 */
export function columnNumberReader(values: readonly unknown[]): (value: unknown) => number | null {
	const comma = values.flat().some((v) => typeof v === 'string' && isCommaDecimal(splitNumber(v)?.digits ?? ''));
	return (value) => {
		if (typeof value === 'number') return Number.isFinite(value) ? value : null;
		// A checkbox property: `sum` counts the ticked ones, `avg` gives their share.
		if (typeof value === 'boolean') return value ? 1 : 0;
		if (typeof value !== 'string') return null;
		const parts = splitNumber(value);
		if (!parts) return null;
		const { digits } = parts;
		const asComma = COMMA_NUMBER.test(digits) && (comma || !POINT_NUMBER.test(digits));
		if (!asComma && !POINT_NUMBER.test(digits)) return null;
		const plain = asComma ? digits.replace(/\./g, '').replace(',', '.') : digits.replace(/,/g, '');
		return parts.sign * Number(plain) * parts.factor;
	};
}

/** The labels a value stands for: a list property counts for each of its items. */
export function labelsOf(value: unknown): string[] {
	if (Array.isArray(value)) return [...new Set(value.flatMap((item) => (Array.isArray(item) ? [] : labelsOf(item))))];
	if (typeof value === 'number' || typeof value === 'boolean') return [String(value)];
	const text = typeof value === 'string' ? plainText(value) : '';
	return text ? [text] : [];
}
