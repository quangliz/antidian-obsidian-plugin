import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
	ALL_OVERVIEW_SECTIONS,
	DEFAULT_OVERVIEW_DEPTH,
	DEFAULT_OVERVIEW_LIMIT,
	MAX_OVERVIEW_DEPTH,
	MAX_OVERVIEW_LIMIT,
	MAX_PROPERTY_SAMPLES,
	MAX_PROPERTY_SAMPLE_CHARS,
	buildVaultOverview,
	extractNoteTags,
	inferPropertyValueType,
	isHiddenVaultPath,
	normalizeTag,
	parseVaultOverviewParams,
} from '../src/core/vault-overview.ts';
import { createGetVaultOverviewTool } from '../src/core/tools/index.ts';

test('parseVaultOverviewParams validates defaults, clamping, and errors', () => {
	const defaults = parseVaultOverviewParams({});
	assert.deepEqual(defaults, {
		folder: undefined,
		depth: DEFAULT_OVERVIEW_DEPTH,
		sections: [...ALL_OVERVIEW_SECTIONS],
		limit: DEFAULT_OVERVIEW_LIMIT,
	});

	const custom = parseVaultOverviewParams({
		folder: ' Projects/Sub ',
		depth: 99,
		sections: ['tags', 'properties', 'tags'],
		limit: 500,
	});
	assert.equal(custom.folder, 'Projects/Sub');
	assert.equal(custom.depth, MAX_OVERVIEW_DEPTH);
	assert.deepEqual(custom.sections, ['tags', 'properties']);
	assert.equal(custom.limit, MAX_OVERVIEW_LIMIT);

	assert.equal(parseVaultOverviewParams({ depth: 0, limit: -10 }).depth, 1);
	assert.equal(parseVaultOverviewParams({ depth: 0, limit: -10 }).limit, 1);

	assert.throws(
		() => parseVaultOverviewParams({ depth: 'deep' }),
		/depth must be a number/,
	);
	assert.throws(
		() => parseVaultOverviewParams({ sections: [] }),
		/non-empty array/,
	);
	assert.throws(
		() => parseVaultOverviewParams({ sections: 'tags' }),
		/non-empty array/,
	);
	assert.throws(
		() => parseVaultOverviewParams({ sections: ['folders', 'links'] }),
		/Invalid section "links"/,
	);
});

test('isHiddenVaultPath detects dot-prefixed segments and blank paths', () => {
	assert.equal(isHiddenVaultPath('.hidden-config/workspace.md'), true);
	assert.equal(isHiddenVaultPath('.git/HEAD'), true);
	assert.equal(isHiddenVaultPath('.agents/skills/daily/SKILL.md'), true);
	assert.equal(isHiddenVaultPath('Archive/.trash/Old.md'), true);
	assert.equal(isHiddenVaultPath(''), true);
	assert.equal(isHiddenVaultPath('Projects/Roadmap.md'), false);
	assert.equal(isHiddenVaultPath('Notes/v1.2.md'), false);
});

test('normalizeTag and extractNoteTags normalize inline and frontmatter tags cleanly', () => {
	assert.equal(normalizeTag('project'), '#project');
	assert.equal(normalizeTag('##project/web/'), '#project/web');
	assert.equal(normalizeTag('  #a//b/  '), '#a/b');
	assert.equal(normalizeTag(''), null);
	assert.equal(normalizeTag('###'), null);
	assert.equal(normalizeTag('///'), null);
	assert.equal(normalizeTag('has space'), null);

	// Array frontmatter + inline + duplicate casing
	assert.deepEqual(
		extractNoteTags(['#Project/Web', '#ai'], {
			tags: ['project/web', 'research', ''],
			tag: 'notes, #AI',
		}),
		['#Project/Web', '#ai', '#research', '#notes'],
	);

	// Single string frontmatter with comma/space-separated tags
	assert.deepEqual(
		extractNoteTags(undefined, { tags: 'draft, review #urgent' }),
		['#draft', '#review', '#urgent'],
	);

	// Missing or non-string frontmatter tags
	assert.deepEqual(extractNoteTags(undefined, { tags: null }), []);
	assert.deepEqual(extractNoteTags(undefined, { tags: [123, null, 'ok'] }), ['#ok']);
});

