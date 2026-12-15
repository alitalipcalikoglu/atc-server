import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { createDb, runMigrations } from './db/index.js';

const state = vi.hoisted(() => ({
	db: null as ReturnType<typeof createDb> | null,
	audits: [] as { action: string; detail?: unknown }[]
}));
vi.mock('#lib/server/auth/guard.js', () => ({ requireSudo: () => undefined }));
vi.mock('#lib/server/audit.js', () => ({
	audit: (_actor: string, action: string, _target?: string, detail?: unknown) =>
		state.audits.push({ action, detail })
}));
vi.mock('#lib/server/config.js', async (importActual) => ({
	config: {
		...(await importActual<typeof import('./config.js')>()).config,
		APP_KEY: Buffer.alloc(32, 7).toString('base64'),
		DATA_DIR: '/var/lib/atc-test'
	}
}));
vi.mock('#lib/server/db/index.js', async (importActual) => ({
	...(await importActual<typeof import('./db/index.js')>()),
	getDb: () => state.db
}));

import {
	checkAction,
	connectAction,
	installAction,
	planAction,
	planFlagAction,
	removeAction,
	restoreAction,
	runAction,
	testAction
} from './backup-actions.js';
import { fakeRestic, getPlan, getRepo } from './backups.js';
import { resetJobs } from './jobs.js';
import { stopScheduler } from './scheduler.js';

function event(fields: Record<string, string> = {}) {
	return {
		locals: { user: { username: 'admin' } },
		url: new URL('http://x/backups'),
		request: new Request('http://x/backups', {
			method: 'POST',
			body: new URLSearchParams(fields)
		}),
		getClientAddress: () => '127.0.0.1'
	} as unknown as RequestEvent;
}
const settle = () => new Promise((r) => setTimeout(r, 120));
const local = (password = 'correct-horse-battery') => ({
	kind: 'local',
	path: '/srv/backups/restic',
	password
});
const planFields = {
	cron: '0 3 * * *',
	cronPreset: 'nightly',
	checkCron: '',
	extraPaths: '/srv/extra\n',
	exclude: '**/tmp',
	keepLast: '3',
	keepHourly: '0',
	keepDaily: '7',
	keepWeekly: '4',
	keepMonthly: '12',
	keepYearly: '3'
};

