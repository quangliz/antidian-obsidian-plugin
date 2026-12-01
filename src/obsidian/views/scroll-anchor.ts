/**
 * Pure sticky-bottom scroll state machine for the chat message list
 * (no Obsidian imports, so it is unit-testable).
 */

export interface ScrollMetrics {
	scrollTop: number;
	clientHeight: number;
	scrollHeight: number;
}

export type ScrollMode = 'instant' | 'smooth';

export interface ScrollAnchorOptions {
	/** Distance in pixels from the bottom still considered pinned. */
	thresholdPx?: number;
	/** Guard window for async scroll events fired after an instant programmatic scroll. */
	instantGuardMs?: number;
	/** Initial guard window for smooth programmatic scroll animations. */
	smoothGuardMs?: number;
	/** Sliding extension while a smooth scroll continues progressing downward. */
	smoothStepExtendMs?: number;
}

export const DEFAULT_BOTTOM_THRESHOLD_PX = 48;
export const DEFAULT_INSTANT_GUARD_MS = 160;
export const DEFAULT_SMOOTH_GUARD_MS = 800;
export const DEFAULT_SMOOTH_STEP_EXTEND_MS = 250;

/** Minimum upward scroll delta (px) treated as intentional user scroll-up during a guard. */
const UPWARD_SCROLL_EPSILON_PX = 2;

function sanitizeMetric(value: number): number {
	return Number.isFinite(value) ? Math.max(0, value) : 0;
}

/** True when content exceeds the visible viewport height. */
export function hasScrollableOverflow(
	metrics: ScrollMetrics,
	minOverflowPx = 1,
): boolean {
	const clientHeight = sanitizeMetric(metrics.clientHeight);
	const scrollHeight = sanitizeMetric(metrics.scrollHeight);
	return scrollHeight - clientHeight > Math.max(0, minOverflowPx);
}

/** True when the viewport bottom is within `thresholdPx` of `scrollHeight`. */
export function isNearBottom(
	metrics: ScrollMetrics,
	thresholdPx = DEFAULT_BOTTOM_THRESHOLD_PX,
): boolean {
	const scrollTop = sanitizeMetric(metrics.scrollTop);
	const clientHeight = sanitizeMetric(metrics.clientHeight);
	const scrollHeight = sanitizeMetric(metrics.scrollHeight);
	const remaining = scrollHeight - (scrollTop + clientHeight);
	return remaining <= Math.max(0, thresholdPx);
}

/**
 * Tracks whether the message list should auto-scroll as streamed content arrives.
 *
 * - Starts attached (`sticky = true`).
 * - Guards against async `scroll` events caused by programmatic `scrollTop` updates
 *   or smooth-scroll animations, while immediately detaching if the user scrolls up.
 * - Re-attaches automatically once the user scrolls back near the bottom.
 */
export class ScrollAnchor {
	private readonly thresholdPx: number;
	private readonly instantGuardMs: number;
	private readonly smoothGuardMs: number;
	private readonly smoothStepExtendMs: number;

	private sticky = true;
	private lastScrollTop = 0;
	private programmaticMode: ScrollMode | null = null;
	private guardUntil = 0;

	constructor(options: ScrollAnchorOptions = {}) {
		this.thresholdPx = Math.max(
			0,
			options.thresholdPx ?? DEFAULT_BOTTOM_THRESHOLD_PX,
		);
		this.instantGuardMs = Math.max(
			0,
			options.instantGuardMs ?? DEFAULT_INSTANT_GUARD_MS,
		);
		this.smoothGuardMs = Math.max(
			0,
			options.smoothGuardMs ?? DEFAULT_SMOOTH_GUARD_MS,
		);
		this.smoothStepExtendMs = Math.max(
			0,
			options.smoothStepExtendMs ?? DEFAULT_SMOOTH_STEP_EXTEND_MS,
		);
	}

	isSticky(): boolean {
		return this.sticky;
	}

	/** Re-attaches sticky auto-scroll and clears any active programmatic guard. */
	attach(): void {
		this.sticky = true;
		this.programmaticMode = null;
		this.guardUntil = 0;
	}

	/** Detaches sticky auto-scroll and clears any active programmatic guard. */
	detach(): void {
		this.sticky = false;
		this.programmaticMode = null;
		this.guardUntil = 0;
	}

	/** Resets to the initial attached state (e.g., when switching or clearing a session). */
	reset(): void {
		this.sticky = true;
		this.lastScrollTop = 0;
		this.programmaticMode = null;
		this.guardUntil = 0;
	}

	/**
	 * Marks a programmatic scroll to the bottom.
	 *
	 * For `'instant'` scrolls, call immediately after assigning `el.scrollTop = el.scrollHeight`
	 * so `metrics.scrollTop` reflects the new clamped bottom.
	 * For `'smooth'` scrolls, call right when initiating `el.scrollTo({ behavior: 'smooth' })`.
	 */
	beginProgrammaticScroll(
		metrics: ScrollMetrics,
		mode: ScrollMode = 'instant',
		now: number = Date.now(),
	): void {
		this.sticky = true;
		this.lastScrollTop = sanitizeMetric(metrics.scrollTop);
		this.programmaticMode = mode;
		const duration =
			mode === 'smooth' ? this.smoothGuardMs : this.instantGuardMs;
		this.guardUntil = now + duration;
	}

	/**
	 * Updates sticky state in response to a DOM `scroll` event.
	 * Returns the updated `isSticky()` value.
	 */
	handleScroll(metrics: ScrollMetrics, now: number = Date.now()): boolean {
		const scrollTop = sanitizeMetric(metrics.scrollTop);
		if (isNearBottom(metrics, this.thresholdPx)) {
			this.sticky = true;
			if (this.programmaticMode === 'smooth') {
				this.programmaticMode = null;
				this.guardUntil = 0;
			}
			this.lastScrollTop = scrollTop;
			return this.sticky;
		}

		const inGuard = this.programmaticMode !== null && now <= this.guardUntil;
		const movedUp = scrollTop < this.lastScrollTop - UPWARD_SCROLL_EPSILON_PX;
		if (inGuard && !movedUp) {
			if (
				this.programmaticMode === 'smooth' &&
				scrollTop > this.lastScrollTop + 1
			) {
				this.guardUntil = Math.max(
					this.guardUntil,
					now + this.smoothStepExtendMs,
				);
			}
			this.lastScrollTop = Math.max(this.lastScrollTop, scrollTop);
			return this.sticky;
		}

		this.programmaticMode = null;
		this.guardUntil = 0;
		this.sticky = false;
		this.lastScrollTop = scrollTop;
		return this.sticky;
	}

	/** True when the floating "Jump to latest" pill should be visible. */
	shouldShowJumpButton(metrics: ScrollMetrics): boolean {
		return (
			!this.sticky &&
			hasScrollableOverflow(metrics) &&
			!isNearBottom(metrics, this.thresholdPx)
		);
	}
}
