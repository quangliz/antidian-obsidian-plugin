/**
 * Steering: a `session/prompt` sent while another runs on the same session
 * joins that turn instead of waiting for it. agy then ends the running prompt
 * (`end_turn`) and gives everything that follows to the new one; the model
 * reads the new message at its next step, so a step already under way may
 * still finish.
 */

/**
 * Whether agy refused to add a prompt to the running turn. It does so while
 * that turn waits on the user (a permission or question), and the prompt can
 * then be sent once the turn is over.
 */
export function isSteerRefusal(err: unknown): boolean {
	const message = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
	return /can't add this prompt to session/i.test(message);
}

/** A promise with its resolver, for "this prompt is over". */
export function settledSignal(): { promise: Promise<void>; resolve: () => void } {
	let resolve: () => void = () => undefined;
	const promise = new Promise<void>((r) => {
		resolve = r;
	});
	return { promise, resolve };
}
