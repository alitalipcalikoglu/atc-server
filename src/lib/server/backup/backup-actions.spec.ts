import { rmSync } from 'node:fs';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import * as m from '#lib/paraglide/messages.js';
import { createDb } from '#lib/server/db/index.js';

const state = vi.hoisted(() => ({
	db: null as ReturnType<typeof createDb> | null,
	audits: [] as { action: string; detail?: unknown }[],
	// a backup writes the copy of the panel database there
	dir: `${process.env.TMPDIR ?? '/tmp'}/atc-backup-actions-${process.pid}`
}));
vi.mock('#lib/server/auth/guard.js', () => ({ requireSudo: () => undefined }));
vi.mock('#lib/server/platform/audit.js', () => ({
	audit: (_actor: string, action: string, _target?: string, detail?: unknown) =>
		state.audits.push({ action, detail })
}));
vi.mock('#lib/server/config.js', async (importActual) => ({
	config: {
		...(await importActual<typeof import('#lib/server/config.js')>()).config,
		APP_KEY: Buffer.alloc(32, 7).toString('base64'),
		DATA_DIR: state.dir
	}
}));
vi.mock('#lib/server/db/index.js', async (importActual) => ({
	...(await importActual<typeof import('#lib/server/db/index.js')>()),
	getDb: () => state.db
}));

import {
	checkAction,
	connectAction,
	deleteAllSnapshotsAction,
	deleteSnapshotAction,
	installAction,
	planAction,
	planFlagAction,
	removeAction,
	renameRepoAction,
	restoreAction,
	runAction,
	testAction
} from './backup-actions.js';
import { fakeRestic } from './backup-fake.js';
import { listRepos } from './backup-repos.js';
import { getPlan } from '#lib/server/backup/backup-selection.js';
import { listJobs, resetJobs } from '#lib/server/platform/jobs.js';
import { stopScheduler } from '#lib/server/platform/scheduler.js';
import { testDb } from '#lib/server/db/db-testing.js';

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
afterAll(() => rmSync(state.dir, { recursive: true, force: true }));

const repoId = () => listRepos(state.db!)[0].id;
const snapshots = () => Object.values(fakeRestic().repos).flatMap((r) => r.snapshots);
/** Until no job runs: a fixed wait gave a busy machine too little time for a backup (flaky). */
const settle = () =>
	vi.waitFor(
		() => {
			if (listJobs().some((j) => j.status === 'running')) throw new Error('a job still runs');
		},
		{ timeout: 10_000, interval: 10 }
	);
