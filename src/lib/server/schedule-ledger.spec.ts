import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('#lib/server/notify/events.js', () => ({ fire: vi.fn() }));

import { createDb, runMigrations } from './db/index.js';
import { dbLedger, scheduleStates } from './schedule-ledger.js';
import { schedule, startScheduler, stopScheduler, tick } from './scheduler.js';
import { fire } from '#lib/server/notify/events.js';

const settle = () => new Promise((r) => setTimeout(r, 5));

// a panel stopped in the middle of a nightly task left no trace: the task was neither repeated nor
// reported, and nothing said when a scheduled task last ran or failed
describe('scheduled runs on record', () => {
	afterEach(() => stopScheduler());

	it('writes each run down: started, ended, failed', async () => {
		const db = createDb(':memory:');
		runMigrations(db);
		startScheduler(undefined, dbLedger(db));
		schedule('good', '* * * * *', () => Promise.resolve());
		schedule('bad', '* * * * *', () => Promise.reject(new Error('disk full')));
		tick(new Date('2026-12-19T10:00:00Z'));
		await settle();
		tick(new Date('2026-12-19T10:01:00Z'));
		await settle();
		const rows = Object.fromEntries(scheduleStates(db).map((r) => [r.task, r]));
		expect(rows.good).toMatchObject({ status: 'ok', runs: 2, failures: 0, error: null });
		expect(rows.bad).toMatchObject({ status: 'failed', runs: 2, failures: 2, error: 'disk full' });
		expect(rows.good.finishedAt).not.toBeNull();
	});

	it('repeats a run cut short when that is safe, reports it otherwise', async () => {
		const db = createDb(':memory:');
		runMigrations(db);
		// the last panel started both and never ended them
		const before = dbLedger(db);
		before.started('maintenance.prune', new Date('2026-12-19T04:45:00Z'));
		before.started('backup', new Date('2026-12-19T03:00:00Z'));
		// the panel starts again: the tasks register, the first tick handles what was cut short
		const ran: string[] = [];
		startScheduler(undefined, dbLedger(db));
		schedule('maintenance.prune', '45 4 * * *', () => (ran.push('prune'), Promise.resolve()));
		schedule('backup', '0 3 * * *', () => (ran.push('backup'), Promise.resolve()), {
			rerun: false
		});
		tick(new Date('2026-12-19T09:00:00Z'));
		await settle();
		expect(ran).toEqual(['prune']);
		expect(fire).toHaveBeenCalledWith(
			'schedule.interrupted',
			'backup',
			expect.objectContaining({ severity: 'warning' }),
			expect.anything()
		);
		const rows = Object.fromEntries(scheduleStates(db).map((r) => [r.task, r]));
		expect(rows['maintenance.prune']).toMatchObject({ status: 'ok', interruptions: 1, runs: 2 });
		expect(rows.backup).toMatchObject({ status: 'interrupted', interruptions: 1 });
		// handled once: the next tick does not repeat or report it again
		vi.mocked(fire).mockClear();
		tick(new Date('2026-12-19T09:01:00Z'));
		await settle();
		expect(ran).toEqual(['prune']);
		expect(fire).not.toHaveBeenCalled();
	});
});
