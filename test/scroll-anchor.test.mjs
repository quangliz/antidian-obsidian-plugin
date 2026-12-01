import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
	DEFAULT_BOTTOM_THRESHOLD_PX,
	ScrollAnchor,
	hasScrollableOverflow,
	isNearBottom,
} from '../src/obsidian/views/scroll-anchor.ts';
import {
	PERMISSION_MODE_ORDER,
	nextPermissionMode,
	permissionModeLabel,
} from '../src/obsidian/views/mode-cycle.ts';

test('isNearBottom and hasScrollableOverflow handle boundaries and non-overflowing containers', () => {
	// Fits in viewport: no overflow and always considered near bottom.
	assert.equal(
		hasScrollableOverflow({ scrollTop: 0, clientHeight: 500, scrollHeight: 500 }),
		false,
	);
	assert.equal(
		hasScrollableOverflow({ scrollTop: 0, clientHeight: 500, scrollHeight: 320 }),
		false,
	);
	assert.equal(
		isNearBottom({ scrollTop: 0, clientHeight: 500, scrollHeight: 320 }),
		true,
	);

	// Overflowing container at exact threshold vs 1px beyond threshold.
	const atThreshold = {
		scrollTop: 1000 - 500 - DEFAULT_BOTTOM_THRESHOLD_PX,
		clientHeight: 500,
		scrollHeight: 1000,
	};
	assert.equal(hasScrollableOverflow(atThreshold), true);
	assert.equal(isNearBottom(atThreshold), true);
	assert.equal(
		isNearBottom({ ...atThreshold, scrollTop: atThreshold.scrollTop - 1 }),
		false,
	);

	// Custom threshold and defensive NaN/negative values.
	assert.equal(
		isNearBottom({ scrollTop: 490, clientHeight: 500, scrollHeight: 1000 }, 10),
		true,
	);
	assert.equal(
		isNearBottom({ scrollTop: 489, clientHeight: 500, scrollHeight: 1000 }, 10),
		false,
	);
	assert.equal(
		isNearBottom({ scrollTop: Number.NaN, clientHeight: -10, scrollHeight: 0 }),
		true,
	);
});

test('ScrollAnchor detaches when user scrolls up and re-attaches near bottom', () => {
	const anchor = new ScrollAnchor({ thresholdPx: 40 });
	assert.equal(anchor.isSticky(), true);

	// User scrolls up to read earlier messages.
	const scrolledUp = { scrollTop: 200, clientHeight: 500, scrollHeight: 1500 };
	assert.equal(anchor.handleScroll(scrolledUp, 1000), false);
	assert.equal(anchor.isSticky(), false);
	assert.equal(anchor.shouldShowJumpButton(scrolledUp), true);

	// Content keeps streaming while user stays scrolled up: stays detached.
	const streamedMore = { scrollTop: 200, clientHeight: 500, scrollHeight: 2200 };
	assert.equal(anchor.handleScroll(streamedMore, 1100), false);
	assert.equal(anchor.isSticky(), false);
	assert.equal(anchor.shouldShowJumpButton(streamedMore), true);

	// User scrolls back within threshold: re-attaches and hides jump button.
	const backAtBottom = { scrollTop: 1670, clientHeight: 500, scrollHeight: 2200 };
	assert.equal(anchor.handleScroll(backAtBottom, 1200), true);
	assert.equal(anchor.isSticky(), true);
	assert.equal(anchor.shouldShowJumpButton(backAtBottom), false);
});

test('ScrollAnchor guards async scroll events after instant programmatic scroll during streaming', () => {
	const anchor = new ScrollAnchor({ thresholdPx: 40, instantGuardMs: 160 });

	// Programmatic scroll snaps to bottom (scrollHeight=1500, scrollTop=1000).
	anchor.beginProgrammaticScroll(
		{ scrollTop: 1000, clientHeight: 500, scrollHeight: 1500 },
		'instant',
		1000,
	);
	assert.equal(anchor.isSticky(), true);

	// Async scroll event arrives 20ms later after DOM grew another 120px:
	// scrollTop hasn't moved upward, so guard prevents false detach.
	const afterGrowth = { scrollTop: 1000, clientHeight: 500, scrollHeight: 1620 };
	assert.equal(anchor.handleScroll(afterGrowth, 1020), true);
	assert.equal(anchor.isSticky(), true);
	assert.equal(anchor.shouldShowJumpButton(afterGrowth), false);

	// User wheels upward 30ms later (scrollTop drops below lastScrollTop):
	// upward intent overrides the active guard immediately.
	const userScrolledUp = { scrollTop: 920, clientHeight: 500, scrollHeight: 1620 };
	assert.equal(anchor.handleScroll(userScrolledUp, 1050), false);
	assert.equal(anchor.isSticky(), false);
	assert.equal(anchor.shouldShowJumpButton(userScrolledUp), true);
});

