import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { PromptHistoryNavigator } from '../src/core/context/prompt-history.ts';
import { TurnQueueManager, mergeQueuedTurns } from '../src/core/context/turn-queue.ts';
import { parseAgyQuotaOutput } from '../src/core/models/antigravity-acp.ts';

const at = (value, caret = value.length) => ({ value, selectionStart: caret, selectionEnd: caret });

test('prompt history recalls only from an empty composer, newest first', () => {
	const nav = new PromptHistoryNavigator(() => ['first', '  ', 'second']);

	assert.deepEqual(nav.handleKey('ArrowUp', at('draft')), { handled: false });
	assert.deepEqual(nav.handleKey('ArrowDown', at('')), { handled: false });
	assert.deepEqual(nav.handleKey('Escape', at('')), { handled: false });

	assert.deepEqual(nav.handleKey('ArrowUp', at('')), { handled: true, nextValue: 'second' });
	assert.equal(nav.isRecalling('second'), true);
	// Blank prompts are skipped.
	assert.deepEqual(nav.handleKey('ArrowUp', at('second', 0)), { handled: true, nextValue: 'first' });
	// The oldest prompt stays put.
	assert.deepEqual(nav.handleKey('ArrowUp', at('first', 0)), { handled: true, nextValue: 'first' });
	assert.deepEqual(nav.handleKey('ArrowDown', at('first')), { handled: true, nextValue: 'second' });
	// Past the newest prompt the composer empties again.
	assert.deepEqual(nav.handleKey('ArrowDown', at('second')), { handled: true, nextValue: '' });
	assert.equal(nav.isRecalling(''), false);
});

test('prompt history leaves arrows to the caret inside multi-line text', () => {
	const nav = new PromptHistoryNavigator(() => ['one', 'line a\nline b']);
	nav.handleKey('ArrowUp', at(''));
	const text = 'line a\nline b';

	assert.deepEqual(nav.handleKey('ArrowUp', at(text)), { handled: false });
	assert.deepEqual(nav.handleKey('ArrowDown', at(text, 2)), { handled: false });
	assert.deepEqual(nav.handleKey('ArrowUp', at(text, 2)), { handled: true, nextValue: 'one' });
	// A range selection is never replaced.
	nav.handleKey('ArrowDown', at('one'));
	assert.deepEqual(
		nav.handleKey('ArrowUp', { value: text, selectionStart: 0, selectionEnd: 4 }),
		{ handled: false },
	);
});

test('prompt history drops recall once the recalled text is edited', () => {
	const nav = new PromptHistoryNavigator(() => ['old prompt']);
	nav.handleKey('ArrowUp', at(''));

	assert.equal(nav.isRecalling('old prompt!'), false);
	assert.deepEqual(nav.handleKey('ArrowDown', at('old prompt!')), { handled: false });
	assert.deepEqual(nav.handleKey('Escape', at('old prompt!')), { handled: false });

	nav.handleKey('ArrowUp', at(''));
	assert.deepEqual(nav.handleKey('Escape', at('old prompt')), { handled: true, nextValue: '' });
	nav.handleKey('ArrowUp', at(''));
	nav.reset();
	assert.equal(nav.isRecalling('old prompt'), false);
});

const item = (text, extra = {}) => ({
	text,
	rawDraft: text,
	media: [],
	chips: [],
	selections: [],
	...extra,
});

