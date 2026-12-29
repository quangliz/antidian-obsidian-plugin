import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
	QUOTE_CHIP_PREFIX,
	chipAtCaret,
	formatQuoteChipLabel,
	mentionsOf,
	moveChips,
	parseAutocompleteToken,
	rebaseChips,
	segmentPrompt,
} from '../src/obsidian/views/prompt-chips.ts';

const chip = (start, end, kind = 'file') => ({ start, end, kind });

test('rebaseChips keeps chips before the edit and shifts chips after it', () => {
	const old = 'see @Note and /plan ';
	const chips = [chip(4, 9), chip(14, 19, 'command')];
	// Typing at the end leaves both chips alone.
	assert.deepEqual(rebaseChips(chips, old, `${old}now`), chips);
	// Typing at the start shifts both.
	assert.deepEqual(rebaseChips(chips, old, `I ${old}`), [chip(6, 11), chip(16, 21, 'command')]);
	// Typing right after a chip (at its end) keeps it.
	assert.deepEqual(rebaseChips(chips, old, 'see @Note! and /plan '), [chip(4, 9), chip(15, 20, 'command')]);
});

test('rebaseChips drops a chip when the edit touches its inside', () => {
	const old = 'see @Note and /plan ';
	const chips = [chip(4, 9), chip(14, 19, 'command')];
	assert.deepEqual(rebaseChips(chips, old, 'see @Nxote and /plan '), [chip(15, 20, 'command')]);
	assert.deepEqual(rebaseChips(chips, old, 'see @Note and /pla '), [chip(4, 9)]);
	// Replacing everything drops all chips.
	assert.deepEqual(rebaseChips(chips, old, 'hello'), []);
});

test('chipAtCaret finds the chip Backspace/Delete would remove whole', () => {
	const chips = [chip(4, 9)];
	assert.deepEqual(chipAtCaret(chips, 9, 'Backspace'), chip(4, 9));
	assert.equal(chipAtCaret(chips, 10, 'Backspace'), undefined);
	assert.deepEqual(chipAtCaret(chips, 4, 'Delete'), chip(4, 9));
	assert.equal(chipAtCaret(chips, 9, 'Delete'), undefined);
});

test('segmentPrompt splits plain text and chips in order', () => {
	const text = 'see @Note and /plan ';
	assert.deepEqual(
		segmentPrompt(text, [chip(14, 19, 'command'), chip(4, 9)]).map((s) => [s.text, s.chip?.kind ?? null]),
		[['see ', null], ['@Note', 'file'], [' and ', null], ['/plan', 'command'], [' ', null]],
	);
	// Out-of-range chips are ignored.
	assert.deepEqual(segmentPrompt('hi', [chip(1, 9)]), [{ text: 'hi' }]);
});

test('formatQuoteChipLabel trims, collapses whitespace, and prefixes with quote mark', () => {
	assert.equal(formatQuoteChipLabel('commit toàn bộ 12 file'), `${QUOTE_CHIP_PREFIX}commit toàn bộ 12 file`);
	assert.equal(formatQuoteChipLabel('  line one\n\t line   two  '), `${QUOTE_CHIP_PREFIX}line one line two`);
	assert.equal(formatQuoteChipLabel('   \n\t  '), '');
});

test('quote chips behave as atomic chips for rebase, caret deletion, and segmentation', () => {
	const label = formatQuoteChipLabel('commit toàn bộ 12 file');
	const text = `${label} why?`;
	const chips = [chip(0, label.length, 'quote')];
	assert.deepEqual(chipAtCaret(chips, label.length, 'Backspace'), chips[0]);
	assert.deepEqual(chipAtCaret(chips, 0, 'Delete'), chips[0]);
	assert.deepEqual(rebaseChips(chips, text, `${text}!`), chips);
	assert.deepEqual(
		segmentPrompt(text, chips).map((s) => [s.text, s.chip?.kind ?? null]),
		[[label, 'quote'], [' why?', null]],
	);
});

test('parseAutocompleteToken matches Unicode @ mentions and keeps / slash tokens tight', () => {
	assert.deepEqual(parseAutocompleteToken('@'), { kind: 'at', query: '', start: 0 });
	assert.deepEqual(parseAutocompleteToken('read @中文笔记'), { kind: 'at', query: '中文笔记', start: 5 });
	assert.deepEqual(parseAutocompleteToken('xem @Ghi-chú'), { kind: 'at', query: 'ghi-chú', start: 4 });
	assert.deepEqual(parseAutocompleteToken('see @Notes/v1.2'), { kind: 'at', query: 'notes/v1.2', start: 4 });
	assert.equal(parseAutocompleteToken('mail@example.com'), null);

	assert.deepEqual(parseAutocompleteToken('/'), { kind: 'slash', query: '', start: 0 });
	assert.deepEqual(parseAutocompleteToken('run /Grill-Me'), { kind: 'slash', query: 'grill-me', start: 4 });
	assert.deepEqual(parseAutocompleteToken('run /tìm-kiếm'), { kind: 'slash', query: 'tìm-kiếm', start: 4 });
	assert.equal(parseAutocompleteToken('check /usr/local/bin'), null);
	assert.equal(parseAutocompleteToken('run /plan.'), null);
	assert.equal(parseAutocompleteToken('ratio 1/2'), null);
});

test('mentionsOf tells notes with the same name apart by their paths', () => {
	const text = 'compare @Foo with @Foo and @Trip plan, then @Foo';
	const chips = [
		{ ...chip(8, 12), ref: 'Work/Foo.md' },
		{ ...chip(18, 22), ref: 'Home/Foo.md' },
		{ ...chip(27, 37, 'conversation'), ref: 'c-1' },
		{ ...chip(44, 48), ref: 'Work/Foo.md' },
	];
	assert.deepEqual(mentionsOf(text, chips, 'file'), [
		{ label: 'Foo', ref: 'Work/Foo.md' },
		{ label: 'Foo', ref: 'Home/Foo.md' },
	]);
	assert.deepEqual(mentionsOf(text, chips, 'conversation'), [{ label: 'Trip plan', ref: 'c-1' }]);
	// Without a path or an ID there is nothing to add to the label.
	assert.deepEqual(mentionsOf(text, [chip(8, 12)], 'file'), []);
});

test('moveChips keeps what chips name when a message goes back to the input', () => {
	// Sent with a selection block above it; the raw draft has only what was typed.
	const text = '> a quote\n\n@Foo and @Foo';
	const sent = [
		{ ...chip(11, 15), ref: 'Work/Foo.md' },
		{ ...chip(20, 24), ref: 'Home/Foo.md' },
	];
	assert.deepEqual(moveChips(sent, text, '  @Foo and @Foo '), [
		{ ...chip(2, 6), ref: 'Work/Foo.md' },
		{ ...chip(11, 15), ref: 'Home/Foo.md' },
	]);
	assert.deepEqual(moveChips(sent, text, 'only one @Foo'), [{ ...chip(9, 13), ref: 'Work/Foo.md' }]);
});
