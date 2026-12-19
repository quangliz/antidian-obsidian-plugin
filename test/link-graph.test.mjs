import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
	MAX_LINK_GRAPH_LIMIT,
	MAX_NEIGHBORHOOD_VIA,
	MAX_UNRESOLVED_REFERENCED_BY,
	buildLineSnippet,
	buildVaultLinksResult,
	collectMentionTerms,
	computeTwoHopNeighborhood,
	deduplicateEmbeds,
	extractBacklinkContext,
	extractMarkdownHeadings,
	findFirstUnlinkedMention,
	getNoteOutgoingLinks,
	getRankedBacklinks,
	maskMarkdownLine,
	parseInspectLinksParams,
	stripLinkSubpath,
} from '../src/core/link-graph.ts';
import { createInspectLinksTool } from '../src/core/tools/index.ts';

test('parseInspectLinksParams validates mode selection, depth, and limit clamping', () => {
	const noteDefaults = parseInspectLinksParams({ path: ' Projects/Alpha.md ' });
	assert.deepEqual(noteDefaults, {
		path: 'Projects/Alpha.md',
		view: undefined,
		folder: undefined,
		depth: 1,
		includeUnlinkedMentions: false,
		limit: 20,
	});

	const vaultParams = parseInspectLinksParams({
		view: 'hubs',
		folder: 'Projects/',
		limit: 999,
	});
	assert.equal(vaultParams.view, 'hubs');
	assert.equal(vaultParams.folder, 'Projects/');
	assert.equal(vaultParams.limit, MAX_LINK_GRAPH_LIMIT);

	assert.equal(parseInspectLinksParams({ path: 'A.md', limit: 0 }).limit, 1);
	assert.equal(parseInspectLinksParams({ path: 'A.md', limit: -5 }).limit, 1);
	assert.equal(
		parseInspectLinksParams({
			path: 'A.md',
			depth: 2,
			includeUnlinkedMentions: true,
		}).depth,
		2,
	);

	assert.throws(() => parseInspectLinksParams({}), /Specify either "path"/);
	assert.throws(
		() => parseInspectLinksParams({ path: 'A.md', view: 'orphans' }),
		/not both/,
	);
	assert.throws(
		() => parseInspectLinksParams({ view: 'broken' }),
		/Invalid view/,
	);
	assert.throws(
		() => parseInspectLinksParams({ path: 'A.md', depth: 3 }),
		/depth must be 1 or 2/,
	);
});

test('getNoteOutgoingLinks, getRankedBacklinks, stripLinkSubpath, and deduplicateEmbeds', () => {
	const resolved = {
		'A.md': { 'A.md': 2, 'B.md': 1, 'C.md': 3, 'Zero.md': 0 },
		'B.md': { 'A.md': 1 },
		'D.md': { 'A.md': 4 },
		'C.md': { 'A.md': 1 },
	};
	const unresolved = {
		'A.md': { 'Missing One': 1, 'Missing Two': 3 },
	};

	const { outgoing, unresolved: unres } = getNoteOutgoingLinks(
		'A.md',
		resolved,
		unresolved,
	);
	assert.deepEqual(outgoing, [
		{ path: 'C.md', count: 3 },
		{ path: 'B.md', count: 1 },
	]);
	assert.deepEqual(unres, [
		{ target: 'Missing Two', count: 3 },
		{ target: 'Missing One', count: 1 },
	]);

	assert.deepEqual(getRankedBacklinks('A.md', resolved), [
		{ path: 'D.md', count: 4 },
		{ path: 'B.md', count: 1 },
		{ path: 'C.md', count: 1 },
	]);

	assert.equal(stripLinkSubpath('Note#Heading'), 'Note');
	assert.equal(stripLinkSubpath('Folder/Note#^block1'), 'Folder/Note');
	assert.equal(stripLinkSubpath('Plain Note'), 'Plain Note');

	assert.deepEqual(
		deduplicateEmbeds([
			{ link: 'img.png', resolvedPath: 'Assets/img.png' },
			{ link: 'img.png', resolvedPath: 'Assets/img.png' },
			{ link: 'Missing.png', resolvedPath: null },
		]),
		[
			{ link: 'img.png', resolvedPath: 'Assets/img.png' },
			{ link: 'Missing.png', resolvedPath: null },
		],
	);
});

