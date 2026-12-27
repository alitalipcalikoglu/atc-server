// What a power cut leaves of the panel database. Ending the process proves nothing: what it wrote is
// still in the kernel's memory and reaches the disk later. Here the database lies on a disk of its
// own (a file behind a device-mapper device) that stops taking writes from one moment to the next;
// it is mounted again afterwards, as after a restart.
import { execFileSync } from 'node:child_process';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	truncateSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { onDisk } from '#lib/server/db/durable.js';
import { createDb, MIGRATIONS_FOLDER, runMigrations } from '#lib/server/db/index.js';
import { getSetting, setSetting } from '#lib/server/settings.js';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import Database from 'better-sqlite3';
import { changeKey } from '../scripts/lib/rekey-core.mjs';
import { parseEnvFile } from '../scripts/lib/env.mjs';
import type { AgentLike } from '#lib/server/agent/client.js';
import { wholeOnDisk } from '#lib/server/backup/restore-context.js';
import {
	endInterruptedRestore,
	forgetRunningRestore,
	restoreJournal,
	takeBack
} from '#lib/server/backup/restore-journal.js';
import { Undo } from '#lib/server/backup/undo.js';
import { attemptPassword } from '#lib/server/auth/login.js';
import { createSession, validateSession } from '#lib/server/auth/sessions.js';
import { audit } from '#lib/server/platform/audit.js';
import { growLog, keepReserve } from '#lib/server/db/reserve.js';
import { careForDb } from '#lib/server/db/care.js';
import { user } from '#lib/server/db/schema.js';
import { hashPassword } from '#lib/server/security/password.js';
import { checkoutAgent } from './lib.js';

const MB = 1024 * 1024;
const SIZE = 256 * MB;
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
	quiet('umount', ['-l', mountPoint]);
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

