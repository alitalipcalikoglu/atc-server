import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { careForDb } from './care.js';
import Database from 'better-sqlite3';
import { createDb, runMigrations } from './index.js';
import { growLog, keepReserve, RESERVE_BYTES } from './reserve.js';

const dir = mkdtempSync(join(tmpdir(), 'reserve-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const num = (db: ReturnType<typeof createDb>, p: string) =>
	Number(db.$client.pragma(p, { simple: true }));

it('keeps written free pages in the file, through the nightly care, and none on a full disk', async () => {
	const file = join(dir, 'panel.db');
	const db = createDb(file);
	db.$client.pragma('auto_vacuum = INCREMENTAL');
	runMigrations(db);
	const free = () => num(db, 'freelist_count') * num(db, 'page_size');
	const full = (() => Promise.resolve({ bavail: 1000, bsize: 4096 })) as never;
	expect(await keepReserve(db, full)).toBe(false);
	expect(free()).toBeLessThan(1024 * 1024);

	expect(await keepReserve(db)).toBe(true);
	expect(free()).toBeGreaterThanOrEqual(RESERVE_BYTES);
	expect(await keepReserve(db)).toBe(false);
	// on the disk, not a hole at the end of the file
	expect(statSync(file).blocks * 512).toBeGreaterThan(RESERVE_BYTES);
	expect(statSync(`${file}-wal`).size).toBeGreaterThan(6 * 1024 * 1024);

	// the care gives back what is free, but not this; it empties the log, which is made again
	await careForDb(db, new Date('2026-12-16T03:30:00Z'), { freeMin: 1, pauseMs: 1 });
	expect(free()).toBeGreaterThanOrEqual(RESERVE_BYTES - 4096);
	expect(await keepReserve(db)).toBe(true);
	expect(statSync(`${file}-wal`).size).toBeGreaterThan(6 * 1024 * 1024);
	expect(free()).toBeGreaterThanOrEqual(RESERVE_BYTES - 4096);
	expect(statSync(file).size).toBeLessThan(3 * RESERVE_BYTES);
	db.$client.close();
	const memory = createDb(':memory:');
	expect(await keepReserve(memory)).toBe(false);
});

it('gives a start its room back from the file beside the database, little by little', async () => {
	const file = join(dir, 'start.db');
	const room = () => statSync(`${file}-room`).size;
	let db = createDb(file);
	runMigrations(db);
	expect(await keepReserve(db)).toBe(true);
	const whole = room();
	expect(statSync(`${file}-room`).blocks * 512).toBeGreaterThanOrEqual(whole);
	// closed: the log is gone, a start takes the room for a new one and makes it
	db.$client.close();
	db = createDb(file);
	expect(whole - room()).toBeGreaterThan(8e6);
	growLog(db);
	expect(statSync(`${file}-wal`).size).toBeGreaterThan(6 * 1024 * 1024);
	const left = room();
	// the log is there: only the index of it takes a little
	createDb(file).$client.close();
	expect(left - room()).toBe(256 * 1024);
	expect(await keepReserve(db)).toBe(true);
	expect(room()).toBe(whole);
	expect(await keepReserve(db)).toBe(false);
	db.$client.close();
	// a database without that file opens as ever
	createDb(join(dir, 'bare.db')).$client.close();
});

// review: a delete that failed left the connection open, and with it the log could not be folded back
it('closes its connection when the disk or the database refuses', async () => {
	const file = join(dir, 'refuses.db');
	const db = createDb(file);
	runMigrations(db);
	db.$client.exec(
		"create trigger no_delete before delete on disk_reserve begin select raise(abort, 'refused'); end"
	);
	await expect(keepReserve(db)).rejects.toThrow('refused');
	await expect(keepReserve(db)).rejects.toThrow('refused');
	db.$client.exec('drop trigger no_delete');
	expect(await keepReserve(db)).toBe(true);
	expect(db.$client.prepare('select count(*) as n from disk_reserve').get()).toEqual({ n: 0 });
	// only the last connection to go takes the log with it: the other one is closed by now
	db.$client.close();
	expect(existsSync(`${file}-wal`)).toBe(false);
});

// audit 2026-12-23: after every start of the panel the short file was filled on a thread with a
// database connection of its own, which left memory behind in the process each time
it('fills the file beside the database without a thread when only that is short', async () => {
	const { fillRoom } = await import('./reserve.js');
	const own = mkdtempSync(join(tmpdir(), 'atc-room-'));
	try {
		const room = join(own, 'room');
		writeFileSync(room, Buffer.alloc(1000, 1));
		expect(await fillRoom(room, 10_000, 4096)).toBe(true);
		const bytes = readFileSync(room);
		expect(bytes.length).toBeGreaterThanOrEqual(10_000);
		// written, not a hole
		expect(bytes.subarray(0, 10_000).every((b) => b === 1)).toBe(true);
		expect(await fillRoom(room, 10_000, 4096)).toBe(false);
	} finally {
		rmSync(own, { recursive: true, force: true });
	}
});

it('makes a reserve that fell a little below its limit whole again, not just up to the limit', async () => {
	const db = createDb(join(dir, 'low.db'));
	runMigrations(db);
	const free = () => num(db, 'freelist_count') * num(db, 'page_size');
	expect(await keepReserve(db)).toBe(true);
	db.$client.exec('create table used (x blob)');
	while (free() >= 8 * 1024 * 1024) db.$client.exec('insert into used values (randomblob(65536))');
	expect(await keepReserve(db)).toBe(true);
	expect(free()).toBeGreaterThanOrEqual(RESERVE_BYTES - 4096);
	db.$client.close();
});

it('lets nobody write between the reading and the writing of a transaction', () => {
	const file = join(dir, 'turns.db');
	const db = createDb(file);
	db.$client.exec('create table t (x integer)');
	const other = new Database(file, { timeout: 0 });
	const write = () => other.exec('insert into t values (1)');
	db.transaction((tx) => {
		tx.all('select * from t');
		// let in here, it would have the next line refused at once: "database is locked"
		expect(write).toThrow('database is locked');
		tx.run('insert into t values (2)');
	});
	write();
	expect(db.all('select x from t')).toHaveLength(2);
	other.close();
	db.$client.close();
});