test('computeTwoHopNeighborhood ranks by shared intermediates and excludes 1-hop/self', () => {
	const resolved = {
		'Target.md': { 'Mid1.md': 1, 'Mid2.md': 1 },
		'Mid3.md': { 'Target.md': 1, 'TwoHopStrong.md': 1 },
		'Mid1.md': { 'TwoHopStrong.md': 1, 'TwoHopOut.md': 1, 'Mid2.md': 1 },
		'Mid2.md': { 'TwoHopStrong.md': 1, 'Target.md': 1 },
		'TwoHopIn.md': { 'Mid1.md': 1 },
		'TwoHopBoth.md': { 'Mid1.md': 1 },
		'TwoHopStrong.md': { 'Mid2.md': 1 },
	};
	// Mid2 also links to TwoHopBoth so TwoHopBoth has both incoming and outgoing directions.
	resolved['Mid2.md']['TwoHopBoth.md'] = 1;

	const { neighborhood, truncated } = computeTwoHopNeighborhood(
		'Target.md',
		resolved,
		10,
	);
	assert.equal(truncated, false);
	assert.equal(neighborhood[0]?.path, 'TwoHopStrong.md');
	assert.deepEqual(neighborhood[0]?.via, ['Mid1.md', 'Mid2.md', 'Mid3.md']);
	assert.equal(neighborhood[0]?.direction, 'both');

	const bothItem = neighborhood.find((n) => n.path === 'TwoHopBoth.md');
	assert.equal(bothItem?.direction, 'both');
	assert.deepEqual(bothItem?.via, ['Mid1.md', 'Mid2.md']);

	const outItem = neighborhood.find((n) => n.path === 'TwoHopOut.md');
	assert.equal(outItem?.direction, 'outgoing');
	const inItem = neighborhood.find((n) => n.path === 'TwoHopIn.md');
	assert.equal(inItem?.direction, 'incoming');

	// Self and 1-hop notes are never included in 2-hop neighborhood
	assert.equal(
		neighborhood.some((n) =>
			['Target.md', 'Mid1.md', 'Mid2.md', 'Mid3.md'].includes(n.path),
		),
		false,
	);

	// Limit truncation and via capping
	const dense = { 'Center.md': {} };
	for (let i = 1; i <= 8; i++) {
		dense['Center.md'][`M${i}.md`] = 1;
		dense[`M${i}.md`] = { 'FarHub.md': 1, [`Leaf${i}.md`]: 1 };
	}
	const capped = computeTwoHopNeighborhood('Center.md', dense, 2);
	assert.equal(capped.truncated, true);
	assert.equal(capped.neighborhood.length, 2);
	assert.equal(capped.neighborhood[0]?.path, 'FarHub.md');
	assert.equal(capped.neighborhood[0]?.via.length, MAX_NEIGHBORHOOD_VIA);
});

test('buildVaultLinksResult computes unresolved, orphans, and hubs with folder filtering', () => {
	const notePaths = [
		'Index.md',
		'Projects/Alpha.md',
		'Projects/Beta.md',
		'Projects/Lonely.md',
		'Projects/SelfOnly.md',
		'Projects/DanglingOnly.md',
		'Archive/Old.md',
	];
	const resolvedLinks = {
		'Index.md': { 'Projects/Alpha.md': 1, 'Projects/Beta.md': 1 },
		'Projects/Alpha.md': { 'Projects/Beta.md': 2 },
		'Projects/SelfOnly.md': { 'Projects/SelfOnly.md': 1 },
	};
	const unresolvedLinks = {
		'Index.md': { 'Missing Spec': 1 },
		'Projects/Alpha.md': { 'Missing Spec': 2, 'Future Idea': 1 },
		'Projects/DanglingOnly.md': { 'Missing Spec': 1 },
	};

	// Unresolved view (whole vault)
	const unresolvedAll = buildVaultLinksResult({
		view: 'unresolved',
		notePaths,
		resolvedLinks,
		unresolvedLinks,
	});
	assert.equal(unresolvedAll.view, 'unresolved');
	assert.equal(unresolvedAll.totalTargets, 2);
	assert.equal(unresolvedAll.totalOccurrences, 5);
	assert.deepEqual(unresolvedAll.items[0], {
		target: 'Missing Spec',
		count: 4,
		noteCount: 3,
		referencedBy: ['Index.md', 'Projects/Alpha.md', 'Projects/DanglingOnly.md'],
	});

	// Unresolved view (folder scoped)
	const unresolvedProjects = buildVaultLinksResult({
		view: 'unresolved',
		folder: 'Projects/',
		notePaths,
		resolvedLinks,
		unresolvedLinks,
	});
	assert.equal(unresolvedProjects.view, 'unresolved');
	assert.equal(unresolvedProjects.folder, 'Projects');
	assert.equal(unresolvedProjects.totalOccurrences, 4);
	assert.deepEqual(unresolvedProjects.items[0]?.referencedBy, [
		'Projects/Alpha.md',
		'Projects/DanglingOnly.md',
	]);

	// Orphans view (whole vault): SelfOnly has only a self-link so it is an orphan;
	// DanglingOnly has an outgoing unresolved link so it is not linkless.
	const orphansAll = buildVaultLinksResult({
		view: 'orphans',
		notePaths,
		resolvedLinks,
		unresolvedLinks,
	});
	assert.equal(orphansAll.view, 'orphans');
	assert.deepEqual(orphansAll.notes, [
		'Archive/Old.md',
		'Projects/Lonely.md',
		'Projects/SelfOnly.md',
	]);

	// Orphans view (folder scoped): Projects/Beta.md is linked from Index.md outside Projects -> NOT orphan
	const orphansProjects = buildVaultLinksResult({
		view: 'orphans',
		folder: 'Projects',
		notePaths,
		resolvedLinks,
		unresolvedLinks,
	});
	assert.equal(orphansProjects.view, 'orphans');
	assert.deepEqual(orphansProjects.notes, [
		'Projects/Lonely.md',
		'Projects/SelfOnly.md',
	]);

	// Hubs view (folder scoped): preserves vault-wide inDegree (Index -> Alpha/Beta)
	const hubsProjects = buildVaultLinksResult({
		view: 'hubs',
		folder: 'Projects',
		notePaths,
		resolvedLinks,
		unresolvedLinks,
	});
	assert.equal(hubsProjects.view, 'hubs');
	assert.deepEqual(hubsProjects.items, [
		{ path: 'Projects/Beta.md', inDegree: 2, outDegree: 0, totalDegree: 2 },
		{ path: 'Projects/Alpha.md', inDegree: 1, outDegree: 1, totalDegree: 2 },
	]);
});

