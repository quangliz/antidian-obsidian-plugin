import test from 'node:test';
import assert from 'node:assert/strict';
import { findInPieces, findPattern } from '../src/obsidian/views/find-text.ts';

/** The matched text, and the points it starts and ends at. */
const find = (pieces, query) =>
	findInPieces(pieces, findPattern(query)).map(({ start, end }) => [start.piece, start.offset, end.piece, end.offset]);

test('finds every match in any case, also with special characters', () => {
	assert.deepEqual(find(['Cat and cat.'], 'CAT'), [[0, 0, 0, 3], [0, 8, 0, 11]]);
	assert.deepEqual(find(['f(x) = [a|b]'], '(x) = [a|'), [[0, 1, 0, 10]]);
	assert.deepEqual(find(['a/b-c'], 'a/b-c'), [[0, 0, 0, 5]]);
	assert.deepEqual(find(['Điện toán ĐIỆN TOÁN'], 'điện toán'), [[0, 0, 0, 9], [0, 10, 0, 19]]);
	assert.deepEqual(find(['nothing here'], 'zzz'), []);
});

test('a match runs across bold text and links, and ends in the piece it fills', () => {
	assert.deepEqual(find(['see ', 'Pro', 'ject X', ' now'], 'project x'), [[1, 0, 2, 6]]);
	assert.deepEqual(find(['ab', 'ab', 'ab'], 'ab'), [[0, 0, 0, 2], [1, 0, 1, 2], [2, 0, 2, 2]]);
	assert.deepEqual(find(['', 'x', '', 'y'], 'xy'), [[1, 0, 3, 1]]);
});

test('a space matches a line break or several spaces', () => {
	assert.deepEqual(find(['one', '\n', 'two  three'], 'one two three'), [[0, 0, 2, 10]]);
});

test('there is nothing to find for blank text', () => {
	assert.equal(findPattern('  \n'), null);
});