test('inferPropertyValueType classifies YAML frontmatter types accurately', () => {
	assert.equal(inferPropertyValueType(null), 'null');
	assert.equal(inferPropertyValueType(undefined), 'null');
	assert.equal(inferPropertyValueType(true), 'boolean');
	assert.equal(inferPropertyValueType(42), 'number');
	assert.equal(inferPropertyValueType('2026-11-28'), 'date');
	assert.equal(inferPropertyValueType('2026-11-28T14:30:00Z'), 'date');
	assert.equal(inferPropertyValueType(new Date('2026-11-28')), 'date');
	assert.equal(inferPropertyValueType('2026-99-99'), 'string');
	assert.equal(inferPropertyValueType('draft'), 'string');
	assert.equal(inferPropertyValueType(['a', 'b']), 'array');
	assert.equal(inferPropertyValueType({ nested: 1 }), 'object');
});

test('buildVaultOverview rolls up folders with direct/recursive counts, depth cap, and folder scope', () => {
	const notes = [
		{ path: 'Home.md' },
		{ path: 'Projects/Roadmap.md' },
		{ path: 'Projects/App/Spec.md' },
		{ path: 'Projects/App/V2/Plan.md' },
		{ path: 'Projects/App/V2/Deep/Idea.md' },
		{ path: 'Daily/2026-01-01.md' },
		{ path: 'Daily/2026-01-02.md' },
		{ path: '.agents/skills/test/SKILL.md' },
		{ path: '.trash/Deleted.md' },
	];

	const full = buildVaultOverview(notes, { depth: 2, sections: ['folders'] });
	assert.equal(full.totalNotes, 7);
	assert.equal(full.rootNotes, 1);
	assert.equal(full.tags, undefined);
	assert.equal(full.properties, undefined);
	assert.equal(full.folders?.depth, 2);
	assert.equal(full.folders?.totalFolders, 5);
	assert.equal(full.folders?.truncated, undefined);
	assert.deepEqual(full.folders?.items, [
		{
			path: 'Projects',
			depth: 1,
			directNotes: 1,
			recursiveNotes: 4,
			subfolderCount: 1,
		},
		{
			path: 'Projects/App',
			depth: 2,
			directNotes: 1,
			recursiveNotes: 3,
			subfolderCount: 1,
		},
		{
			path: 'Daily',
			depth: 1,
			directNotes: 2,
			recursiveNotes: 2,
			subfolderCount: 0,
		},
	]);

	// Scoped to Projects with depth 2: relative depth shifts so Projects/App is depth 1 and Projects/App/V2 is depth 2
	const scoped = buildVaultOverview(notes, {
		folder: 'projects/',
		depth: 2,
		sections: ['folders'],
	});
	assert.equal(scoped.folder, 'projects');
	assert.equal(scoped.totalNotes, 4);
	assert.equal(scoped.rootNotes, 1);
	assert.equal(scoped.folders?.totalFolders, 3);
	assert.deepEqual(scoped.folders?.items, [
		{
			path: 'Projects/App',
			depth: 1,
			directNotes: 1,
			recursiveNotes: 3,
			subfolderCount: 1,
		},
		{
			path: 'Projects/App/V2',
			depth: 2,
			directNotes: 1,
			recursiveNotes: 2,
			subfolderCount: 1,
		},
	]);

	// Limit truncation on folders
	const limited = buildVaultOverview(notes, {
		depth: 5,
		limit: 2,
		sections: ['folders'],
	});
	assert.equal(limited.folders?.items.length, 2);
	assert.equal(limited.folders?.truncated, true);
});

