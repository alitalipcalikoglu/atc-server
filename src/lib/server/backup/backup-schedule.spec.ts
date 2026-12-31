// A backup at its hour.
import { repo, runBackup, fakeAgent } from './backups-testing.js';
import { resetTurns } from '#lib/server/platform/turns.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cancelJob, resetJobs } from '#lib/server/platform/jobs.js';
import {
	scheduledTasks,
	startScheduler,
	stopScheduler,
	tick
} from '#lib/server/platform/scheduler.js';
import { connectRepo } from '#lib/server/backup/backup-connect.js';
import { DEFAULT_PLAN, firstPlan, getPlan, setPlan } from '#lib/server/backup/backup-selection.js';
import { registerSchedules } from '#lib/server/backup/backup-schedule.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import type { Db } from '#lib/server/db/index.js';
import { testDb } from '#lib/server/db/db-testing.js';

describe('scheduled backups', () => {
	let db: Db;
	beforeEach(() => {
		db = testDb();
		resetJobs();
		resetTurns();
		stopScheduler();
	});
	afterEach(() => stopScheduler());

	it('registers the cron tasks only when enabled and configured', async () => {
		registerSchedules(db);
		expect(scheduledTasks()).toEqual([
			{ name: 'backup', expr: '', valid: false },
			{ name: 'backup.check', expr: '', valid: false }
		]);
		await connectRepo(repo, '', { db, agent: fakeAgent([]) });
		setPlan({ ...getPlan(db), enabled: true, cron: '15 2 * * *' }, db);
		expect(scheduledTasks()).toEqual([
			{ name: 'backup', expr: '15 2 * * *', valid: true },
			{ name: 'backup.check', expr: '0 5 * * 0', valid: true }
		]);
	});

	// a scheduled backup that could not start (another backup running) or failed was written down
	// as done: the run counted as finished when it was handed to the job line
	it('writes a scheduled backup down as failed when it could not run', async () => {
		await connectRepo(repo, '', { db, agent: fakeAgent([]) });
		setPlan({ ...getPlan(db), enabled: true, cron: '15 2 * * *' }, db);
		const ends: { task: string; error: string | null }[] = [];
		startScheduler(undefined, {
			together: (work: () => void) => work(),
			started: () => undefined,
			finished: (task, _at, error) => ends.push({ task, error }),
			interrupted: () => [],
			stuck: () => undefined,
			cutShort: () => undefined
		});
		registerSchedules(db);
		// a backup by hand that is still running
		const hanging: AgentLike = { call: () => new Promise(() => undefined) };
		const manual = runBackup('manual', { db, agent: hanging });
		tick(new Date(2026, 11, 19, 2, 15));
		await new Promise((r) => setTimeout(r, 20));
		expect(ends.map((e) => e.task)).toEqual(['backup']);
		expect(ends[0]?.error).toContain('backup.run');
		cancelJob(manual.id);
	});
});

// regression: the installer asked for a backup time that nothing read
describe('the first plan', () => {
	it('uses the time answered at the installation when it is one', () => {
		expect(firstPlan('15 2 * * *')).toEqual({ ...DEFAULT_PLAN, cron: '15 2 * * *' });
		for (const nothing of [undefined, '', 'gece üçte'])
			expect(firstPlan(nothing)).toBe(DEFAULT_PLAN);
	});
});
