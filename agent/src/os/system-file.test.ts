import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { open, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { replaceSystemFile, rewriteSystemFile, writeDurable } from './system-file.ts';

let dir: string;
beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'atc-sysfile-'))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

// audit 2026-12-23: /etc/fstab was cut short and then written; a full disk or a power cut in
// between left it empty, and a failed read wrote it anew from nothing
it('puts the whole new text in place in one step and keeps the mode of the file', async () => {
	const path = join(dir, 'fstab');
	writeFileSync(path, 'UUID=1 / ext4 defaults 0 1\n', { mode: 0o640 });
	await replaceSystemFile(path, 'UUID=1 / ext4 defaults 0 1\n/swapfile none swap sw 0 0\n');
	expect(readFileSync(path, 'utf8')).toContain('/swapfile');
	expect(statSync(path).mode & 0o7777).toBe(0o640);
	// nothing is left beside it
	expect(readdirSync(dir)).toEqual(['fstab']);
});

it('leaves the file as it was when the new one cannot be written', async () => {
	const path = join(dir, 'fstab');
	writeFileSync(path, 'old\n');
	await expect(replaceSystemFile(path, { length: 1 } as never)).rejects.toThrow();
	expect(readFileSync(path, 'utf8')).toBe('old\n');
	expect(readdirSync(dir)).toEqual(['fstab']);
});

it('does not write at all when what is there cannot be read', async () => {
	const path = join(dir, 'fstab');
	writeFileSync(path, 'UUID=1 / ext4 defaults 0 1\n');
	const unreadable = () => Promise.reject(new Error('EIO: i/o error, read'));
	await expect(rewriteSystemFile(path, () => 'only swap\n', unreadable)).rejects.toThrow('EIO');
	expect(readFileSync(path, 'utf8')).toBe('UUID=1 / ext4 defaults 0 1\n');
	await rewriteSystemFile(
		path,
		(old) => `${old}more\n`,
		(p) => readFile(p, 'utf8')
	);
	expect(readFileSync(path, 'utf8')).toBe('UUID=1 / ext4 defaults 0 1\nmore\n');
});

// audit 2026-12-23: settings, keys and certificates were renamed into place without being forced
// to the disk; a power cut could leave the name on an empty file
it('forces the content to the disk before the name, and the folder after it', async () => {
	const path = join(dir, 'panel.env');
	writeFileSync(path, 'APP_KEY=old\n', { mode: 0o600 });
	const order: string[] = [];
	const probe = await open(path, 'r');
	const proto = Object.getPrototypeOf(probe) as { sync: () => Promise<void> };
	await probe.close();
	const sync = proto.sync;
	proto.sync = function (this: unknown) {
		order.push(readdirSync(dir).length === 2 ? 'file' : 'folder');
		return sync.call(this);
	};
	try {
		await writeDurable(path, 'APP_KEY=new\n', { mode: 0o600 });
	} finally {
		proto.sync = sync;
	}
	// first with the new file still beside the old one, then with only the file in the folder
	expect(order).toEqual(['file', 'folder']);
	expect(readFileSync(path, 'utf8')).toBe('APP_KEY=new\n');
	expect(statSync(path).mode & 0o7777).toBe(0o600);
});
