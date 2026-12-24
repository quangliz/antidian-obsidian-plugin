import './ts-resolve.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
	attachmentLabel,
	attachmentType,
	mediaMimeForName,
	parseClipboardFilePaths,
	parseFileUriList,
	parseGnomeCopiedFiles,
} from '../src/obsidian/views/attachments.ts';
import { describeAttachments } from '../src/core/files.ts';

test('mediaMimeForName maps media extensions and ignores others', () => {
	assert.equal(mediaMimeForName('/home/u/Shot.PNG'), 'image/png');
	assert.equal(mediaMimeForName('clip.mkv'), 'video/x-matroska');
	assert.equal(mediaMimeForName('song.flac'), 'audio/flac');
	assert.equal(mediaMimeForName('notes.md'), undefined);
	assert.equal(mediaMimeForName('noext'), undefined);
});

test('attachmentType goes by extension first, then by the reported type', () => {
	assert.deepEqual(attachmentType('Paper.PDF'), { type: 'pdf', mimeType: 'application/pdf' });
	assert.deepEqual(attachmentType('clip.mov', 'video/quicktime'), { type: 'video', mimeType: 'video/mp4' });
	assert.deepEqual(attachmentType('memo.m4a', 'audio/x-m4a'), { type: 'audio', mimeType: 'audio/mp4' });
	assert.deepEqual(attachmentType('', 'image/png'), { type: 'image', mimeType: 'image/png' });
	assert.equal(attachmentType('data.zip', 'application/zip'), undefined);
	assert.equal(attachmentType('noext'), undefined);
});

test('attachmentLabel names a file, or says what it is', () => {
	assert.equal(attachmentLabel({ type: 'pdf', name: 'Paper.pdf' }).text, 'Paper.pdf');
	assert.equal(attachmentLabel({ type: 'pdf' }).text, 'PDF');
	assert.equal(attachmentLabel({ type: 'audio' }).text, 'Audio');
});

test('describeAttachments gives the model names and vault paths', () => {
	assert.equal(describeAttachments(), undefined);
	assert.equal(describeAttachments([{ type: 'image' }]), undefined);
	assert.equal(
		describeAttachments([{ type: 'image' }, { type: 'pdf', name: 'a.pdf', vaultPath: 'Papers/a.pdf' }, { type: 'audio', name: 'b.mp3' }]),
		'Files attached to this message, in order:\n1. image: unnamed\n2. pdf: a.pdf (in the vault: Papers/a.pdf)\n3. audio: b.mp3',
	);
});

test('parseFileUriList only accepts clipboard text made of file:// URIs', () => {
	assert.deepEqual(
		parseFileUriList('file:///home/u/My%20Pics/a.png\r\nfile:///home/u/b.mp4\n'),
		['/home/u/My Pics/a.png', '/home/u/b.mp4'],
	);
	assert.deepEqual(parseFileUriList('# comment\nfile:///C:/x/y.jpg'), ['C:/x/y.jpg']);
	// Ordinary text, or a URI mixed with text, pastes as text.
	assert.deepEqual(parseFileUriList('hello'), []);
	assert.deepEqual(parseFileUriList('see file:///a.png'), []);
	assert.deepEqual(parseFileUriList('file:///a.png\nhttps://x.y'), []);
	assert.deepEqual(parseFileUriList(''), []);
});

test('parseClipboardFilePaths accepts plain absolute media paths (Nautilus text/plain)', () => {
	assert.deepEqual(
		parseClipboardFilePaths('/home/u/Pictures/Screenshots/Screenshot 2026-11-24 21-42-26.png'),
		['/home/u/Pictures/Screenshots/Screenshot 2026-11-24 21-42-26.png'],
	);
	assert.deepEqual(parseClipboardFilePaths('/a/b.png\n/c/d.mp4'), ['/a/b.png', '/c/d.mp4']);
	assert.deepEqual(parseClipboardFilePaths('C:\\Users\\me\\shot.jpg'), ['C:\\Users\\me\\shot.jpg']);
	assert.deepEqual(parseClipboardFilePaths('file:///x/y.png'), ['/x/y.png']);
	// Non-media paths, relative paths and prose stay text.
	assert.deepEqual(parseClipboardFilePaths('/etc/hosts'), []);
	assert.deepEqual(parseClipboardFilePaths('images/a.png'), []);
	assert.deepEqual(parseClipboardFilePaths('look at /a/b.png'), []);
	assert.deepEqual(parseClipboardFilePaths('/a/b.png\nnotes'), []);
});

test('parseGnomeCopiedFiles reads Nautilus copy/cut payloads', () => {
	assert.deepEqual(
		parseGnomeCopiedFiles('copy\nfile:///home/u/Pictures/Screenshots/Screenshot%202026-11-24%2021-42-26.png'),
		['/home/u/Pictures/Screenshots/Screenshot 2026-11-24 21-42-26.png'],
	);
	assert.deepEqual(parseGnomeCopiedFiles('cut\nfile:///a.png\nfile:///b.jpg'), ['/a.png', '/b.jpg']);
	assert.deepEqual(parseGnomeCopiedFiles('hello'), []);
});