// regression: the journal of a restore was tried with a panel that ended, not with a disk that did. The
// same steps a restore takes for a folder, on the disk that goes away, by the agent's own code
describe('a restore in place on a failing disk', () => {
	let agent: AgentLike;
	let n = 0;
	let dir = '';
	let path = '';
	let db: ReturnType<typeof createDb>;
	afterAll(() => {
		// an open file would hold the disk
		try {
			db.$client.close();
		} catch {
			/* closed */
		}
	});
	const value = () => readFileSync(`${dir}/data/v`, 'utf8');
	/** The folder as a site has it, the copy of the backup beside it, and an empty database. */
	const prepare = async () => {
		agent ??= await checkoutAgent();
		dir = join(mountPoint, `restore-${++n}`);
		path = join(dir, 'panel.db');
		mkdirSync(`${dir}/data`, { recursive: true });
		mkdirSync(`${dir}/backup`);
		writeFileSync(`${dir}/data/v`, 'old');
		writeFileSync(`${dir}/backup/v`, 'restored'.repeat(1000));
		db = createDb(path);
		runMigrations(db, MIGRATIONS_FOLDER);
		await onDisk(db);
		run('sync', []);
	};
	const call: AgentLike['call'] = (...args) => agent.call(...args);
	const steps = (undo: Undo) => [
		() => undo.add('copy', { op: 'remove', path: `${dir}/fresh` }),
		() => call('fs.transfer', { from: `${dir}/backup`, to: `${dir}/fresh`, move: false }),
		() => undo.add('aside', { op: 'rename', from: `${dir}/aside`, to: `${dir}/data` }),
		() => call('fs.rename', { from: `${dir}/data`, to: `${dir}/aside`, overwrite: false }),
		() => undo.add('data', { op: 'remove', path: `${dir}/data`, keepWhile: [] }),
		() => call('fs.rename', { from: `${dir}/fresh`, to: `${dir}/data`, overwrite: false })
	];
	const begin = () => {
		const journal = restoreJournal('test', db, () => new Date());
		const undo = new Undo(journal, (step, done) =>
			takeBack(step, agent, db, () => undefined, undefined, done)
		);
		return { journal, undo };
	};
	const cut = () => {
		become('error');
		try {
			db.$client.close();
		} catch {
			/* no disk */
		}
		run('umount', [mountPoint]);
		become('linear');
		mount();
		db = createDb(path);
		forgetRunningRestore();
	};

	it('is taken back whole wherever the power goes', async () => {
		for (let at = 0; at <= 6; at++) {
			await prepare();
			const { undo } = begin();
			for (const step of steps(undo).slice(0, at)) await step();
			cut();
			const r = await endInterruptedRestore({ db, agent });
			expect(r?.failed ?? [], `cut after step ${at}`).toEqual([]);
			expect(value(), `cut after step ${at}`).toBe('old');
			for (const left of ['aside', 'fresh']) expect(existsSync(`${dir}/${left}`)).toBe(false);
			expect(getSetting('restore_journal', db)).toBeUndefined();
			db.$client.close();
		}
	}, 300_000);

	it('keeps what it put in place once it said so', async () => {
		await prepare();
		const { journal, undo } = begin();
		for (const step of steps(undo)) await step();
		await wholeOnDisk({ a: agent, undo });
		await journal.end();
		await call('fs.delete', { paths: [`${dir}/aside`], recursive: true });
		cut();
		expect(await endInterruptedRestore({ db, agent })).toBeNull();
		expect(value()).toBe('restored'.repeat(1000));
		db.$client.close();
	}, 120_000);

	// regression: a disk that answered with an error was taken for "nothing to write"
	it('is not called written when the disk refuses, and is taken back afterwards', async () => {
		await prepare();
		const { undo } = begin();
		for (const step of steps(undo)) await step();
		become('error');
		await expect(wholeOnDisk({ a: agent, undo })).rejects.toThrow();
		cut();
		expect((await endInterruptedRestore({ db, agent }))?.failed).toEqual([]);
		expect(value()).toBe('old');
		db.$client.close();
	}, 120_000);

	it('changes nothing when the step cannot be written: the disk is full, or refuses', async () => {
		await prepare();
		const first = begin().undo;
		const filler = join(mountPoint, 'filler');
		// until nothing more goes in: big pieces, then the last blocks
		quiet('dd', ['if=/dev/zero', `of=${filler}`, 'bs=1M']);
		quiet('dd', ['if=/dev/zero', `of=${filler}2`, 'bs=4k']);
		run('sync', ['-f', mountPoint]);
		// longer than what is left: the write-ahead log has to grow
		const long = 'x'.repeat(2 * 1024 * 1024);
		await expect(
			(async () => first.add(long, { op: 'rename', from: `${dir}/aside`, to: `${dir}/data` }))()
		).rejects.toThrow(/full/);
		expect(value()).toBe('old');
		rmSync(filler);
		rmSync(`${filler}2`);
		expect(db.$client.pragma('integrity_check', { simple: true })).toBe('ok');
		forgetRunningRestore();
		// room again: the next one works from start to end
		const { undo } = begin();
		for (const step of steps(undo)) await step();
		expect(await undo.rollback(() => undefined)).toEqual([]);
		expect(value()).toBe('old');

		const { undo: refused } = begin();
		become('error');
		await expect(
			(async () =>
				refused.add('aside', { op: 'rename', from: `${dir}/aside`, to: `${dir}/data` }))()
		).rejects.toThrow();
		cut();
		expect(value()).toBe('old');
		expect((await endInterruptedRestore({ db, agent }))?.failed ?? []).toEqual([]);
		expect(value()).toBe('old');
		db.$client.close();
	}, 120_000);
});

