import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
	parseAgyQuotaOutput,
	resolveDirectWindowsCmdTarget,
} from '../src/core/models/antigravity-acp.ts';

test('parseAgyQuotaOutput parses legacy command.data.groups format', () => {
	const groups = parseAgyQuotaOutput(
		JSON.stringify({
			command: {
				data: {
					groups: [
						{
							name: 'Gemini Models',
							description: 'Weekly quota',
							buckets: [
								{
									id: 'b1',
									name: 'Weekly Limit Remaining',
									remaining_fraction: 0.75,
									reset_time: '2026-12-10T00:00:00Z',
								},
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
			description: 'Weekly quota',
			buckets: [
				{
					id: 'b1',
					name: 'Weekly Limit Remaining',
					description: undefined,
					window: undefined,
					remainingFraction: 0.75,
					resetTime: '2026-12-10T00:00:00Z',
				},
			],
		},
	]);
});

test('parseAgyQuotaOutput parses agy response TSV format', () => {
	const groups = parseAgyQuotaOutput(
		JSON.stringify({
			conversation_id: '',
			status: 'SUCCESS',
			response: [
				'Gemini Models\tWeekly Limit Remaining\t75%\t2026-12-10T00:00:00Z',
				'Gemini Models\t5-Hour Limit Remaining\t100%\t',
				'Claude Models\tWeekly Limit Remaining\t50%\t2026-12-11T00:00:00Z',
			].join('\n'),
		}),
	);
	assert.equal(groups.length, 2);
	assert.equal(groups[0].name, 'Gemini Models');
	assert.equal(groups[0].buckets.length, 2);
	assert.equal(groups[0].buckets[0].remainingFraction, 0.75);
	assert.equal(groups[0].buckets[0].resetTime, '2026-12-10T00:00:00Z');
	assert.equal(groups[0].buckets[1].remainingFraction, 1);
	assert.equal(groups[0].buckets[1].resetTime, undefined);
	assert.equal(groups[1].name, 'Claude Models');
	assert.equal(groups[1].buckets[0].remainingFraction, 0.5);
});

test('resolveDirectWindowsCmdTarget unwraps Node .cmd shims on Windows and passes executables through', () => {
	const env = { PATH: 'C:\\bin' };
	assert.deepEqual(resolveDirectWindowsCmdTarget('C:\\bin\\agy.exe', ['--acp'], env), {
		command: 'C:\\bin\\agy.exe',
		args: ['--acp'],
		env,
	});

	if (process.platform === 'win32') {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antidian-cmd-test-'));
		try {
			const entry = path.join(dir, 'cli.js');
			const shim = path.join(dir, 'agy.cmd');
			fs.writeFileSync(entry, 'console.log("ok");\n', 'utf8');
			fs.writeFileSync(
				shim,
				'@ECHO off\r\n"%~dp0\\node.exe" "%~dp0\\cli.js" %*\r\n',
				'utf8',
			);
			const resolved = resolveDirectWindowsCmdTarget(shim, ['--acp'], env);
			assert.equal(resolved.command, process.execPath);
			assert.deepEqual(resolved.args, [entry, '--acp']);
			assert.equal(resolved.env.ELECTRON_RUN_AS_NODE, '1');
			assert.equal(resolved.shell, undefined);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	}
});