test('buildVaultOverview aggregates nested tags without double-counting per note', () => {
	const notes = [
		{
			path: 'A.md',
			inlineTags: ['#project/web', '#project/mobile'],
		},
		{
			path: 'B.md',
			inlineTags: ['#Project'],
			frontmatter: { tags: ['project/web', 'status/active'] },
		},
		{
			path: 'C.md',
			frontmatter: { tags: 'project/web/frontend, #project' },
		},
		{
			path: 'D.md',
			frontmatter: { tag: 'Solo' },
		},
	];

	const overview = buildVaultOverview(notes, { sections: ['tags'] });
	assert.equal(overview.totalNotes, 4);
	assert.equal(overview.folders, undefined);
	assert.equal(overview.properties, undefined);

	const byTag = new Map(
		overview.tags?.items.map((item) => [item.tag.toLowerCase(), item]),
	);

	// #project: B and C carry it directly (2); A, B, C carry it or descendants (3) — never double-counted
	assert.deepEqual(byTag.get('#project'), {
		tag: '#project',
		directCount: 2,
		totalCount: 3,
	});
	// #project/web: A and B directly (2); A, B, C with descendant frontend (3)
	assert.deepEqual(byTag.get('#project/web'), {
		tag: '#project/web',
		directCount: 2,
		totalCount: 3,
	});
	// #project/web/frontend: C only
	assert.deepEqual(byTag.get('#project/web/frontend'), {
		tag: '#project/web/frontend',
		directCount: 1,
		totalCount: 1,
	});
	// #status rolled up purely from #status/active
	assert.deepEqual(byTag.get('#status'), {
		tag: '#status',
		directCount: 0,
		totalCount: 1,
	});
	assert.deepEqual(byTag.get('#solo'), {
		tag: '#Solo',
		directCount: 1,
		totalCount: 1,
	});

	// Limit truncation on tags
	const limited = buildVaultOverview(notes, { sections: ['tags'], limit: 3 });
	assert.equal(limited.tags?.items.length, 3);
	assert.equal(limited.tags?.truncated, true);
	assert.equal(limited.tags?.totalUniqueTags, overview.tags?.totalUniqueTags);
});

test('buildVaultOverview discovers properties with privacy-safe sample suppression and caps', () => {
	const sharedPrefix =
		'https://internal.example.corp/confidential-client-alpha/docs/';
	const longRepeated =
		'This is a genuinely repeated template classification string over sixty chars long';

	const notes = [
		{
			path: 'N1.md',
			frontmatter: {
				position: { start: { line: 0 } },
				status: 'done',
				priority: 1,
				published: true,
				created: '2026-01-10',
				title: 'Private Unique Title One',
				summary: 'Confidential meeting notes with Alice',
				url: `${sharedPrefix}secret-page-1`,
				keywords: ['secret-only-in-one-note', 'secret-only-in-one-note', 'shared-kw'],
				templateNote: longRepeated,
				constructor: 'safe-value',
			},
		},
		{
			path: 'N2.md',
			frontmatter: {
				Status: 'Done',
				priority: 1,
				published: false,
				created: '2026-01-11',
				title: 'Private Unique Title Two',
				summary: 'Confidential meeting notes with Bob',
				url: `${sharedPrefix}secret-page-2`,
				keywords: ['shared-kw', { ignoredObj: true }],
				templateNote: longRepeated,
				constructor: 'safe-value',
			},
		},
		{
			path: 'N3.md',
			frontmatter: {
				status: 'draft',
				priority: 'high',
				published: true,
				created: '2026-01-12',
				title: 'Private Unique Title Three',
				url: `${sharedPrefix}secret-page-3`,
			},
		},
		{
			path: 'N4.md',
			frontmatter: {
				status: 'draft',
			},
		},
	];

	const overview = buildVaultOverview(notes, { sections: ['properties'] });
	const byKey = new Map(
		overview.properties?.items.map((item) => [item.key.toLowerCase(), item]),
	);

	// Obsidian internal position key is excluded
	assert.equal(byKey.has('position'), false);

	// status: repeated values emitted (>=2 notes), case-insensitive grouping
	assert.deepEqual(byKey.get('status'), {
		key: 'status',
		noteCount: 4,
		types: ['string'],
		sampleValues: [
			{ value: 'done', count: 2 },
			{ value: 'draft', count: 2 },
		],
	});

	// priority: mixed types sorted by frequency (number: 2, string: 1)
	assert.deepEqual(byKey.get('priority'), {
		key: 'priority',
		noteCount: 3,
		types: ['number', 'string'],
		sampleValues: [{ value: '1', count: 2 }],
	});

	// published: boolean repeated value
	assert.deepEqual(byKey.get('published'), {
		key: 'published',
		noteCount: 3,
		types: ['boolean'],
		sampleValues: [{ value: 'true', count: 2 }],
	});

	// created: date type detected; unique dates suppressed
	assert.deepEqual(byKey.get('created'), {
		key: 'created',
		noteCount: 3,
		types: ['date'],
	});

	// Freeform unique keys NEVER emit sampleValues
	assert.equal(byKey.get('title')?.sampleValues, undefined);
	assert.equal(byKey.get('summary')?.sampleValues, undefined);
	// Long unique URLs sharing a >60-char prefix MUST NOT collide into a sample value
	assert.equal(byKey.get('url')?.sampleValues, undefined);

	// Array duplicates within a single note count as 1 note, not 2; cross-note shared items emit
	assert.deepEqual(byKey.get('keywords'), {
		key: 'keywords',
		noteCount: 2,
		types: ['array'],
		sampleValues: [{ value: 'shared-kw', count: 2 }],
	});

	// Repeated value longer than 60 chars is truncated to <= 60 chars after exact matching
	const tmplSample = byKey.get('templatenote')?.sampleValues?.[0];
	assert.ok(tmplSample);
	assert.equal(tmplSample.count, 2);
	assert.ok(tmplSample.value.length <= MAX_PROPERTY_SAMPLE_CHARS);
	assert.ok(tmplSample.value.endsWith('…'));

	// Prototype-named keys work safely via Map
	assert.deepEqual(byKey.get('constructor'), {
		key: 'constructor',
		noteCount: 2,
		types: ['string'],
		sampleValues: [{ value: 'safe-value', count: 2 }],
	});
});

