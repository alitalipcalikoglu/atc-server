// What a power cut leaves of the panel database. Ending the process proves nothing: what it wrote is
// still in the kernel's memory and reaches the disk later. Here the database lies on a disk of its
// own (a file behind a device-mapper device) that stops taking writes from one moment to the next;
// it is mounted again afterwards, as after a restart.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { onDisk } from '#lib/server/db/durable.js';
import { createDb, MIGRATIONS_FOLDER, runMigrations } from '#lib/server/db/index.js';
import { getSetting, setSetting } from '#lib/server/settings.js';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import Database from 'better-sqlite3';
import { changeKey } from '../scripts/lib/rekey-core.mjs';
import { parseEnvFile } from '../scripts/lib/env.mjs';

const SIZE = 128 * 1024 * 1024;
const SECTORS = SIZE / 512;
const NAME = `atc-power-cut-${process.pid}`;
const DEVICE = `/dev/mapper/${NAME}`;
const base = mkdtempSync(join(tmpdir(), 'atc-power-cut-'));
const mountPoint = join(base, 'disk');
let loop = '';

const run = (cmd: string, args: string[], input?: string) =>
	execFileSync(cmd, args, { encoding: 'utf8', ...(input === undefined ? {} : { input }) }).trim();
const quiet = (cmd: string, args: string[]) => {
	try {
		run(cmd, args);
	} catch {
		/* not there */
	}
};
const table = (kind: 'linear' | 'error') =>
	kind === 'linear' ? `0 ${SECTORS} linear ${loop} 0` : `0 ${SECTORS} error`;
const become = (kind: 'linear' | 'error') => {
	// nothing that waits in memory may slip through first
	run('dmsetup', ['suspend', '--nolockfs', '--noflush', NAME]);
	run('dmsetup', ['load', NAME], table(kind));
	run('dmsetup', ['resume', NAME]);
};
// no journal commit of the file system's own in between: only what is asked for reaches the disk
const mount = () => run('mount', ['-o', 'commit=300', DEVICE, mountPoint]);

beforeAll(() => {
	const image = join(base, 'image');
	writeFileSync(image, '');
	truncateSync(image, SIZE);
	mkdirSync(mountPoint);
	loop = run('losetup', ['--find', '--show', image]);
	run('dmsetup', ['create', NAME], table('linear'));
	run('mkfs.ext4', ['-q', DEVICE]);
	mount();
});
afterAll(() => {
	quiet('umount', [mountPoint]);
	quiet('dmsetup', ['remove', '--force', NAME]);
	quiet('losetup', ['--detach', loop]);
	rmSync(base, { recursive: true, force: true });
});

it('keeps what was confirmed, and stays whole, when the power goes', async () => {
	const path = join(mountPoint, 'panel.db');
	const db = createDb(path);
	runMigrations(db, MIGRATIONS_FOLDER);
	for (let i = 0; i <= 20; i++) setSetting('app_name', `confirmed ${i}`, db);
	await onDisk(db);
	// written but never confirmed to anybody
	setSetting('server_note', 'not confirmed', db);

	become('error');
	try {
		db.$client.close();
	} catch {
		/* its last writes have no disk any more */
	}
	run('umount', [mountPoint]);
	become('linear');
	mount();

	const after = createDb(path);
	expect(after.$client.pragma('integrity_check', { simple: true })).toBe('ok');
	expect(getSetting('app_name', after)).toBe('confirmed 20');
	// the proof that the cut was one: without asking for the disk the write is gone
	expect(getSetting('server_note', after)).toBeUndefined();
	after.$client.close();
}, 120_000);

// regression: the new key's file was synced but not its name in the folder; a cut after the database
// took the new key left no file holding it
it('a key change cut by the power is finished by the next run', () => {
	const path = join(mountPoint, 'rekey.db');
	const env = join(mountPoint, 'panel.env');
	const old = Buffer.alloc(32, 1).toString('base64');
	const made = createDb(path);
	runMigrations(made, MIGRATIONS_FOLDER);
	made.$client.close();
	writeFileSync(env, `PORT=3900\nAPP_KEY=${old}\n`, { mode: 0o640 });
	let raw = new Database(path);
	raw
		.prepare('insert into setting (key, value, updated_at) values (?, ?, ?)')
		.run('plain', JSON.stringify(encryptSecret('s3cret', old)), new Date().toISOString());
	raw.pragma('wal_checkpoint(TRUNCATE)');
	run('sync', []);
	expect(() =>
		changeKey(raw, env, {
			beforeSwitch: () => {
				become('error');
				throw new Error('power cut');
			}
		})
	).toThrow('power cut');
	try {
		raw.close();
	} catch {
		/* no disk */
	}
	run('umount', [mountPoint]);
	become('linear');
	mount();

	raw = new Database(path);
	changeKey(raw, env);
	const key = parseEnvFile(readFileSync(env, 'utf8')).APP_KEY!;
	expect(key).not.toBe(old);
	const value = (
		raw.prepare("select value from setting where key = 'plain'").get() as { value: string }
	).value;
	expect(decryptSecret(JSON.parse(value) as string, key)).toBe('s3cret');
	raw.close();
}, 120_000);
