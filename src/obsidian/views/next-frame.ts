/**
 * Animation frames that never leave work waiting (no Obsidian import, so it is
 * unit-testable).
 *
 * A window that is minimized or fully covered draws no frames, and a note or
 * chat in a pop-out window is drawn by that window, not by the main one. Work
 * that waits for `requestAnimationFrame` alone, like the end of a streamed
 * answer, then waits until the user comes back.
 */

export interface FrameWindow {
	readonly document: { readonly hidden: boolean };
	requestAnimationFrame(run: () => void): number;
	cancelAnimationFrame(id: number): void;
}

export interface FrameTimers {
	setTimeout(run: () => void, ms: number): number;
	clearTimeout(id: number): void;
}

/** How long a window that says it is visible may take to draw a frame. */
export const FRAME_TIMEOUT_MS = 1000;

/**
 * Calls `run(true)` on the next frame of `win`, the window the element is in, or
 * `run(false)` when that window is not drawing: then there is nothing to animate
 * and the work should be finished in one go. Returns a function that cancels it.
 */
export function onNextFrame(
	win: FrameWindow,
	run: (drawing: boolean) => void,
	timers: FrameTimers = window,
): () => void {
	let done = false;
	const finish = (drawing: boolean): void => {
		if (done) return;
		cancel();
		run(drawing);
	};
	const frame = win.requestAnimationFrame(() => finish(true));
	const timer = timers.setTimeout(() => finish(false), win.document.hidden ? 0 : FRAME_TIMEOUT_MS);
	const cancel = (): void => {
		done = true;
		win.cancelAnimationFrame(frame);
		timers.clearTimeout(timer);
	};
	return cancel;
}
