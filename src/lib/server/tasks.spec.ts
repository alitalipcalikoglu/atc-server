import { execFileSync } from 'node:child_process';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb, runMigrations } from './db/index.js';

const state = vi.hoisted(() => ({
	db: null as ReturnType<typeof createDb> | null,
	fired: [] as string[],
	resolved: [] as string[],
	notified: [] as string[]
}));
vi.mock('#lib/server/db/index.js', async (importActual) => ({
	...(await importActual<typeof import('./db/index.js')>()),
	getDb: () => state.db
}));
vi.mock('#lib/server/notify/events.js', () => ({
	fire: (kind: string, key: string) => state.fired.push(`${kind} ${key}`),
	resolve: (kind: string, key: string) => state.resolved.push(`${kind} ${key}`),
	notify: (kind: string, input: { key: string }) => state.notified.push(`${kind} ${input.key}`)
}));

import { TASK_PRESETS, taskPresetFor } from '#lib/tasks.js';
import { createTask, cronToCalendars, RUNS_KEPT, startTask, taskRuns } from './tasks.js';
import { nextRuns } from './task-actions.js';

const input = {
	name: 'Nightly report',
	command: 'echo hi',
	appId: '',
	user: 'alice',
	cwd: '/home/alice',
	schedule: '0 3 * * *',
	timeoutMin: 60,
	persistent: 'off' as const,
	notify: 'fail' as const
};

beforeEach(() => {
	state.db = createDb(':memory:');
	runMigrations(state.db);
	for (const l of [state.fired, state.resolved, state.notified]) l.length = 0;
	process.env.ATC_E2E_FAKE_STATS = '1';
});

describe('cron to systemd calendars', () => {
	it('keeps the meaning of common schedules', () => {
		expect(cronToCalendars('*/5 * * * *')).toEqual([
			'*-*-* *:0,5,10,15,20,25,30,35,40,45,50,55:00'
		]);
		expect(cronToCalendars('0 3 * * *')).toEqual(['*-*-* 3:0:00']);
		expect(cronToCalendars('30 2 * * 1-5')).toEqual(['Mon..Fri *-*-* 2:30:00']);
		expect(cronToCalendars('0 0 1 */3 *')).toEqual(['*-1,4,7,10-1 0:0:00']);
		expect(cronToCalendars('0 9-17 * * 0,6')).toEqual(['Sun,Sat *-*-* 9..17:0:00']);
		expect(cronToCalendars('0 0 * * 7')).toEqual(['Sun *-*-* 0:0:00']);
	});

	it('turns "either day" into two calendars, as cron means it', () => {
		expect(cronToCalendars('0 4 1 * 1')).toEqual(['Mon *-*-* 4:0:00', '*-*-1 4:0:00']);
	});

	it.skipIf(!process.env.PATH?.includes('/usr/bin'))('systemd reads every calendar', () => {
		const cals = [
			'*/5 * * * *',
			'30 2 * * 1-5',
			'0 0 1 */3 *',
			'0 9-17 * * 0,6',
			'0 4 1 * 1',
			'15 */2 1-7 * *'
		].flatMap(cronToCalendars);
		let ok = true;
		try {
			execFileSync('systemd-analyze', ['calendar', ...cals], { stdio: 'pipe' });
		} catch {
			ok = false;
		}
		expect(ok).toBe(true);
	});

	it('a new task starts on a ready-made schedule, never on "custom"', () => {
		expect(taskPresetFor(TASK_PRESETS.daily)).toBe('daily');
		expect(taskPresetFor('1 2 3 4 5')).toBe('custom');
		expect(nextRuns('0 3 * * *', 5, new Date('2026-12-19T12:00:00'))).toHaveLength(5);
		expect(nextRuns('nope')).toEqual([]);
	});
});

describe('task runs', () => {
	it('keeps the last runs and tells about failures until one succeeds', async () => {
		const ok = createTask(input);
		for (let i = 0; i < RUNS_KEPT + 5; i++) await startTask(ok);
		expect(taskRuns(ok.id)).toHaveLength(RUNS_KEPT);
		expect(state.resolved).toContain(`task.failed ${ok.id}`);

		const bad = createTask({ ...input, name: 'Broken', command: 'exit 3' });
		await startTask(bad);
		expect(state.fired).toEqual([`task.failed ${bad.id}`]);
		expect(taskRuns(bad.id)[0]).toMatchObject({ ok: false, result: 'exit-code', code: 1 });
	});

	it('announces every run only when asked', async () => {
		const loud = createTask({ ...input, name: 'Loud', notify: 'always' });
		await startTask(loud);
		expect(state.notified).toEqual([`task.done ${loud.id}`]);
		const quiet = createTask({ ...input, name: 'Quiet', notify: 'never', command: 'exit 2' });
		await startTask(quiet);
		expect(state.fired).toEqual([]);
	});

	it('gives each task its own id', () => {
		expect(createTask(input).id).toBe('nightly-report');
		expect(createTask(input).id).toBe('nightly-report-2');
	});
});
