import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
	dailyNotePath,
	matchTemplate,
	renderCoreTemplate,
	resolveDateInput,
	usesTemplaterSyntax,
} from '../src/core/templates.ts';
import { createGetDailyNoteTool, createGetTemplateTool } from '../src/core/tools/templates.ts';

const NOW = new Date(2026, 11, 10, 9, 30); // 2026-12-10 09:30 local

test('resolves relative and absolute dates', () => {
	assert.equal(resolveDateInput(undefined, NOW), '2026-12-10');
	assert.equal(resolveDateInput('Yesterday', NOW), '2026-12-09');
	assert.equal(resolveDateInput('tomorrow', NOW), '2026-12-11');
	assert.equal(resolveDateInput('+30', NOW), '2027-01-09');
	assert.equal(resolveDateInput('-10', NOW), '2026-11-30');
	assert.equal(resolveDateInput('2024-02-29', NOW), '2024-02-29');
	assert.equal(resolveDateInput('2026-02-31', NOW), null);
	assert.equal(resolveDateInput('next week', NOW), null);
});

test('builds daily note paths', () => {
	assert.equal(dailyNotePath('', '2026-12-10'), '2026-12-10.md');
	assert.equal(dailyNotePath('/Journal/', '2026/12/2026-12-10'), 'Journal/2026/12/2026-12-10.md');
});

/** A tiny moment-like formatter: enough tokens for the tests. */
function fakeFormat(iso, pattern) {
	const [y, m, d] = iso.split('-');
	return pattern
		.replace('YYYY', y)
		.replace('MM', m)
		.replace('DD', d)
		.replace('HH', '09')
		.replace('mm', '30')
		.replace('dddd', 'Thursday');
}

test('fills in core template variables and leaves the rest', () => {
	const out = renderCoreTemplate(
		'# {{title}}\n{{date}} {{time}} {{ date:YYYY }} {{Time:HH}} {{other}} <% tp.date.now() %>',
		{
			title: 'Plan',
			dateFormat: 'DD/MM/YYYY',
			timeFormat: 'HH:mm',
			format: (p) => fakeFormat('2026-12-10', p),
		},
	);
	assert.equal(out, '# Plan\n10/12/2026 09:30 2026 09 {{other}} <% tp.date.now() %>');
	assert.equal(usesTemplaterSyntax(out), true);
	assert.equal(usesTemplaterSyntax('{{date}}'), false);
});

test('matches templates by path, name, or file name', () => {
	const list = ['Templates/Meeting.md', 'Templates/Daily/Day.md'];
	assert.equal(matchTemplate(list, 'meeting'), 'Templates/Meeting.md');
	assert.equal(matchTemplate(list, 'Day.md'), 'Templates/Daily/Day.md');
	assert.equal(matchTemplate(list, 'Templates/Daily/Day'), 'Templates/Daily/Day.md');
	assert.equal(matchTemplate(list, 'Missing'), undefined);
});

function service({ files = {}, daily = {}, templates = {} } = {}) {
	return {
		getDailyNotesConfig: () => ({ enabled: true, folder: 'Journal', format: 'YYYY-MM-DD', ...daily }),
		getTemplatesConfig: () => ({
			enabled: true,
			folder: 'Templates',
			dateFormat: 'YYYY-MM-DD',
			timeFormat: 'HH:mm',
			...templates,
		}),
		formatDate: fakeFormat,
		listMarkdownFiles: (folder) => Object.keys(files).filter((p) => p.startsWith(`${folder}/`)),
		exists: (p) => p in files,
		read: async (p) => (p in files ? files[p] : null),
	};
}

test('get_daily_note returns an existing note without content', async () => {
	const tool = createGetDailyNoteTool(service({ files: { 'Journal/2026-12-09.md': 'x' } }), () => NOW);
	const res = await tool.execute({ date: 'yesterday' });
	assert.equal(res.path, 'Journal/2026-12-09.md');
	assert.equal(res.exists, true);
	assert.equal(res.initialContent, undefined);
	assert.equal(tool.mutates, undefined);
});

test('get_daily_note fills in the template for a missing note', async () => {
	const tool = createGetDailyNoteTool(
		service({
			daily: { template: 'Templates/Day' },
			files: { 'Templates/Day.md': '# {{title}} ({{date:dddd}})\n<% tp.file.title %>' },
		}),
		() => NOW,
	);
	const res = await tool.execute({});
	assert.equal(res.path, 'Journal/2026-12-10.md');
	assert.equal(res.exists, false);
	assert.equal(res.templatePath, 'Templates/Day.md');
	assert.equal(res.initialContent, '# 2026-12-10 (Thursday)\n<% tp.file.title %>');
	assert.equal(res.usesTemplater, true);
	assert.match(res.hint, /Templater/);
});

test('get_daily_note rejects unknown dates and starts empty without a template', async () => {
	const tool = createGetDailyNoteTool(service(), () => NOW);
	assert.match((await tool.execute({ date: 'someday' })).error, /Unrecognized date/);
	assert.equal((await tool.execute({})).initialContent, '');
});

test('get_template lists and renders templates', async () => {
	const svc = service({
		files: { 'Templates/Meeting.md': '# {{title}}\nDate: {{date}}', 'Notes/A.md': 'a' },
	});
	const tool = createGetTemplateTool(svc, () => NOW);
	assert.deepEqual(await tool.execute({}), {
		templatesFolder: 'Templates',
		templates: ['Templates/Meeting.md'],
		truncated: false,
	});
	const res = await tool.execute({ name: 'meeting', title: 'Kickoff', date: '2026-12-11' });
	assert.equal(res.content, '# Kickoff\nDate: 2026-12-11');
	assert.equal(res.usesTemplater, false);
	assert.match((await tool.execute({ name: 'nope' })).error, /No template named/);
});

test('get_template explains a missing template folder', async () => {
	const off = createGetTemplateTool(service({ templates: { enabled: false, folder: undefined } }));
	assert.match((await off.execute({})).error, /turned off/);
	const noFolder = createGetTemplateTool(service({ templates: { folder: '' } }));
	assert.match((await noFolder.execute({})).error, /No template folder/);
});