test('buildVaultOverview caps property sampleValues at MAX_PROPERTY_SAMPLES and flags samplesTruncated', () => {
	const notes = [];
	// Create 10 distinct statuses, each appearing in 2 notes
	for (let i = 0; i < 10; i++) {
		notes.push({ path: `A${i}.md`, frontmatter: { status: `s${i}` } });
		notes.push({ path: `B${i}.md`, frontmatter: { status: `s${i}` } });
	}
	const overview = buildVaultOverview(notes, { sections: ['properties'] });
	const status = overview.properties?.items[0];
	assert.ok(status);
	assert.equal(status.sampleValues?.length, MAX_PROPERTY_SAMPLES);
	assert.equal(status.samplesTruncated, true);
});

test('createGetVaultOverviewTool validates folder boundaries and delegates parsed params', async () => {
	let receivedParams;
	const configDir = '.custom-config';
	const tool = createGetVaultOverviewTool({
		isPathWithinVault: (p) =>
			!p.includes('..') &&
			!p.startsWith('/') &&
			!p.startsWith(configDir) &&
			!p.startsWith('.git'),
		async getVaultOverview(params) {
			receivedParams = params;
			return buildVaultOverview([{ path: 'Projects/A.md', inlineTags: ['#p'] }], params);
		},
	});

	assert.equal(tool.name, 'get_vault_overview');
	assert.equal(tool.mutates, false);

	const res = await tool.execute({
		folder: 'Projects',
		depth: 3,
		sections: ['folders', 'tags'],
		limit: 10,
	});
	assert.deepEqual(receivedParams, {
		folder: 'Projects',
		depth: 3,
		sections: ['folders', 'tags'],
		limit: 10,
	});
	assert.equal(res.totalNotes, 1);

	await assert.rejects(
		() => tool.execute({ folder: '../outside' }),
		/must stay within the vault/,
	);
	await assert.rejects(
		() => tool.execute({ folder: '/etc' }),
		/must stay within the vault/,
	);
	await assert.rejects(
		() => tool.execute({ folder: configDir }),
		/must stay within the vault/,
	);
	await assert.rejects(
		() => tool.execute({ sections: ['invalid'] }),
		/Invalid section/,
	);

	// Fallback when VaultService omits getVaultOverview
	const fallbackTool = createGetVaultOverviewTool({});
	const empty = await fallbackTool.execute({});
	assert.equal(empty.totalNotes, 0);
	assert.deepEqual(empty.sections, ['folders', 'tags', 'properties']);
});
