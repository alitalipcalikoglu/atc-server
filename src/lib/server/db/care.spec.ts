import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('#lib/server/notify/events.js', () => ({ fire: vi.fn(), resolve: vi.fn() }));

import { createDb, runMigrations } from './index.js';
import { auditLog } from './schema.js';
import { careForDb, quickCheckAside, turnOnIncrementalVacuum } from './care.js';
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
		const sunday = await careForDb(db, new Date('2026-12-20T03:30:00Z'), 10);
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
});
