import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { bundledSkillsDir, installBundledSkills } from '../src/core/models/bundled-skills.ts';
import { parseSkillMarkdown } from '../src/core/skills/vault-skills.ts';
import { CHART_TYPES, parseChartSpec } from '../src/core/charts/spec.ts';
import { CHART_AGGREGATES, FILE_COLUMNS, parseChartSource } from '../src/core/charts/source.ts';
import { CHART_PERIODS } from '../src/core/charts/dates.ts';

const root = new URL('../src/core/skills/bundled/', import.meta.url);
const read = (name) => fs.readFileSync(new URL(`${name}/SKILL.md`, root), 'utf8');

test('every bundled skill parses and is listed', () => {
	const folders = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
	const index = fs.readFileSync(new URL('index.ts', root), 'utf8');
	assert.ok(folders.includes('achart'));
	for (const folder of folders) {
		assert.equal(parseSkillMarkdown(read(folder), folder).name, folder);
		assert.ok(index.includes(`name: '${folder}'`), `index.ts lists ${folder}`);
	}
});

test('the achart skill\'s examples are charts that draw', () => {
	const examples = [...read('achart').matchAll(/```json\n([\s\S]*?)\n```/g)].map((m) => m[1]);
	assert.ok(examples.length >= 7, `found ${examples.length} examples`);
	for (const example of examples) {
		const parsed = parseChartSpec(example);
		assert.ok(parsed.ok, `${parsed.error}\n${example}`);
	}
});

test('the achart skill covers every setting', () => {
	const skill = read('achart');
	const keysIn = (error) => error.slice(error.lastIndexOf(':') + 1).replace(/\.$/, '').split(',').map((k) => k.trim());
	const series = parseChartSpec('{"type":"bar","source":{},"x":"a","y":{"nope":1}}').error;
	const names = [
		...CHART_TYPES, ...CHART_AGGREGATES, ...CHART_PERIODS, ...FILE_COLUMNS,
		...keysIn(parseChartSource({ nope: 1 })), ...keysIn(series),
		'title', 'height', 'goal', 'options', 'last', 'table',
	];
	assert.ok(names.includes('hasProperties') && names.includes('average'), names.join(' '));
	for (const name of names) assert.ok(skill.includes(`\`${name}\``), `the skill explains \`${name}\``);
});

test('the achart skill is right about what fails', () => {
	const live = { type: 'bar', source: { folder: 'Daily' }, x: 'file.name', y: 'steps' };
	const fails = (over) => assert.equal(parseChartSpec(JSON.stringify({ ...live, ...over })).ok, false, JSON.stringify(over));
	assert.equal(parseChartSpec(JSON.stringify(live)).ok, true);
	fails({ by: 'week' });
	fails({ y: ['steps', { column: 'sleep', aggregate: 'avg' }] });
	fails({ type: 'pie', y: { column: 'steps', running: true } });
	fails({ y: { column: 'steps', tension: 0.4 } });
	fails({ type: 'bubble' });
	fails({ type: 'scatter', last: '30 days' });
	fails({ source: { folders: 'Daily' } });
	fails({ data: { datasets: [{ data: [1] }] } });
});

test('bundled skills are installed, updated, and otherwise left alone', () => {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), 'antidian-skills-'));
	try {
		const file = path.join(bundledSkillsDir('data', home), 'demo', 'SKILL.md');
		installBundledSkills([{ name: 'demo', content: 'one' }], 'data', home);
		assert.equal(fs.readFileSync(file, 'utf8'), 'one');
		fs.utimesSync(file, 1, 1);
		installBundledSkills([{ name: 'demo', content: 'one' }], 'data', home);
		assert.equal(fs.statSync(file).mtimeMs, 1000, 'an unchanged skill is not written again');
		installBundledSkills([{ name: 'demo', content: 'two' }], 'data', home);
		assert.equal(fs.readFileSync(file, 'utf8'), 'two');
	} finally {
		fs.rmSync(home, { recursive: true, force: true });
	}
});
