/**
 * Pacing and block splitting for streamed answers (no Obsidian imports, so it
 * is unit-testable).
 */

export interface TypewriterPacerOptions {
	/** The shown text catches up with the received text within about this many frames. */
	catchUpFrames?: number;
	/** Fewest characters revealed per frame while text is waiting. */
	minChars?: number;
	/** Once no more text will arrive, whatever is left shows within this many frames. */
	drainFrames?: number;
}

/**
 * How much of a streamed answer to show each frame. The speed follows the
 * backlog, so the answer never lags far behind the model (a fixed speed made a
 * long answer keep typing for many seconds after the model had finished).
 */
export class TypewriterPacer {
	private readonly catchUpFrames: number;
	private readonly minChars: number;
	private readonly drainFrames: number;
	private drainStep = 0;

	constructor(options: TypewriterPacerOptions = {}) {
		this.catchUpFrames = Math.max(1, options.catchUpFrames ?? 20);
		this.minChars = Math.max(1, options.minChars ?? 4);
		this.drainFrames = Math.max(1, options.drainFrames ?? 10);
	}

	/** The length to show this frame, given what is shown and what has arrived. */
	next(shown: number, received: number, sourceEnded: boolean): number {
		const backlog = received - shown;
		if (backlog <= 0) return received;
		let step = Math.max(this.minChars, Math.ceil(backlog / this.catchUpFrames));
		if (sourceEnded) {
			// Fixed from the moment the source ended, so the rest drains linearly.
			if (this.drainStep === 0) {
				this.drainStep = Math.max(this.minChars, Math.ceil(backlog / this.drainFrames));
			}
			step = Math.max(step, this.drainStep);
		}
		return Math.min(received, shown + step);
	}

	/** Forget the drain speed: a new answer started. */
	reset(): void {
		this.drainStep = 0;
	}
}

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;
const MATH_FENCE = /^ {0,3}\$\$\s*$/;
/**
 * Lines that may continue the block above them across a blank line: list
 * items, table rows, quotes, and indented lines. A split before one of them
 * could show a loose list or a quote as two.
 */
const CONTINUATION = /^(?:\s|[-*+](?:\s|$)|\d{1,9}[.)](?:\s|$)|\||>)/;

function isClosingFence(line: string, fence: { char: string; length: number }): boolean {
	const trimmed = line.trim();
	if (trimmed.length < fence.length || line.length - line.trimStart().length > 3) return false;
	for (const ch of trimmed) if (ch !== fence.char) return false;
	return true;
}

/**
 * Length of the start of streamed Markdown that more text cannot change: it
 * ends with a blank line outside code fences and `$$` math, and the line after
 * it starts a new top-level block. Only whole lines count, so a line still
 * arriving never moves the split. Returns 0 when there is no such point.
 *
 * Text before the split can be rendered once and kept; only the rest has to be
 * rendered again as it grows.
 */
export function findStableMarkdownBoundary(text: string): number {
	let boundary = 0;
	let fence: { char: string; length: number } | null = null;
	let math = false;
	let previousBlank = false;
	let lineStart = 0;
	while (lineStart < text.length) {
		const newline = text.indexOf('\n', lineStart);
		if (newline === -1) break;
		const line = text.slice(lineStart, newline);
		if (previousBlank && !fence && !math && line.trim() !== '' && !CONTINUATION.test(line)) {
			boundary = lineStart;
		}
		if (fence) {
			if (isClosingFence(line, fence)) fence = null;
		} else if (math) {
			if (MATH_FENCE.test(line)) math = false;
		} else {
			const open = FENCE_OPEN.exec(line);
			if (open?.[1]) fence = { char: open[1][0] ?? '`', length: open[1].length };
			else if (MATH_FENCE.test(line)) math = true;
		}
		previousBlank = !fence && !math && line.trim() === '';
		lineStart = newline + 1;
	}
	return boundary;
}

/** Opening line of an `achart` block (see `CHART_FENCE`). */
const CHART_FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})\s*achart\s*$/;

/**
 * Streamed Markdown with a chart block that is still arriving (no closing
 * fence yet) cut off and replaced by a placeholder line: half its JSON
 * cannot be drawn, and an error would flash on every frame until it ends.
 */
export function hideOpenChartBlock(text: string, placeholder = '*Drawing chart…*'): string {
	let fence: { char: string; length: number; start: number; chart: boolean } | null = null;
	let lineStart = 0;
	while (lineStart <= text.length) {
		const newline = text.indexOf('\n', lineStart);
		const end = newline === -1 ? text.length : newline;
		const line = text.slice(lineStart, end);
		if (fence) {
			// A closing line still arriving (no newline yet) does not close it.
			if (newline !== -1 && isClosingFence(line, fence)) fence = null;
		} else {
			const open = FENCE_OPEN.exec(line);
			if (open?.[1] && newline !== -1) {
				fence = { char: open[1][0] ?? '`', length: open[1].length, start: lineStart, chart: CHART_FENCE_OPEN.test(line) };
			} else if (newline === -1 && CHART_FENCE_OPEN.test(line)) {
				fence = { char: '`', length: 3, start: lineStart, chart: true };
			}
		}
		if (newline === -1) break;
		lineStart = newline + 1;
	}
	return fence?.chart ? `${text.slice(0, fence.start)}${placeholder}\n` : text;
}