test('turn queue merges messages in order and shifts chips', () => {
	const q = new TurnQueueManager();
	assert.equal(q.hasPending(), false);
	q.enqueue(item('First', { chips: [{ start: 0, end: 5, kind: 'file' }] }));
	const merged = q.enqueue(
		item('Second /cmd', {
			chips: [{ start: 7, end: 11, kind: 'command' }],
			media: [{ type: 'image', mimeType: 'image/png', data: 'AA==' }],
			selections: [{ text: 'quoted' }],
		}),
	);

	assert.equal(merged.text, 'First\n\nSecond /cmd');
	assert.equal(merged.rawDraft, 'First\n\nSecond /cmd');
	assert.deepEqual(merged.chips, [
		{ start: 0, end: 5, kind: 'file' },
		{ start: 14, end: 18, kind: 'command' },
	]);
	assert.equal(merged.text.slice(14, 18), '/cmd');
	assert.equal(merged.media.length, 1);
	assert.equal(merged.selections.length, 1);
	assert.equal(q.peek(), merged);

	assert.equal(q.take(), merged);
	assert.equal(q.hasPending(), false);
	assert.equal(q.take(), null);
});

test('turn queue does not shift chips after an attachment-only message', () => {
	const merged = mergeQueuedTurns(
		item('', { media: [{ type: 'image', mimeType: 'image/png', data: 'AA==' }] }),
		item('@Note', { chips: [{ start: 0, end: 5, kind: 'file' }] }),
	);
	assert.equal(merged.text, '@Note');
	assert.deepEqual(merged.chips, [{ start: 0, end: 5, kind: 'file' }]);

	const q = new TurnQueueManager();
	q.enqueue(item('x'));
	q.clear();
	assert.equal(q.peek(), null);
});

test('quota parser reads the structured groups agy prints', () => {
	const groups = parseAgyQuotaOutput(
		JSON.stringify({
			response: 'ignored\tbecause\t10%\tstructured data wins\n',
			command: {
				data: {
					groups: [
						{
							name: 'Gemini Models',
							description: 'Shared limits',
							buckets: [
								{
									id: 'gemini-weekly',
									name: 'Weekly Limit Remaining',
									window: 'weekly',
									remaining_fraction: 0.75,
									reset_time: '2026-12-12T23:30:16Z',
								},
								{ id: 'gemini-5h', name: 'Five Hour Limit Remaining' },
							],
						},
					],
				},
			},
		}),
	);
	assert.deepEqual(groups, [
		{
			name: 'Gemini Models',
			description: 'Shared limits',
			buckets: [
				{
					id: 'gemini-weekly',
					name: 'Weekly Limit Remaining',
					description: undefined,
					window: 'weekly',
					remainingFraction: 0.75,
					resetTime: '2026-12-12T23:30:16Z',
				},
				{
					id: 'gemini-5h',
					name: 'Five Hour Limit Remaining',
					description: undefined,
					window: undefined,
					remainingFraction: 1,
					resetTime: undefined,
				},
			],
		},
	]);
});

test('quota parser falls back to the tab-separated response text', () => {
	const groups = parseAgyQuotaOutput(
		JSON.stringify({
			status: 'SUCCESS',
			response: [
				'Gemini Models\tWeekly Limit Remaining\t99.5%\t2026-12-12T23:30:16Z',
				'Gemini Models\tFive Hour Limit Remaining\t100%\t',
				'not a table row',
				'Claude and GPT models\tWeekly Limit Remaining\t0%\t2026-12-13T00:00:00Z',
				'',
			].join('\r\n'),
		}),
	);
	assert.deepEqual(
		groups.map((g) => [g.name, g.buckets.map((b) => [b.id, b.remainingFraction, b.resetTime])]),
		[
			[
				'Gemini Models',
				[
					['Gemini Models:Weekly Limit Remaining', 0.995, '2026-12-12T23:30:16Z'],
					['Gemini Models:Five Hour Limit Remaining', 1, undefined],
				],
			],
			['Claude and GPT models', [['Claude and GPT models:Weekly Limit Remaining', 0, '2026-12-13T00:00:00Z']]],
		],
	);
});

test('quota parser returns no groups when agy prints neither form', () => {
	assert.deepEqual(parseAgyQuotaOutput('{"status":"SUCCESS"}'), []);
	assert.deepEqual(parseAgyQuotaOutput('{"command":{"data":{"groups":[]}},"response":""}'), []);
	assert.throws(() => parseAgyQuotaOutput('not json'));
});
