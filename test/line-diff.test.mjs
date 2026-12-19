import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { computeLineDiff } from '../src/core/transactions/diff.ts';

/** Rebuilds both sides from a diff and checks the line numbers on the way. */
function replay(diff) {
	const oldOut = [];
	const newOut = [];
	for (const line of diff) {
		if (line.type !== 'added') {
			oldOut.push(line.content);
			assert.equal(line.oldLineNumber, oldOut.length);
		}
		if (line.type !== 'removed') {
			newOut.push(line.content);
			assert.equal(line.newLineNumber, newOut.length);
		}
	}
	return { oldText: oldOut.join('\n'), newText: newOut.join('\n') };
}

const changes = (diff) => diff.filter((l) => l.type !== 'context').length;

/** Size of a minimal edit script, from a plain LCS table. */
function minimalEdits(a, b) {
	let prev = new Array(b.length + 1).fill(0);
	for (let i = 1; i <= a.length; i++) {
		const row = [0];
		for (let j = 1; j <= b.length; j++) {
			row.push(a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], row[j - 1]));
		}
		prev = row;
	}
	return a.length + b.length - 2 * prev[b.length];
}

function seeded(seed) {
	return () => {
		seed = (seed * 1103515245 + 12345) % 2 ** 31;
		return seed / 2 ** 31;
	};
}

test('large notes edited near both ends diff quickly and minimally', () => {
	const old = Array.from({ length: 3000 }, (_, i) => `line ${i}`);
	const next = [...old];
	next[1] = 'changed near the top';
	next.splice(2990, 1);
	next.push('appended at the end');
	const oldText = old.join('\n');
	const newText = next.join('\n');

	const start = performance.now();
	const diff = computeLineDiff(oldText, newText);
	const ms = performance.now() - start;

	assert.deepEqual(replay(diff), { oldText, newText });
	assert.equal(changes(diff), 4);
	assert.ok(ms < 200, `diff took ${ms.toFixed(1)} ms`);
	// Removals come before additions within a run of changes.
	const top = diff.filter((l) => l.type !== 'context').slice(0, 2).map((l) => l.type);
	assert.deepEqual(top, ['removed', 'added']);
});

test('the Myers path finds a minimal diff on random edits', () => {
	const rand = seeded(7);
	for (let round = 0; round < 5; round++) {
		const old = Array.from({ length: 700 }, () => `w${Math.floor(rand() * 40)}`);
		const next = [];
		for (const line of old) {
			const r = rand();
			if (r < 0.05) continue; // drop
			if (r < 0.1) next.push(`new${Math.floor(rand() * 40)}`); // replace
			else next.push(line);
			if (rand() < 0.03) next.push(`ins${Math.floor(rand() * 40)}`);
		}
		const diff = computeLineDiff(old.join('\n'), next.join('\n'));
		assert.deepEqual(replay(diff), { oldText: old.join('\n'), newText: next.join('\n') });
		assert.equal(changes(diff), minimalEdits(old, next));
	}
});

test('a wholesale rewrite past the edit cap shows the region replaced', () => {
	const old = Array.from({ length: 1200 }, (_, i) => `old ${i}`);
	const next = Array.from({ length: 1200 }, (_, i) => `new ${i}`);
	const diff = computeLineDiff(old.join('\n'), next.join('\n'));
	assert.deepEqual(replay(diff), { oldText: old.join('\n'), newText: next.join('\n') });
	assert.equal(diff[0].type, 'removed');
	assert.equal(diff[1199].type, 'removed');
	assert.equal(diff[1200].type, 'added');
});