test('buildVaultLinksResult caps referencedBy and respects limit truncation', () => {
	const notePaths = [];
	const unresolvedLinks = {};
	for (let i = 1; i <= 15; i++) {
		const p = `Notes/N${String(i).padStart(2, '0')}.md`;
		notePaths.push(p);
		unresolvedLinks[p] = { 'Common Missing': 1, [`Unique ${i}`]: 1 };
	}

	const res = buildVaultLinksResult({
		view: 'unresolved',
		limit: 3,
		notePaths,
		resolvedLinks: {},
		unresolvedLinks,
	});
	assert.equal(res.view, 'unresolved');
	assert.equal(res.truncated, true);
	assert.equal(res.totalTargets, 16);
	assert.equal(res.items.length, 3);
	assert.equal(res.items[0]?.target, 'Common Missing');
	assert.equal(res.items[0]?.noteCount, 15);
	assert.equal(res.items[0]?.referencedBy.length, MAX_UNRESOLVED_REFERENCED_BY);
});

test('extractBacklinkContext extracts enclosing heading, 1-based line, frontmatter links, and fallback snippets', () => {
	const note = [
		'---',
		'title: Daily Log',
		'project: "[[Alpha]]"',
		'---',
		'# Morning',
		'```md',
		'## Fake Heading In Code',
		'```',
		'Reviewed [[Alpha]] design notes today.',
		'## Afternoon',
		'Follow up on [[Alpha|Project Alpha]] milestones.',
	].join('\r\n');

	const headings = extractMarkdownHeadings(note.split(/\r?\n/));
	assert.deepEqual(headings, [
		{ heading: 'Morning', line: 4 },
		{ heading: 'Afternoon', line: 9 },
	]);

	const ctx1 = extractBacklinkContext({
		content: note,
		headings,
		matchLine: 8,
		matchCol: 9,
	});
	assert.deepEqual(ctx1, {
		heading: 'Morning',
		line: 9,
		snippet: 'Reviewed [[Alpha]] design notes today.',
	});

	const ctx2 = extractBacklinkContext({
		content: note,
		matchLine: 10,
	});
	assert.deepEqual(ctx2, {
		heading: 'Afternoon',
		line: 11,
		snippet: 'Follow up on [[Alpha|Project Alpha]] milestones.',
	});

	const fmCtx = extractBacklinkContext({
		content: note,
		frontmatterKey: 'project',
		frontmatterOriginal: '[[Alpha]]',
	});
	assert.deepEqual(fmCtx, {
		line: 3,
		snippet: 'project: "[[Alpha]]"',
	});

	const fallbackCtx = extractBacklinkContext({
		content: note,
		targetPath: 'Projects/Alpha.md',
		targetBasename: 'Alpha',
	});
	assert.equal(fallbackCtx.heading, 'Morning');
	assert.equal(fallbackCtx.line, 9);

	// Long line centering
	const longLine = `${'a'.repeat(120)} [[Alpha]] ${'b'.repeat(120)}`;
	const snippet = buildLineSnippet(longLine, 121, 9, 60);
	assert.ok(snippet.includes('[[Alpha]]'));
	assert.ok(snippet.startsWith('…') && snippet.endsWith('…'));
});

