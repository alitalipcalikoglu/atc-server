import { mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('#lib/server/notify/events.js', () => ({ fire: vi.fn(), resolve: vi.fn() }));

import Database from 'better-sqlite3';
import { createDb, runMigrations } from './index.js';
import { keepReserve } from './reserve.js';
import { auditLog } from './schema.js';
import {
	BUSY_NIGHTS,
	careForDb,
	copyAside,
	quickCheckAside,
	turnOnIncrementalVacuum
} from './care.js';
import { fire, resolve } from '#lib/server/notify/events.js';

const pragma = (db: ReturnType<typeof createDb>, p: string) =>
	Number(db.$client.pragma(p, { simple: true }));

describe('database care', () => {
	it('turns on incremental vacuum, hands free pages back and checks the file on Sundays', async () => {
		const db = createDb(join(mkdtempSync(join(tmpdir(), 'atc-care-')), 'panel.db'));
		runMigrations(db);
		const rows = Array.from({ length: 4_000 }, (_, i) => ({
			at: new Date(i * 1000).toISOString(),
			actor: 'x'.repeat(200),
			action: 'a.b'
		}));
		for (let i = 0; i < rows.length; i += 500)
			db.insert(auditLog)
				.values(rows.slice(i, i + 500))
				.run();
		// the panel's start converts the file once; a second start leaves it alone
		expect(turnOnIncrementalVacuum(db)).toBeGreaterThanOrEqual(0);
		expect(pragma(db, 'auto_vacuum')).toBe(2);
		expect(turnOnIncrementalVacuum(db)).toBeNull();
		// a weekday: no check
		const first = await careForDb(db, new Date('2026-12-16T03:30:00Z'));
		expect(first.check).toBeNull();
		expect(first.ms.check).toBeNull();
		// a big prune leaves free pages: they go back to the disk
		db.delete(auditLog).run();
		expect(pragma(db, 'freelist_count')).toBeGreaterThan(100);
		const before = pragma(db, 'page_count');
		// a small file in the test: the share counts, not the usual minimum
		const sunday = await careForDb(db, new Date('2026-12-20T03:30:00Z'), {
			freeMin: 10,
			reserve: 0
		});
		expect(sunday.freed).toBeGreaterThan(0);
		// every step is timed; the check ran on its own thread against the file
		expect(sunday.ms.vacuumStepMax).toBeGreaterThan(0);
		expect(sunday.ms.check).toBeGreaterThanOrEqual(0);
		expect(pragma(db, 'page_count')).toBeLessThan(before);
		expect(sunday.check).toBe('ok');
		expect(resolve).toHaveBeenCalled();
		expect(fire).not.toHaveBeenCalled();
	});

	// a large file's check held the panel's event loop for its whole length
	it('runs the integrity check on a thread of its own while the panel goes on', async () => {
		const file = join(mkdtempSync(join(tmpdir(), 'atc-care-')), 'panel.db');
		const db = createDb(file);
		runMigrations(db);
		let ticks = 0;
		const timer = setInterval(() => ticks++, 0);
		const rows = await quickCheckAside(file);
		clearInterval(timer);
		expect(rows).toEqual(['ok']);
		expect(ticks).toBeGreaterThan(0);
	});

	// the copy for a backup went through the panel's connection: its page cache took the whole file,
	// 26 MB with the reserve in it, and never gave it back
	it('copies the file without its free pages and keeps none of it in memory', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'atc-care-'));
		const db = createDb(join(dir, 'panel.db'));
		runMigrations(db);
		turnOnIncrementalVacuum(db);
		db.insert(auditLog).values({ at: '', actor: 'x', action: 'a' }).run();
		await keepReserve(db);
		expect(statSync(join(dir, 'panel.db')).size).toBeGreaterThan(12e6);
		const target = join(dir, "it's a copy.db");
		// what the panel's own connection holds: nothing is read through it
		const through = vi.spyOn(db.$client, 'backup');
		await copyAside(db, target);
		expect(through).not.toHaveBeenCalled();
		expect(statSync(target).size).toBeLessThan(3e6);
		const copy = new Database(target, { readonly: true });
		expect(copy.pragma('quick_check', { simple: true })).toBe('ok');
		expect(copy.pragma('auto_vacuum', { simple: true })).toBe(2);
		expect(copy.prepare('select count(*) from audit_log').pluck().get()).toBe(1);
		copy.close();
		await expect(copyAside(db, target)).rejects.toThrow();
		db.$client.close();
	});

	// regression: rows whose owner is gone were never looked for
	it('tells once a week of rows that point at a row that is not there', async () => {
		const file = join(mkdtempSync(join(tmpdir(), 'atc-care-')), 'panel.db');
		const db = createDb(file);
		runMigrations(db);
		const sunday = () => careForDb(db, new Date('2026-12-20T03:30:00Z'), { pauseMs: 1 });
		const told = () => vi.mocked(fire).mock.calls.filter((c) => c[1] === 'links');
		vi.mocked(fire).mockClear();
		await sunday();
		expect(told()).toEqual([]);
		db.$client.pragma('foreign_keys = OFF');
		db.$client.exec("insert into job_line (job_id, seq, line) values ('gone', 0, 'x')");
		db.$client.pragma('foreign_keys = ON');
		await sunday();
		expect(told()).toHaveLength(1);
		expect(told()[0]?.[2].data).toEqual({ tables: ['job_line (1)'] });
	});

	// the log was folded back on the panel's own thread, and a "busy" answer went unread
	it('empties the write-ahead log beside the panel, which keeps writing meanwhile', async () => {
		const file = join(mkdtempSync(join(tmpdir(), 'atc-care-')), 'panel.db');
		const db = createDb(file);
		runMigrations(db);
		const write = (n: number) =>
			db
				.insert(auditLog)
				.values(
					Array.from({ length: n }, () => ({ at: '', actor: 'x'.repeat(2_000), action: 'a' }))
				)
				.run();
		for (let i = 0; i < 20; i++) write(400);
		expect(statSync(`${file}-wal`).size).toBeGreaterThan(1_000_000);
		let longest = 0;
		let writes = 0;
		let last = performance.now();
		const timer = setInterval(() => {
			write(5);
			writes++;
			longest = Math.max(longest, performance.now() - last);
			last = performance.now();
		}, 1);
		const care = await careForDb(db, new Date('2026-12-16T03:30:00Z'), { pauseMs: 50 });
		clearInterval(timer);
		console.info('checkpoint beside writes', JSON.stringify({ longest, writes, care }));
		expect(care.busyNights).toBe(0);
		expect(writes).toBeGreaterThan(0);
		// a writer waits at most for the short last step
		expect(longest).toBeLessThan(500);
	});

	it('counts the nights somebody reads in the way, and tells after a few', async () => {
		vi.mocked(fire).mockClear();
		const file = join(mkdtempSync(join(tmpdir(), 'atc-care-')), 'panel.db');
		const db = createDb(file);
		runMigrations(db);
		const reader = createDb(file);
		reader.$client.exec('begin; select count(*) from audit_log;');
		reader.$client.prepare('select * from audit_log').all();
		db.insert(auditLog).values({ at: '', actor: 'x', action: 'a' }).run();
		const night = (busyNights: number) =>
			careForDb(db, new Date('2026-12-16T03:30:00Z'), { busyNights, pauseMs: 1 });
		expect((await night(0)).busyNights).toBe(1);
		expect(fire).not.toHaveBeenCalled();
		expect((await night(BUSY_NIGHTS - 1)).busyNights).toBe(BUSY_NIGHTS);
		expect(vi.mocked(fire).mock.calls[0].slice(0, 2)).toEqual(['db.integrity', 'wal']);
		reader.$client.exec('rollback');
		expect((await night(BUSY_NIGHTS)).busyNights).toBe(0);
	});
});