describe('backup actions', () => {
	beforeEach(() => {
		process.env.ATC_E2E_FAKE_STATS = '1';
		const db = createDb(':memory:');
		runMigrations(db);
		state.db = db;
		state.audits.length = 0;
		Object.assign(fakeRestic(), {
			installed: true,
			initialized: false,
			password: null,
			snapshots: []
		});
	});
	afterEach(() => {
		stopScheduler();
		delete process.env.ATC_E2E_FAKE_STATS;
		resetJobs();
	});

	it('refuses to connect before restic is installed', async () => {
		fakeRestic().installed = false;
		expect(await connectAction(event(local()))).toMatchObject({ ok: false });
		const job = installAction(event());
		expect(job).toMatchObject({ ok: true });
		await settle();
		expect(fakeRestic().installed).toBe(true);
		expect(state.audits.map((a) => a.action)).toContain('backups.install');
	});

	it('reports field errors for an invalid repository form', async () => {
		const r = await connectAction(event({ ...local('short'), kind: 's3' }));
		expect(r).toMatchObject({ ok: false });
		const errors = (r as { fieldErrors: Record<string, string> }).fieldErrors;
		expect(Object.keys(errors)).toEqual(expect.arrayContaining(['endpoint', 'bucket', 'password']));
		expect(getRepo(state.db!)).toBeNull();
	});

	it('connects a repository without leaking secrets into the audit log', async () => {
		const r = await connectAction(event(local()));
		expect(r).toMatchObject({ ok: true, existed: false });
		expect(getRepo(state.db!)).toMatchObject({ kind: 'local' });
		expect(JSON.stringify(state.audits)).not.toContain('correct-horse');
		expect(await connectAction(event(local()))).toMatchObject({ ok: false });
	});

	it('maps a wrong password on re-open to the password field', async () => {
		await connectAction(event(local()));
		await removeAction(event());
		expect(getRepo(state.db!)).toBeNull();
		const r = await connectAction(event(local('another-password-1')));
		expect(r).toMatchObject({ ok: false });
		expect((r as { fieldErrors: Record<string, string> }).fieldErrors.password).toBeTruthy();
		expect(await connectAction(event(local()))).toMatchObject({ ok: true, existed: true });
		expect(await testAction(event())).toMatchObject({ ok: true });
	});

	it('validates and saves the plan', async () => {
		const bad = await planAction(
			event({ ...planFields, cron: 'every day', extraPaths: 'relative' })
		);
		expect(bad).toMatchObject({ ok: false });
		expect(Object.keys((bad as { fieldErrors: object }).fieldErrors)).toEqual(
			expect.arrayContaining(['cron', 'extraPaths'])
		);
		const big = await planAction(event({ ...planFields, keepLast: '1000' }));
		expect((big as { fieldErrors: Record<string, string> }).fieldErrors.keepLast).toBeTruthy();
		const none = await planAction(
			event({
				...planFields,
				keepLast: '0',
				keepDaily: '0',
				keepWeekly: '0',
				keepMonthly: '0',
				keepYearly: '0'
			})
		);
		expect((none as { fieldErrors: Record<string, string> }).fieldErrors.keepLast).toBeTruthy();
		expect(await planAction(event(planFields))).toMatchObject({ ok: true });
		const plan = getPlan(state.db!);
		expect(plan.extraPaths).toEqual(['/srv/extra']);
		expect(plan.exclude).toEqual(['**/tmp']);
		expect(plan.policy.keepYearly).toBe(3);
	});

	it('saves one section and keeps the others', async () => {
		expect(await planAction(event(planFields))).toMatchObject({ ok: true });
		expect(await planAction(event({ keepLast: '5', keepYearly: '0' }))).toMatchObject({ ok: true });
		const plan = getPlan(state.db!);
		expect(plan.policy.keepLast).toBe(5);
		expect(plan.policy.keepYearly).toBe(0);
		expect(plan.extraPaths).toEqual(['/srv/extra']);
		expect(plan.cron).toBe(planFields.cron);
		expect(await planAction(event({ cron: 'nope' }))).toMatchObject({ ok: false });
	});

	it('accepts an empty repository password (unencrypted repository)', async () => {
		expect(await connectAction(event(local('')))).toMatchObject({ ok: true });
		expect(getRepo(state.db!)?.password).toBe('');
		expect((await connectAction(event(local('short')))) as { ok: boolean }).toMatchObject({
			ok: false
		});
	});

	it('flips plan flags and needs a repository to enable the schedule', async () => {
		expect(await planFlagAction(event({ flag: 'enabled', value: 'true' }))).toMatchObject({
			ok: false
		});
		await connectAction(event(local()));
		expect(await planFlagAction(event({ flag: 'enabled', value: 'true' }))).toMatchObject({
			ok: true
		});
		expect(await planFlagAction(event({ flag: 'includeSites', value: 'false' }))).toMatchObject({
			ok: true
		});
		const plan = getPlan(state.db!);
		expect(plan).toMatchObject({ enabled: true, includeSites: false });
		expect(await planFlagAction(event({ flag: 'cron', value: 'true' }))).toMatchObject({
			ok: false
		});
	});

	it('runs a backup and a check as jobs, then restores a file snapshot', async () => {
		expect(await runAction(event())).toMatchObject({ ok: false });
		await connectAction(event(local()));
		const run = await runAction(event());
		expect(run).toMatchObject({ ok: true });
		expect(run.ok && typeof run.jobId).toBe('string');
		await settle();
		expect(fakeRestic().snapshots.some((s) => s.tags.includes('files'))).toBe(true);
		expect(await checkAction(event())).toMatchObject({ ok: true });
		await settle();
		const snap = fakeRestic().snapshots.find((s) => s.tags.includes('files'))!;
		expect(await restoreAction(event({ snapshot: 'deadbeef' }))).toMatchObject({ ok: false });
		expect(await restoreAction(event({ snapshot: snap.id }))).toMatchObject({ ok: true });
		await settle();
		expect(state.audits.map((a) => a.action)).toEqual(
			expect.arrayContaining(['backups.run', 'backups.check', 'backups.restore'])
		);
	});
});