test('collectMentionTerms and findFirstUnlinkedMention enforce word boundaries and skip code/links/frontmatter', () => {
	const terms = collectMentionTerms('Alpha', [
		'AI',
		'Go',
		'Project Alpha',
		'alpha',
		'  ',
		'C++',
	]);
	assert.deepEqual(terms, ['Project Alpha', 'Alpha', 'C++']);

	const content = [
		'---',
		'summary: Mentions Alpha in frontmatter',
		'---',
		'# Intro',
		'Already linked via [[Alpha]] and ![[Alpha]] and [Project Alpha](Alpha.md).',
		'Inline code `Project Alpha` and ``Alpha`` and https://example.com/Alpha should be skipped.',
		'```ts',
		'const name = "Project Alpha";',
		'```',
		'~~~text',
		'Alpha inside tilde fence',
		'~~~',
		'Alphabetical and preAlpha are not word-boundary matches.',
		'## Real Section',
		'🚀 Discussed Project Alpha with the team today.',
	].join('\n');

	const hit = findFirstUnlinkedMention(content, terms);
	assert.deepEqual(hit, {
		matchedTerm: 'Project Alpha',
		heading: 'Real Section',
		line: 15,
		snippet: '🚀 Discussed Project Alpha with the team today.',
	});

	// Word-boundary check for short 3-char terms & special symbols
	assert.equal(
		findFirstUnlinkedMention('This is rapid capital growth.', ['API']),
		null,
	);
	const apiHit = findFirstUnlinkedMention('Call the API endpoint.', ['API']);
	assert.equal(apiHit?.matchedTerm, 'API');
	assert.equal(apiHit?.line, 1);

	const cppHit = findFirstUnlinkedMention('Ported from C++ to Rust.', ['C++']);
	assert.equal(cppHit?.matchedTerm, 'C++');

	// Unicode word-boundary check
	assert.equal(
		findFirstUnlinkedMention('Visit Caféteria later.', ['Café']),
		null,
	);
	const unicodeHit = findFirstUnlinkedMention('Met at the Café today.', ['Café']);
	assert.equal(unicodeHit?.matchedTerm, 'Café');

	// Mask preserves length even with astral emoji + links + inline code
	const lineWithEmoji = '🔥 See [[Alpha]] and `code` and [txt](url) end';
	const masked = maskMarkdownLine(lineWithEmoji);
	assert.equal(masked.length, lineWithEmoji.length);
	assert.equal(masked.includes('Alpha'), false);
	assert.equal(masked.includes('code'), false);
	assert.equal(masked.includes('txt'), false);
	assert.ok(masked.endsWith(' end'));
});

test('createInspectLinksTool enforces vault boundaries, read-only flag, and context recording', async () => {
	const received = [];
	const recorded = [];
	const configDir = '.vault-config';
	const vaultService = {
		isPathWithinVault(p) {
			return (
				!p.includes('..') &&
				!p.startsWith('/') &&
				!p.includes(configDir) &&
				!p.includes('.git')
			);
		},
		async inspectLinks(params) {
			received.push(params);
			if (params.path === 'Missing.md') return null;
			return {
				mode: 'note',
				path: params.path ?? 'Index.md',
				outgoing: [],
				unresolved: [],
				embeds: [],
				backlinks: [],
				totalBacklinks: 0,
			};
		},
	};

	const tool = createInspectLinksTool(vaultService);
	assert.equal(tool.name, 'inspect_links');
	assert.equal(tool.mutates, false);

	await assert.rejects(
		() => tool.execute({ path: '../secret.md' }),
		/must stay within the vault/,
	);
	await assert.rejects(
		() => tool.execute({ path: `${configDir}/app.json` }),
		/must stay within the vault/,
	);
	await assert.rejects(
		() => tool.execute({ view: 'orphans', folder: '/etc' }),
		/must stay within the vault/,
	);
	await assert.rejects(
		() => tool.execute({ view: 'orphans', folder: '.git' }),
		/must stay within the vault/,
	);

	const res = await tool.execute(
		{ path: 'Projects/Alpha.md', depth: 2 },
		{
			recordContext: (ref) => recorded.push(ref),
		},
	);
	assert.equal(res?.mode, 'note');
	assert.equal(received[0]?.depth, 2);
	assert.deepEqual(recorded, [
		{ path: 'Projects/Alpha.md', reason: 'Inspect links' },
	]);

	assert.equal(await tool.execute({ path: 'Missing.md' }), null);
});

test('findFirstUnlinkedMention prefilter keeps headings, fences, and multi-word terms', () => {
	assert.equal(findFirstUnlinkedMention('nothing here\nat all', ['Quantum']), null);
	const content = [
		'# Intro',
		'plain line',
		'```',
		'quantum in code',
		'```',
		'## Details',
		'We use Quantum Computing here.',
	].join('\n');
	const hit = findFirstUnlinkedMention(content, ['quantum computing']);
	assert.equal(hit?.line, 7);
	assert.equal(hit?.heading, 'Details');
	assert.equal(hit?.matchedTerm, 'quantum computing');
});
