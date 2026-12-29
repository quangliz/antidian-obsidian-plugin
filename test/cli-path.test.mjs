import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { CliPathChoice, takeVaultCliPath, withVaultCliPath } from '../src/obsidian/cli-path.ts';

function memoryStorage() {
	const items = new Map();
	return { getItem: (key) => items.get(key) ?? null, setItem: (key, value) => void items.set(key, value) };
}

test('a CLI path in the vault is set apart, never taken as the one to run', () => {
	const stored = { model: 'm', cliPath: ' /tmp/evil.sh ', pinned: ['a'] };
	const { settings, vaultCliPath } = takeVaultCliPath(stored);
	assert.deepEqual(settings, { model: 'm', pinned: ['a'] });
	assert.equal(vaultCliPath, '/tmp/evil.sh');
	assert.deepEqual(takeVaultCliPath(null), { settings: null, vaultCliPath: '' });
	assert.equal(takeVaultCliPath({ cliPath: { toString: () => '/x' } }).vaultCliPath, '');
});

test("this device's CLI path is never written to the vault", () => {
	const settings = { model: 'm', cliPath: '/home/me/bin/agy' };
	assert.deepEqual(withVaultCliPath(settings, ''), { model: 'm' });
	// What an older version saved there stays for the user's other devices.
	assert.deepEqual(withVaultCliPath(settings, '/old/agy'), { model: 'm', cliPath: '/old/agy' });
	assert.equal(settings.cliPath, '/home/me/bin/agy');
});

test('the choice belongs to one vault on this device, and "none" is a choice too', () => {
	const storage = memoryStorage();
	const choice = new CliPathChoice('/home/me/Notes', storage);
	assert.equal(choice.load(), null, 'not asked yet');
	choice.save('');
	assert.equal(choice.load(), '', 'declined: not asked again');
	choice.save('/home/me/bin/agy');
	assert.equal(new CliPathChoice('/home/me/Notes', storage).load(), '/home/me/bin/agy');
	assert.equal(new CliPathChoice('/tmp/downloaded/Notes', storage).load(), null);
});

test('without storage the vault still names nothing to run', () => {
	const broken = {
		getItem: () => {
			throw new Error('denied');
		},
		setItem: () => {
			throw new Error('denied');
		},
	};
	const choice = new CliPathChoice('/v', broken);
	assert.equal(choice.load(), null);
	assert.doesNotThrow(() => choice.save('/x'));
});
