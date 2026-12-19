import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
	isCompanionMcpServerRunning,
	normalizeCompanionMcpServer,
	stoppedCompanionMcpServer,
	toAcpHttpMcpServer,
} from '../src/core/types/companion-mcp.ts';
import { discoverCompanionMcpServers } from '../src/obsidian/adapters/companion-mcp.ts';

describe('companion MCP discovery helpers', () => {
	it('accepts valid -antidian plugin descriptors on loopback HTTP', () => {
		const res = normalizeCompanionMcpServer(
			'excalidraw-mcp-antidian',
			'Excalidraw MCP',
			{
				name: 'excalidraw',
				url: 'http://127.0.0.1:27129/mcp',
				headers: [{ name: 'Authorization', value: 'Bearer secret' }],
				description: 'Control Excalidraw drawings.',
				version: '0.1.0',
			},
			new Set(['antidian-vault']),
		);

		assert.deepEqual(res, {
			pluginId: 'excalidraw-mcp-antidian',
			pluginName: 'Excalidraw MCP',
			serverName: 'excalidraw',
			url: 'http://127.0.0.1:27129/mcp',
			headers: [{ name: 'Authorization', value: 'Bearer secret' }],
			description: 'Control Excalidraw drawings.',
			version: '0.1.0',
		});

		assert.ok(res);
		assert.deepEqual(toAcpHttpMcpServer(res), {
			type: 'http',
			name: 'excalidraw',
			url: 'http://127.0.0.1:27129/mcp',
			headers: [{ name: 'Authorization', value: 'Bearer secret' }],
		});
	});

	it('accepts localhost URLs without headers', () => {
		const res = normalizeCompanionMcpServer('canvas-antidian', 'Canvas Companion', {
			name: 'canvas_tools',
			url: 'http://localhost:31000/mcp',
		});
		assert.ok(res);
		assert.deepEqual(toAcpHttpMcpServer(res), {
			type: 'http',
			name: 'canvas_tools',
			url: 'http://localhost:31000/mcp',
		});
	});

	it('rejects plugin IDs without -antidian suffix', () => {
		assert.equal(
			normalizeCompanionMcpServer('excalidraw-mcp', 'Excalidraw MCP', {
				name: 'excalidraw',
				url: 'http://127.0.0.1:27129/mcp',
			}),
			null,
		);
	});

	it('rejects non-loopback or non-HTTP URLs', () => {
		for (const url of [
			'https://127.0.0.1:27129/mcp',
			'https://evil.example/mcp',
			'http://192.168.1.10:27129/mcp',
			'http://0.0.0.0:27129/mcp',
			'not-a-url',
		]) {
			assert.equal(
				normalizeCompanionMcpServer('foo-antidian', 'Foo', { name: 'foo', url }),
				null,
			);
		}
	});

	it('rejects reserved or malformed server names and invalid headers', () => {
		assert.equal(
			normalizeCompanionMcpServer(
				'foo-antidian',
				'Foo',
				{ name: 'antidian-vault', url: 'http://127.0.0.1:27129/mcp' },
				new Set(['antidian-vault']),
			),
			null,
		);
		assert.equal(
			normalizeCompanionMcpServer('foo-antidian', 'Foo', {
				name: 'Bad Name!',
				url: 'http://127.0.0.1:27129/mcp',
			}),
			null,
		);
		assert.equal(
			normalizeCompanionMcpServer('foo-antidian', 'Foo', {
				name: 'foo',
				url: 'http://127.0.0.1:27129/mcp',
				headers: [{ name: '', value: 'x' }],
			}),
			null,
		);
	});

	it('accepts stopped descriptors with or without URL and marks them not running', () => {
		const stoppedNoUrl = normalizeCompanionMcpServer('excalidraw-mcp-antidian', 'Excalidraw MCP', {
			name: 'excalidraw',
			status: 'stopped',
			description: 'Control Excalidraw drawings.',
		});
		assert.deepEqual(stoppedNoUrl, {
			pluginId: 'excalidraw-mcp-antidian',
			pluginName: 'Excalidraw MCP',
			serverName: 'excalidraw',
			description: 'Control Excalidraw drawings.',
			status: 'stopped',
		});
		assert.equal(isCompanionMcpServerRunning(stoppedNoUrl), false);

		const stoppedWithUrlAndError = normalizeCompanionMcpServer(
			'excalidraw-mcp-antidian',
			'Excalidraw MCP',
			{
				name: 'excalidraw',
				url: 'http://127.0.0.1:27129/mcp',
				running: false,
				error: 'Port 27129 already in use',
			},
		);
		assert.deepEqual(stoppedWithUrlAndError, {
			pluginId: 'excalidraw-mcp-antidian',
			pluginName: 'Excalidraw MCP',
			serverName: 'excalidraw',
			url: 'http://127.0.0.1:27129/mcp',
			status: 'stopped',
			error: 'Port 27129 already in use',
		});
		assert.equal(isCompanionMcpServerRunning(stoppedWithUrlAndError), false);

		// Non-loopback URL is still rejected even in stopped state
		assert.equal(
			normalizeCompanionMcpServer('foo-antidian', 'Foo', {
				name: 'foo',
				url: 'https://evil.example/mcp',
				status: 'stopped',
			}),
			null,
		);
		// Invalid status or non-boolean running is rejected
		assert.equal(
			normalizeCompanionMcpServer('foo-antidian', 'Foo', {
				name: 'foo',
				url: 'http://127.0.0.1:27129/mcp',
				status: 'unknown',
			}),
			null,
		);
		assert.equal(
			normalizeCompanionMcpServer('foo-antidian', 'Foo', {
				name: 'foo',
				url: 'http://127.0.0.1:27129/mcp',
				running: 'no',
			}),
			null,
		);
	});

	it('builds a stopped entry when getAntidianMcpServer returns null', () => {
		const stopped = stoppedCompanionMcpServer(
			'excalidraw-mcp-antidian',
			'Excalidraw MCP',
			{ version: '0.2.4' },
			new Set(['antidian-vault']),
		);
		assert.deepEqual(stopped, {
			pluginId: 'excalidraw-mcp-antidian',
			pluginName: 'Excalidraw MCP',
			serverName: 'excalidraw-mcp',
			status: 'stopped',
			version: '0.2.4',
		});
		assert.equal(isCompanionMcpServerRunning(stopped), false);
		assert.equal(stoppedCompanionMcpServer('excalidraw-mcp', 'Excalidraw MCP'), null);
	});

	it('discoverCompanionMcpServers surfaces stopped companions alongside running ones', () => {
		const fakeApp = {
			plugins: {
				enabledPlugins: new Set([
					'excalidraw-mcp-antidian',
					'canvas-antidian',
					'stopped-desc-antidian',
				]),
				plugins: {
					'excalidraw-mcp-antidian': {
						manifest: { id: 'excalidraw-mcp-antidian', name: 'Excalidraw MCP', version: '0.2.4' },
						getAntidianMcpServer: () => null,
					},
					'canvas-antidian': {
						manifest: { id: 'canvas-antidian', name: 'Canvas Companion' },
						getAntidianMcpServer: () => ({
							name: 'canvas',
							url: 'http://127.0.0.1:31000/mcp',
						}),
					},
					'stopped-desc-antidian': {
						manifest: { id: 'stopped-desc-antidian', name: 'Stopped Bridge' },
						getAntidianMcpServer: () => ({
							name: 'stopped_bridge',
							status: 'stopped',
							error: 'Bridge stopped by user',
						}),
					},
					'disabled-antidian': {
						manifest: { id: 'disabled-antidian', name: 'Disabled Companion' },
						getAntidianMcpServer: () => ({
							name: 'disabled',
							url: 'http://127.0.0.1:32000/mcp',
						}),
					},
				},
			},
		};
		const discovered = discoverCompanionMcpServers(fakeApp);
		assert.equal(discovered.length, 3);
		assert.deepEqual(
			discovered.map((s) => ({
				pluginId: s.pluginId,
				serverName: s.serverName,
				running: isCompanionMcpServerRunning(s),
				status: s.status,
				error: s.error,
			})),
			[
				{
					pluginId: 'canvas-antidian',
					serverName: 'canvas',
					running: true,
					status: undefined,
					error: undefined,
				},
				{
					pluginId: 'excalidraw-mcp-antidian',
					serverName: 'excalidraw-mcp',
					running: false,
					status: 'stopped',
					error: undefined,
				},
				{
					pluginId: 'stopped-desc-antidian',
					serverName: 'stopped_bridge',
					running: false,
					status: 'stopped',
					error: 'Bridge stopped by user',
				},
			],
		);
	});
	it('discoverCompanionMcpServers reads stopped details from getAntidianMcpServerStatus()', () => {
		const fakeApp = {
			plugins: {
				enabledPlugins: new Set(['excalidraw-mcp-antidian']),
				plugins: {
					'excalidraw-mcp-antidian': {
						manifest: { id: 'excalidraw-mcp-antidian', name: 'Excalidraw MCP' },
						getAntidianMcpServer: () => null,
						getAntidianMcpServerStatus: () => ({
							name: 'excalidraw',
							url: 'http://127.0.0.1:27129/mcp',
							running: false,
							status: 'stopped',
							error: 'EADDRINUSE',
						}),
					},
				},
			},
		};
		const [server] = discoverCompanionMcpServers(fakeApp);
		assert.equal(server.serverName, 'excalidraw');
		assert.equal(server.url, 'http://127.0.0.1:27129/mcp');
		assert.equal(server.status, 'stopped');
		assert.equal(server.error, 'EADDRINUSE');
		assert.equal(isCompanionMcpServerRunning(server), false);
	});

	it('a stopped companion does not take the name of a running one', () => {
		const fakeApp = {
			plugins: {
				enabledPlugins: new Set(['a-stopped-antidian', 'b-running-antidian']),
				plugins: {
					'a-stopped-antidian': {
						manifest: { id: 'a-stopped-antidian', name: 'A Stopped' },
						getAntidianMcpServer: () => ({ name: 'shared', status: 'stopped' }),
					},
					'b-running-antidian': {
						manifest: { id: 'b-running-antidian', name: 'B Running' },
						getAntidianMcpServer: () => ({ name: 'shared', url: 'http://127.0.0.1:31000/mcp' }),
					},
				},
			},
		};
		const running = discoverCompanionMcpServers(fakeApp).filter(isCompanionMcpServerRunning);
		assert.deepEqual(running.map((s) => s.pluginId), ['b-running-antidian']);
	});
});
