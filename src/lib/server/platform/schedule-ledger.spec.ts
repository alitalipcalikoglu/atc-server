import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('#lib/server/notify/events.js', () => ({ fire: vi.fn(), resolve: vi.fn() }));

import { createDb, runMigrations } from '#lib/server/db/index.js';
import { CUT_SHORT, dbLedger, scheduleStates } from './schedule-ledger.js';
import { flushLight, schedule, startScheduler, stopScheduler, tick } from './scheduler.js';
import { fire, resolve } from '#lib/server/notify/events.js';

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

	// review: the count was in memory, so on a server restarted every day it never got to three
	it('counts failures in a row across restarts of the panel', () => {
		const db = createDb(':memory:');
		runMigrations(db);
		const run = (error: string | null) => {
			const ledger = dbLedger(db);
			ledger.started('certs', new Date());
			ledger.finished('certs', new Date(), error);
		};
		const told = () =>
			vi
				.mocked(fire)
				.mock.calls.filter(([kind, key]) => kind === 'schedule.failed' && key === 'certs').length;
		run('no');
		run('no');
		run(null);
		run('no');
		run('no');
		expect(told()).toBe(0);
		run('no');
		expect(told()).toBe(1);
	});

	// audit 2026-12-26: a run that never ended left its task undone with a line in the log
	it('tells of a run that does not end, once, and takes it back when it ends', async () => {
		const db = createDb(':memory:');
		runMigrations(db);
		startScheduler(undefined, dbLedger(db));
		let finish = (): void => undefined;
		schedule('certs', '* * * * *', () => new Promise<void>((r) => (finish = r)));
		vi.mocked(fire).mockClear();
		tick(new Date('2026-12-19T03:00:00Z'));
		tick(new Date('2026-12-19T14:59:00Z'));
		expect(fire).not.toHaveBeenCalled();
		tick(new Date('2026-12-19T15:00:00Z'));
		tick(new Date('2026-12-19T15:01:00Z'));
		expect(fire).toHaveBeenCalledTimes(1);
		expect(fire).toHaveBeenCalledWith(
			'schedule.failed',
			'certs',
			expect.objectContaining({ severity: 'warning' }),
			expect.anything()
		);
		finish();
		await settle();
		expect(resolve).toHaveBeenCalledWith(
			'schedule.failed',
			'certs',
			expect.anything(),
			expect.anything()
		);
	});

	// review (whole-project analysis): every small task of every minute wrote twice on its own
	it('writes the runs of light tasks together, a moment later', async () => {
		const db = createDb(':memory:');
		runMigrations(db);
		const ledger = dbLedger(db);
		const together = vi.spyOn(ledger, 'together');
		startScheduler(undefined, ledger);
		schedule('a', '* * * * *', () => Promise.resolve(), { light: true });
		schedule('b', '* * * * *', () => Promise.reject(new Error('no')), { light: true });
		tick(new Date('2026-12-19T10:00:00Z'));
		await settle();
		expect(scheduleStates(db)).toEqual([]);
		flushLight();
		expect(together).toHaveBeenCalledTimes(1);
		const rows = Object.fromEntries(scheduleStates(db).map((r) => [r.task, r]));
		expect(rows.a).toMatchObject({ status: 'ok', runs: 1 });
		expect(rows.b).toMatchObject({ status: 'failed', failures: 1, error: 'no' });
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
		expect(rows.backup).toMatchObject({
			status: 'failed',
			error: CUT_SHORT,
			interruptions: 1,
			failures: 1
		});
		// handled once: the next tick does not repeat or report it again
		vi.mocked(fire).mockClear();
		tick(new Date('2026-12-19T09:01:00Z'));
		await settle();
		expect(ran).toEqual(['prune']);
		expect(fire).not.toHaveBeenCalled();
	});

	// the runs cut short were marked interrupted at boot and lost if the panel stopped again before
	// the first tick dealt with them
	it('keeps a run cut short through a second stop before it was dealt with', async () => {
		const db = createDb(':memory:');
		runMigrations(db);
		const first = dbLedger(db);
		first.started('maintenance.prune', new Date('2026-12-19T04:45:00Z'));
		first.started('backup', new Date('2026-12-19T03:00:00Z'));
		// a start that stops again before its first tick
		startScheduler(undefined, dbLedger(db));
		stopScheduler();
		const ran: string[] = [];
		startScheduler(undefined, dbLedger(db));
		schedule('maintenance.prune', '45 4 * * *', () => (ran.push('prune'), Promise.resolve()));
		schedule('backup', '0 3 * * *', () => Promise.resolve(), { rerun: false });
		vi.mocked(fire).mockClear();
		tick(new Date('2026-12-19T09:00:00Z'));
		await settle();
		expect(ran).toEqual(['prune']);
		expect(fire).toHaveBeenCalledWith(
			'schedule.interrupted',
			'backup',
			expect.anything(),
			expect.anything()
		);
		// counted once, not once per start
		const rows = Object.fromEntries(scheduleStates(db).map((r) => [r.task, r]));
		expect(rows.backup.interruptions).toBe(1);
	});

	// the task registered again with new settings while it ran stayed "running" for good: every
	// later match was skipped
	it('runs a task again after its settings changed while it ran', async () => {
		startScheduler();
		let finish = (): void => undefined;
		const ran: string[] = [];
		schedule('backup', '* * * * *', () => {
			ran.push('old');
			return new Promise<void>((r) => (finish = r));
		});
		tick(new Date('2026-12-19T10:00:00Z'));
		schedule('backup', '* * * * *', () => (ran.push('new'), Promise.resolve()));
		// still running: skipped
		tick(new Date('2026-12-19T10:01:00Z'));
		finish();
		await settle();
		tick(new Date('2026-12-19T10:02:00Z'));
		await settle();
		expect(ran).toEqual(['old', 'new']);
	});
});
