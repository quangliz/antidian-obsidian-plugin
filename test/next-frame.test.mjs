import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { FRAME_TIMEOUT_MS, onNextFrame } from '../src/obsidian/views/next-frame.ts';
import { TypewriterPacer } from '../src/obsidian/views/stream-pacing.ts';

/** A window whose frames and a clock whose timers run only when told to. */
function setup({ hidden = false } = {}) {
	const frames = new Map();
	const timers = new Map();
	let id = 0;
	const take = (map) => {
		const runs = [...map.values()];
		map.clear();
		for (const { run } of runs) run();
	};
	return {
		win: {
			document: { hidden },
			requestAnimationFrame: (run) => (frames.set(++id, { run }), id),
			cancelAnimationFrame: (frame) => void frames.delete(frame),
		},
		timers: {
			setTimeout: (run, ms) => (timers.set(++id, { run, ms }), id),
			clearTimeout: (timer) => void timers.delete(timer),
		},
		draw: () => take(frames),
		fireTimers: () => take(timers),
		delays: () => [...timers.values()].map((timer) => timer.ms),
		waiting: () => frames.size + timers.size,
	};
}

test('work runs once, on the frame of a window that draws', () => {
	const clock = setup();
	const runs = [];
	onNextFrame(clock.win, (drawing) => runs.push(drawing), clock.timers);
	assert.deepEqual(clock.delays(), [FRAME_TIMEOUT_MS]);
	clock.draw();
	assert.deepEqual(runs, [true]);
	assert.equal(clock.waiting(), 0);
});

test('work still runs when the window draws nothing, at once if it is hidden', () => {
	for (const [hidden, delay] of [[false, FRAME_TIMEOUT_MS], [true, 0]]) {
		const clock = setup({ hidden });
		const runs = [];
		onNextFrame(clock.win, (drawing) => runs.push(drawing), clock.timers);
		assert.deepEqual(clock.delays(), [delay]);
		clock.fireTimers();
		assert.deepEqual(runs, [false]);
		assert.equal(clock.waiting(), 0);
	}
});

test('cancelled work never runs', () => {
	const clock = setup();
	const cancel = onNextFrame(clock.win, () => assert.fail('ran'), clock.timers);
	cancel();
	assert.equal(clock.waiting(), 0);
});

test('a streamed answer ends in one step in a window that draws nothing', () => {
	const clock = setup({ hidden: true });
	const received = 'x'.repeat(5000);
	const pacer = new TypewriterPacer();
	let shown = 0;
	let steps = 0;
	const advance = (drawing) => {
		steps++;
		shown = drawing ? pacer.next(shown, received.length, true) : received.length;
		if (shown < received.length) onNextFrame(clock.win, advance, clock.timers);
	};
	onNextFrame(clock.win, advance, clock.timers);
	clock.fireTimers();
	assert.deepEqual([shown, steps], [received.length, 1]);
});