const local = (password = 'correct-horse-battery') => ({
	where: 'folder',
	path: '/srv/backups/restic',
	password,
	confirm: password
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
		const db = testDb();
		state.db = db;
		state.audits.length = 0;
		Object.assign(fakeRestic(), {
			installed: true,
			repos: {}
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
		const r = await connectAction(event({ ...local('short'), path: '' }));
		expect(r).toMatchObject({ ok: false });
		const errors = (r as { fieldErrors: Record<string, string> }).fieldErrors;
		expect(Object.keys(errors)).toEqual(expect.arrayContaining(['path', 'password']));
		expect(listRepos(state.db!)).toEqual([]);
	});

	// a repository opened with a password nobody can repeat is a repository nobody can open again
	it('takes a repository password only when its repetition is the same', async () => {
		const r = await connectAction(event({ ...local(), confirm: 'correct-horse-batterx' }));
		expect((r as { fieldErrors: object }).fieldErrors).toHaveProperty('confirm');
		expect(listRepos(state.db!)).toEqual([]);
	});

	it('takes only folders on the disks of this server', async () => {
		// remote disks are added on the Server page, never with a second set of credentials here
		const fields = { ...local(), kind: 's3', endpoint: 'https://s3.example.com', bucket: 'b' };
		expect(await connectAction(event(fields))).toMatchObject({ ok: false });
		expect(listRepos(state.db!)).toEqual([]);
	});

	it('connects a repository without leaking secrets into the audit log', async () => {
		const r = await connectAction(event(local()));
		expect(r).toMatchObject({ ok: true, existed: false });
		expect(listRepos(state.db!)).toMatchObject([{ spec: { kind: 'local' } }]);
		expect(JSON.stringify(state.audits)).not.toContain('correct-horse');
		expect(await connectAction(event(local()))).toMatchObject({ ok: false });
	});

	it('connects a backup server by its address alone, and lets nothing in it be deleted', async () => {
		const server = {
			where: 'server',
			url: 'https://depo.example.com/',
			user: 'web1',
			secret: 'depot-secret',
			password: 'correct-horse-battery',
			confirm: 'correct-horse-battery'
		};
		const bad = await connectAction(
			event({ ...server, url: 'ftp://x', secret: '', password: '', confirm: '' })
		);
		expect(Object.keys((bad as { fieldErrors: object }).fieldErrors).sort()).toEqual([
			'password',
			'secret',
			'url'
		]);
		expect(await connectAction(event(server))).toMatchObject({ ok: true, deletable: false });
		expect(listRepos(state.db!)).toMatchObject([
			{
				name: 'depo.example.com',
				spec: { kind: 'rest', url: 'https://depo.example.com/web1', undeletable: 'yes' }
			}
		]);
		expect(JSON.stringify(state.audits)).not.toContain('depot-secret');
		// one that deletes is connected too, and said to be one
		const open = { ...server, url: 'https://deletes.example.com/a/b' };
		expect(await connectAction(event(open))).toMatchObject({ ok: true, deletable: true });
	});

	it('maps a wrong password on re-open to the password field', async () => {
		await connectAction(event(local()));
		await removeAction(event({ repo: repoId() }));
		expect(listRepos(state.db!)).toEqual([]);
		const r = await connectAction(event(local('another-password-1')));
		expect(r).toMatchObject({ ok: false });
		expect((r as { fieldErrors: Record<string, string> }).fieldErrors.password).toBeTruthy();
		expect(await connectAction(event(local()))).toMatchObject({ ok: true, existed: true });
		expect(await testAction(event({ repo: repoId() }))).toMatchObject({ ok: true });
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
		expect(listRepos(state.db!)[0]?.spec.password).toBe('');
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

	it('renames a repository, never to the name of another one', async () => {
		await connectAction(event({ ...local(), name: 'Evdeki NAS' }));
		await connectAction(event({ ...local(), path: '/mnt/usb', name: '' }));
		const [first, second] = listRepos(state.db!);
		expect([first.name, second.name]).toEqual(['Evdeki NAS', 'usb']);
		expect(await renameRepoAction(event({ repo: second.id, name: 'Evdeki NAS' }))).toMatchObject({
			ok: false
		});
		expect(await renameRepoAction(event({ repo: second.id, name: 'USB disk' }))).toMatchObject({
			ok: true
		});
		expect(listRepos(state.db!)[1].name).toBe('USB disk');
		expect(await renameRepoAction(event({ repo: 'gone', name: 'x' }))).toMatchObject({ ok: false });
	});

	// regression: a repository that did not answer was taken for one without the snapshot
	it('says why a repository could not be read instead of "nothing there"', async () => {
		await connectAction(event(local()));
		const repo = repoId();
		expect(await deleteAllSnapshotsAction(event({ repo }))).toMatchObject({
			error: m.backup_error_snapshot_gone()
		});
		for (const store of Object.values(fakeRestic().repos)) store.password = 'changed';
		const error = 'wrong password or no key found';
		expect(await deleteAllSnapshotsAction(event({ repo }))).toMatchObject({ ok: false, error });
		expect(await deleteSnapshotAction(event({ repo, snapshot: 'deadbeef' }))).toMatchObject({
			ok: false,
			error
		});
	});

	// regression: "delete all" took the backups of every server that shares the repository
	it('deletes what this server wrote, and leaves other servers theirs', async () => {
		await connectAction(event(local()));
		const repo = repoId();
		await runAction(event({ repos: repo }));
		await settle();
		const store = Object.values(fakeRestic().repos)[0];
		const mine = store.snapshots.length;
		const theirs = { ...store.snapshots[0], id: 'f'.repeat(64), tags: ['files', 'server:other'] };
		store.snapshots.push(theirs);
		expect(await deleteAllSnapshotsAction(event({ repo }))).toMatchObject({ ok: true });
		await settle();
		expect(mine).toBeGreaterThan(0);
		expect(snapshots().filter((s) => s.tags.includes('files'))).toEqual([theirs]);
		expect(await deleteAllSnapshotsAction(event({ repo }))).toMatchObject({
			ok: false,
			error: m.backup_error_none_own()
		});
	});

	it('runs a backup and a check as jobs, then restores a file snapshot', async () => {
		expect(await runAction(event({ repos: '' }))).toMatchObject({ ok: false });
		await connectAction(event(local()));
		const run = await runAction(event({ repos: repoId() }));
		expect(run).toMatchObject({ ok: true });
		expect(run.ok && typeof run.jobId).toBe('string');
		await settle();
		expect(snapshots().some((s) => s.tags.includes('files'))).toBe(true);
		expect(await checkAction(event({ repos: repoId() }))).toMatchObject({ ok: true });
		await settle();
		const snap = snapshots().find((s) => s.tags.includes('files'))!;
		expect(await restoreAction(event({ repo: repoId(), snapshot: 'deadbeef' }))).toMatchObject({
			ok: false
		});
		expect(await restoreAction(event({ repo: repoId(), snapshot: snap.id }))).toMatchObject({
			ok: true
		});
		await settle();
		expect(state.audits.map((a) => a.action)).toEqual(
			expect.arrayContaining(['backups.run', 'backups.check', 'backups.restore'])
		);
	});
});
