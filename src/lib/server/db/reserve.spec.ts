import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { careForDb } from './care.js';
import { createDb, runMigrations } from './index.js';
import { keepReserve, RESERVE_BYTES } from './reserve.js';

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