// a full disk kept the panel from writing anything down for half an hour: the sign-in that would have
// let somebody free space included
describe('the panel on a full disk', () => {
	const fill = () => {
		quiet('dd', ['if=/dev/zero', `of=${mountPoint}/filler`, 'bs=1M']);
		quiet('dd', ['if=/dev/zero', `of=${mountPoint}/filler2`, 'bs=4k']);
		run('sync', ['-f', mountPoint]);
	};
	const empty = () => {
		for (const f of ['filler', 'filler2']) rmSync(`${mountPoint}/${f}`, { force: true });
		// what is removed is free once the file system has written that down
		run('sync', ['-f', mountPoint]);
	};
	/** What a sign-in and an hour of cleaning up write; the number of writes that went through. */
	const work = async (db: ReturnType<typeof createDb>, times = 200) => {
		let written = 0;
		for (let i = 0; i < times; i++) {
			expect((await attemptPassword('admin', PASSWORD, `203.0.113.${i}`, db)).ok).toBe(true);
			const { token } = createSession(1, { userAgent: 'x'.repeat(300) }, db);
			expect(validateSession(token, db)).not.toBeNull();
			audit('admin', 'backups.snapshots.delete', 'x'.repeat(200), { i }, undefined, db);
			setSetting('server_note', `${i % 10}`.repeat(500), db);
			written++;
		}
		return written;
	};
	const PASSWORD = 'correct horse battery';
	const open = async (name: string) => {
		const db = createDb(join(mountPoint, name));
		runMigrations(db, MIGRATIONS_FOLDER);
		const at = new Date().toISOString();
		db.insert(user)
			.values({
				username: 'admin',
				passwordHash: await hashPassword(PASSWORD),
				createdAt: at,
				updatedAt: at
			})
			.run();
		return db;
	};
	// each begins with room, and leaves it
	afterEach(empty);

	it('signs in and writes down what is done, from the room its database keeps', async () => {
		// without the reserve it does not: the proof that the disk is full
		const bare = await open('bare.db');
		try {
			fill();
			await expect(work(bare)).rejects.toThrow(/full/);
		} finally {
			bare.$client.close();
			empty();
		}

		const db = await open('kept.db');
		// 256 MB of disk here: the rule that spares a nearly full one is not what is tried
		const roomy = (() => Promise.resolve({ bavail: 1e6, bsize: 4096 })) as never;
		expect(await keepReserve(db, roomy)).toBe(true);
		try {
			fill();
			expect(await work(db)).toBe(200);
			expect(db.$client.pragma('integrity_check', { simple: true })).toBe('ok');
		} finally {
			db.$client.close();
		}
	}, 120_000);

	// regression: only a panel that kept running was tried. One that started again did not even open its
	// database: the index of the log is made anew, and there was no room for it
	it('starts again on a full disk: stopped, cut off by the power, and after the nightly care', async () => {
		const roomy = (() => Promise.resolve({ bavail: 1e6, bsize: 4096 })) as never;
		const path = join(mountPoint, 'again.db');
		const size = (s: string) => (existsSync(path + s) ? statSync(path + s).size : 0);
		let db = await open('again.db');
		const start = () => {
			db = createDb(path);
			growLog(db);
			// whoever fills the disk is still at it
			fill();
		};
		expect(await keepReserve(db, roomy)).toBe(true);
		try {
			fill();
			expect(await work(db, 10)).toBe(10);

			// stopped and started: the last one to close takes the log away
			db.$client.close();
			expect(size('-wal')).toBe(0);
			fill();
			start();
			expect(size('-wal')).toBeGreaterThan(6 * MB);
			expect(await work(db, 10)).toBe(10);

			// the night on a full disk: the log is folded back, but keeps its place
			await careForDb(db, new Date('2026-12-20T03:30:00'), { pauseMs: 1 });
			fill();
			expect(size('-wal')).toBeGreaterThan(6 * MB);
			db.$client.pragma('wal_checkpoint(RESTART)');
			expect(await work(db, 10)).toBe(10);

			// the power goes, more than once
			for (let i = 0; i < 3; i++) {
				await onDisk(db);
				become('error');
				try {
					db.$client.close();
				} catch {
					/* no disk */
				}
				run('umount', [mountPoint]);
				become('linear');
				mount();
				fill();
				start();
				expect(db.$client.pragma('integrity_check', { simple: true })).toBe('ok');
				expect(await work(db, 10)).toBe(10);
			}

			// room again: what the starts took is put back for the next time
			empty();
			const before = size('-room');
			expect(await keepReserve(db, roomy)).toBe(true);
			expect(size('-room')).toBeGreaterThan(before);
		} finally {
			db.$client.close();
			empty();
		}
	}, 300_000);
});
