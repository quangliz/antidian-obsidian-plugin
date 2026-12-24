/** Text search over the pieces rendered text is split into (no DOM, so it is unit-testable). */

/** A place in `pieces[piece]`. */
export interface TextPoint {
	piece: number;
	offset: number;
}

export interface TextMatch {
	start: TextPoint;
	end: TextPoint;
}

/** Matches any case, and any run of spaces or line breaks for a space; null when there is nothing to find. */
export function findPattern(query: string): RegExp | null {
	const words = query.trim().split(/\s+/).filter(Boolean);
	if (words.length === 0) return null;
	return new RegExp(words.map((word) => word.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')).join('\\s+'), 'giu');
}

/** Every match in one block of text, whose `pieces` (bold, links, …) a match may run across. */
export function findInPieces(pieces: readonly string[], pattern: RegExp): TextMatch[] {
	const matches: TextMatch[] = [];
	let piece = 0;
	let pieceStart = 0;
	// Offsets only grow, so each search goes on from the last piece.
	const pointAt = (offset: number, atEnd: boolean): TextPoint => {
		for (;;) {
			const length = pieces[piece]?.length ?? 0;
			const within = offset - pieceStart;
			if (piece >= pieces.length - 1 || within < length || (atEnd && within === length)) {
				return { piece, offset: within };
			}
			pieceStart += length;
			piece++;
		}
	};
	for (const match of pieces.join('').matchAll(pattern)) {
		const start = pointAt(match.index, false);
		matches.push({ start, end: pointAt(match.index + match[0].length, true) });
	}
	return matches;
}
