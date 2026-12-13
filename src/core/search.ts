import type { SearchResult } from './types/vault';

/** Most results `search_notes` returns, whatever limit the model asks for. */
export const MAX_SEARCH_RESULTS = 50;

/** Extra score for each further match in the same file, up to `MAX_MATCH_BONUS`. */
const MATCH_BONUS = 1;
const MAX_MATCH_BONUS = 5;

/**
 * One result per file: its best match, scored a little higher for each other
 * match in the file, best first. Without this, one note with many matching
 * headings or lines fills every slot and hides the others.
 */
export function rankSearchResults(results: readonly SearchResult[], limit = 10): SearchResult[] {
	const byPath = new Map<string, { best: SearchResult; matches: number }>();
	for (const result of results) {
		const seen = byPath.get(result.path);
		if (!seen) {
			byPath.set(result.path, { best: result, matches: 1 });
			continue;
		}
		seen.matches++;
		if (result.score > seen.best.score) seen.best = result;
	}

	const cap = Math.max(1, Math.min(MAX_SEARCH_RESULTS, Math.floor(limit) || 10));
	return [...byPath.values()]
		.map(({ best, matches }) => ({
			...best,
			score: best.score + Math.min(MAX_MATCH_BONUS, (matches - 1) * MATCH_BONUS),
			...(matches > 1 ? { matches } : {}),
		}))
		.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
		.slice(0, cap);
}