test('ScrollAnchor handles smooth Jump to latest scroll, completion, and user interruption', () => {
	const anchor = new ScrollAnchor({
		thresholdPx: 40,
		smoothGuardMs: 500,
		smoothStepExtendMs: 250,
	});

	// Start detached high up in a long conversation.
	anchor.handleScroll({ scrollTop: 100, clientHeight: 500, scrollHeight: 3000 }, 100);
	assert.equal(anchor.isSticky(), false);
	assert.equal(
		anchor.shouldShowJumpButton({ scrollTop: 100, clientHeight: 500, scrollHeight: 3000 }),
		true,
	);

	// User clicks Jump to latest -> immediately re-attaches and hides button.
	anchor.beginProgrammaticScroll(
		{ scrollTop: 100, clientHeight: 500, scrollHeight: 3000 },
		'smooth',
		200,
	);
	assert.equal(anchor.isSticky(), true);
	assert.equal(
		anchor.shouldShowJumpButton({ scrollTop: 100, clientHeight: 500, scrollHeight: 3000 }),
		false,
	);

	// Intermediate smooth-scroll frames keep advancing downward past initial guard.
	assert.equal(
		anchor.handleScroll({ scrollTop: 900, clientHeight: 500, scrollHeight: 3000 }, 500),
		true,
	);
	assert.equal(
		anchor.handleScroll({ scrollTop: 1800, clientHeight: 500, scrollHeight: 3000 }, 720),
		true,
	);
	assert.equal(
		anchor.handleScroll({ scrollTop: 2480, clientHeight: 500, scrollHeight: 3000 }, 900),
		true,
	);

	// Once settled at bottom, scrolling up detaches again.
	assert.equal(
		anchor.handleScroll({ scrollTop: 2100, clientHeight: 500, scrollHeight: 3000 }, 950),
		false,
	);

	// Start another smooth scroll, then interrupt by scrolling upward mid-flight.
	anchor.beginProgrammaticScroll(
		{ scrollTop: 2100, clientHeight: 500, scrollHeight: 3000 },
		'smooth',
		1000,
	);
	assert.equal(
		anchor.handleScroll({ scrollTop: 2250, clientHeight: 500, scrollHeight: 3000 }, 1050),
		true,
	);
	assert.equal(
		anchor.handleScroll({ scrollTop: 2150, clientHeight: 500, scrollHeight: 3000 }, 1080),
		false,
	);
	assert.equal(anchor.isSticky(), false);
});

test('ScrollAnchor attach, detach, reset, and non-overflowing hiding work cleanly', () => {
	const anchor = new ScrollAnchor({ thresholdPx: 40 });
	anchor.detach();
	assert.equal(anchor.isSticky(), false);
	// No jump button when content fits without overflowing.
	assert.equal(
		anchor.shouldShowJumpButton({ scrollTop: 0, clientHeight: 500, scrollHeight: 400 }),
		false,
	);

	anchor.attach();
	assert.equal(anchor.isSticky(), true);

	anchor.detach();
	anchor.reset();
	assert.equal(anchor.isSticky(), true);
});

test('nextPermissionMode cycles Ask -> Plan -> Auto -> Ask and handles defaults', () => {
	assert.deepEqual(PERMISSION_MODE_ORDER, ['ask', 'plan', 'auto']);
	assert.equal(nextPermissionMode('ask'), 'plan');
	assert.equal(nextPermissionMode('plan'), 'auto');
	assert.equal(nextPermissionMode('auto'), 'ask');
	assert.equal(nextPermissionMode(undefined), 'plan');
	assert.equal(nextPermissionMode('unknown'), 'ask');

	assert.equal(permissionModeLabel('ask'), 'Ask');
	assert.equal(permissionModeLabel('plan'), 'Plan');
	assert.equal(permissionModeLabel('auto'), 'Auto');
});
