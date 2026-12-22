import test from 'node:test';
import assert from 'node:assert/strict';
import { parseChartSpec, CHART_PROMPT, MAX_CHART_POINTS, DEFAULT_CHART_HEIGHT } from '../src/core/charts/spec.ts';
import { hideOpenChartBlock } from '../src/obsidian/views/stream-pacing.ts';
import { DEFAULT_AGENT_SYSTEM_PROMPT } from '../src/core/agent/index.ts';

const bar = { type: 'bar', data: { labels: ['A', 'B'], datasets: [{ label: 'x', data: [1, 2] }] } };

test('reads a Chart.js config and keeps only data', () => {
	const r = parseChartSpec(JSON.stringify({ ...bar, title: ' Sales ', height: 5000, plugins: [{ id: 'x' }], options: { indexAxis: 'y' } }));
	assert.equal(r.ok, true);
	assert.equal(r.spec.type, 'bar');
	assert.equal(r.spec.title, 'Sales');
	assert.equal(r.spec.height, 800);
	assert.deepEqual(r.spec.options, { indexAxis: 'y' });
	assert.equal('plugins' in r.spec, false);
	assert.equal(parseChartSpec(JSON.stringify(bar)).spec.height, DEFAULT_CHART_HEIGHT);
});

test('explains what is wrong with a chart', () => {
	const err = (v) => {
		const r = parseChartSpec(typeof v === 'string' ? v : JSON.stringify(v));
		assert.equal(r.ok, false);
		return r.error;
	};
	assert.match(err(''), /empty/);
	assert.match(err('{type: bar}'), /not valid JSON/);
	assert.match(err([1]), /JSON object/);
	assert.match(err({ ...bar, type: 'gantt' }), /Unknown chart type "gantt"/);
	assert.match(err({ type: 'bar', data: { datasets: [] } }), /at least one dataset/);
	assert.match(err({ type: 'bar', data: { labels: 'A', datasets: [{ data: [] }] } }), /labels/);
	assert.match(err({ type: 'bar', data: { datasets: [{ label: 'x' }] } }), /Dataset 1 needs/);
	assert.match(err({ type: 'bar', data: { datasets: [{ data: [], type: 'nope' }] } }), /Dataset 1 has an unknown type/);
	assert.match(err({ type: 'line', data: { datasets: [{ data: new Array(MAX_CHART_POINTS + 1).fill(1) }] } }), /at most/);
	assert.match(err({ ...bar, options: [] }), /options/);
});

test('a mixed chart keeps each dataset type', () => {
	const r = parseChartSpec(JSON.stringify({ type: 'bar', data: { labels: ['a'], datasets: [{ data: [1] }, { type: 'line', data: [2] }] } }));
	assert.equal(r.spec.data.datasets[1].type, 'line');
});

test('a chart block still arriving is shown as a placeholder', () => {
	const open = 'Here:\n\n```achart\n{"type": "bar", "da';
	assert.equal(hideOpenChartBlock(open), 'Here:\n\n*Drawing chart…*\n');
	assert.equal(hideOpenChartBlock('Here:\n\n```achart'), 'Here:\n\n*Drawing chart…*\n');
	// Closing fence still arriving.
	assert.equal(hideOpenChartBlock(`${open}ta": {}}\n\`\`\``), 'Here:\n\n*Drawing chart…*\n');
	const closed = `${open}ta": {}}\n\`\`\`\nAfter`;
	assert.equal(hideOpenChartBlock(closed), closed);
	// Other code blocks, and a chart fence inside one, are left alone.
	const code = 'x\n```js\nconst a = 1;';
	assert.equal(hideOpenChartBlock(code), code);
	const inner = '````md\n```achart\n{}';
	assert.equal(hideOpenChartBlock(inner), inner);
});

test('the agent is told how to chart', () => {
	assert.ok(DEFAULT_AGENT_SYSTEM_PROMPT.includes(CHART_PROMPT));
	assert.match(CHART_PROMPT, /achart/);
	// Fixed numbers from the prompt alone; the skill has the rest.
	assert.match(CHART_PROMPT, /read the `achart` skill/);
});
