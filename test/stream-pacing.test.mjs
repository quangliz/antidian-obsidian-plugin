import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
	TypewriterPacer,
	findStableMarkdownBoundary,
} from '../src/obsidian/views/stream-pacing.ts';

/** Frames until `shown` reaches `received` with no more text arriving. */
function framesToCatchUp(pacer, shown, received, sourceEnded) {
	let frames = 0;
	while (shown < received) {
		shown = pacer.next(shown, received, sourceEnded);
		frames++;
	}
	return frames;
}

test('pacer speeds up with the backlog instead of typing at a fixed rate', () => {
	const pacer = new TypewriterPacer({ catchUpFrames: 20, minChars: 4 });
	assert.equal(pacer.next(0, 10, false), 4);
	assert.equal(pacer.next(0, 4000, false), 200);
	// 6000 characters received at once are shown within a few seconds of frames,
	// where 4 characters a frame took 1500 frames.
	assert.ok(framesToCatchUp(new TypewriterPacer(), 0, 6000, false) < 200);
});

test('pacer never shows more than was received', () => {
	const pacer = new TypewriterPacer();
	assert.equal(pacer.next(3, 5, false), 5);
	assert.equal(pacer.next(5, 5, true), 5);
	assert.equal(pacer.next(9, 5, false), 5);
});

test('pacer drains what is left linearly once the source ended', () => {
	const pacer = new TypewriterPacer({ drainFrames: 10, minChars: 4 });
	assert.equal(framesToCatchUp(pacer, 0, 3000, true), 10);
	pacer.reset();
	assert.equal(framesToCatchUp(pacer, 0, 20, true), 5);
});

test('boundary is after the last blank line before a new block', () => {
	const text = '# Title\n\nFirst paragraph.\n\nSecond paragraph\nthat is still';
	const at = findStableMarkdownBoundary(text);
	assert.equal(text.slice(at), 'Second paragraph\nthat is still');
	assert.equal(findStableMarkdownBoundary('One line, still arriving'), 0);
	assert.equal(findStableMarkdownBoundary(''), 0);
});

test('a line still arriving never becomes the boundary', () => {
	const text = 'Intro.\n\nPartial';
	// "Partial" has no newline yet: it may still turn into a list item.
	assert.equal(findStableMarkdownBoundary(text), 0);
	assert.equal(findStableMarkdownBoundary(`${text} line\nmore`), 'Intro.\n\n'.length);
});

test('blank lines inside code fences and math blocks are not boundaries', () => {
	const fenced = 'Intro.\n\n```js\nconst a = 1;\n\nconst b = 2;\n';
	assert.equal(findStableMarkdownBoundary(fenced), 'Intro.\n\n'.length);
	const closed = `${fenced}\`\`\`\n\nAfter the code.\nmore`;
	assert.equal(closed.slice(findStableMarkdownBoundary(closed)), 'After the code.\nmore');
	const tildes = 'A.\n\n~~~~\nx\n\n```\nstill code\n\n~~~~\n\nB.\n';
	assert.equal(tildes.slice(findStableMarkdownBoundary(tildes)), 'B.\n');
	const math = 'A.\n\n$$\nx = 1\n\ny = 2\n';
	assert.equal(findStableMarkdownBoundary(math), 'A.\n\n'.length);
	assert.equal(findStableMarkdownBoundary(`${math}$$\n\nB.\n`), `${math}$$\n\n`.length);
});

test('no split before lines that may continue the block above', () => {
	for (const next of ['- item', '* item', '2. item', '3) item', '| a | b |', '> quote', '    code', '\tindented']) {
		const text = `Para.\n\nNext para.\n\n${next}\nmore`;
		assert.equal(findStableMarkdownBoundary(text), 'Para.\n\n'.length, next);
	}
	// A dash that starts a word is a paragraph, not a list item.
	const text = 'A.\n\n-dash word\nmore';
	assert.equal(findStableMarkdownBoundary(text), 'A.\n\n'.length);
});

test('the boundary only moves forward as text grows', () => {
	const full = '# H\n\nPara one.\n\n```py\nx = 1\n\ny = 2\n```\n\n- a\n- b\n\n| t | u |\n|---|---|\n| 1 | 2 |\n\nEnd para.\n\nTail\n';
	let last = 0;
	for (let i = 0; i <= full.length; i++) {
		const at = findStableMarkdownBoundary(full.slice(0, i));
		assert.ok(at >= last, `boundary moved back at ${i}`);
		last = at;
	}
	assert.equal(full.slice(last), 'Tail\n');
});
