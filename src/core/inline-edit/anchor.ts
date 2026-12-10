export interface InlineEditRange {
	from: number;
	to: number;
}

export function mapInlineEditRange(
	{ from, to }: InlineEditRange,
	changes: { mapPos(pos: number, assoc: number): number },
): InlineEditRange {
	const nextFrom = changes.mapPos(from, 1);
	// A cursor is one position; using opposite affinities would invert it on insertion.
	return { from: nextFrom, to: from === to ? nextFrom : Math.max(nextFrom, changes.mapPos(to, -1)) };
}
