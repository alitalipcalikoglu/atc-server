// The repositories: made, described, chosen, moved; full, busy or on a remote disk.
import { room, repo, runBackup, done, fakeAgent } from './backups-testing.js';
import { resetTurns } from '#lib/server/platform/turns.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createDb, type Db, MIGRATIONS_FOLDER } from '#lib/server/db/index.js';
import { backupRun } from '#lib/server/db/schema.js';
import { cancelJob, resetJobs } from '#lib/server/platform/jobs.js';
import { stopScheduler } from '#lib/server/platform/scheduler.js';
import { encryptSecret } from '#lib/server/crypto.js';
import { connectRepo, ensureDefaultRepo, wipeRepo } from '#lib/server/backup/backup-connect.js';
import { removeRepo, getPlan, setPlan } from '#lib/server/backup/backup-plan.js';
import { lastGoodAt, lastPartialAt } from '#lib/server/backup/backup-schedule.js';
import { runCheck } from '#lib/server/backup/backup-check.js';
import { lastRun, listRuns, lastBackup } from '#lib/server/backup/backup-runs.js';
import { inTurn, repoBusy } from '#lib/server/backup/repo-turn.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import { describeRepo, listRepos, updateRepo } from './backup-repos.js';
import { uploadTiming } from './backup-uploads.js';
import { saveRemoteDisk } from '#lib/server/host/remote-disks.js';
import { testDb } from '#lib/server/db/db-testing.js';

describe('the repositories', () => {
	let db: Db;
	beforeEach(() => {
		db = testDb();
		resetJobs();
		resetTurns();
		stopScheduler();
	});
	afterEach(() => stopScheduler());

	it('deletes the files before the repository goes, and keeps it when that fails', async () => {
		const { repo: added } = await connectRepo(repo, '', { db, agent: fakeAgent([]) });
		let works = false;
		const agent = {
			call: () =>
				works
					? Promise.resolve({ ok: true, path: '/srv/backups/restic' })
					: Promise.reject(new Error('the disk is not connected'))
		} as unknown as AgentLike;
		expect((await done(wipeRepo(added, { db, agent }))).status).toBe('failed');
		expect(listRepos(db)).toHaveLength(1);
		works = true;
		expect((await done(wipeRepo(added, { db, agent }))).status).toBe('ok');
		expect(listRepos(db)).toEqual([]);
	});

	it('gives every server a repository of its own that stays', async () => {
		const calls: { op: string; params: unknown }[] = [];
		const inner = fakeAgent(calls);
		let installed = false;
		const agent = {
			call: (op: string, params: unknown, opts: unknown) =>
				op === 'restic.status'
					? Promise.resolve({ installed, version: null })
					: inner.call(op as never, params as never, opts as never)
		} as AgentLike;
		expect(await ensureDefaultRepo({ db, agent })).toBeNull();
		expect(listRepos(db)).toEqual([]);

		installed = true;
		const own = await ensureDefaultRepo({ db, agent });
		expect(calls.at(-1)).toEqual({
			op: 'restic.init',
			params: {
				repo: { kind: 'local', path: '/var/backups/atc-restic', password: '' },
				setAside: true
			}
		});
		expect(own?.scheduled).toBe(true);
		expect(await ensureDefaultRepo({ db, agent })).toBeNull();
		expect(() => removeRepo(own!.id, db)).toThrow();
		expect(listRepos(db)).toHaveLength(1);
	});

	it('adds its own repository switched off when backups already go elsewhere', async () => {
		const inner = fakeAgent([]);
		const agent = {
			call: (op: string, params: unknown, opts: unknown) =>
				op === 'restic.status'
					? Promise.resolve({ installed: true, version: null })
					: inner.call(op as never, params as never, opts as never)
		} as AgentLike;
		await connectRepo(repo, 'NAS', { db, agent });
		await ensureDefaultRepo({ db, agent });
		expect(listRepos(db).map((r) => [describeRepo(r.spec).target, r.scheduled])).toEqual([
			['/var/backups/atc-restic', false],
			['/srv/backups/restic', true]
		]);
	});

	it('stores the repository encrypted and describes it without secrets', async () => {
		const calls: { op: string; params: unknown }[] = [];
		expect(listRepos(db)).toEqual([]);
		await connectRepo(repo, '', { db, agent: fakeAgent(calls) });
		expect(calls[0]).toEqual({ op: 'restic.init', params: { repo, ownFolder: true } });
		expect(listRepos(db)).toMatchObject([{ name: 'restic', scheduled: true, spec: repo }]);
		expect(describeRepo(repo)).toEqual({ kind: 'local', target: '/srv/backups/restic' });
		expect(
			describeRepo({
				kind: 's3',
				endpoint: 'https://s3.example.com',
				bucket: 'b',
				prefix: 'p',
				region: 'us-east-1',
				accessKey: 'a',
				secretKey: 's',
				password: 'secret-password'
			})
		).toEqual({ kind: 's3', target: 'https://s3.example.com/b/p' });
		// the raw setting is not plaintext
		const raw = db.$client.prepare('select config_enc as value from backup_repo').get() as {
			value: string;
		};
		expect(raw.value).not.toContain('secret-password');
		expect(encryptSecret('x')).not.toBe('x');
	});

	const two = async (agent: AgentLike) => {
		await connectRepo(repo, 'first', { db, agent });
		await connectRepo({ ...repo, path: '/mnt/nas/atc' }, 'second', { db, agent });
		setPlan(
			{ ...getPlan(db), includeData: false, includeDatabases: false, includeDocker: false },
			db
		);
		return listRepos(db);
	};

	it('backs up to every scheduled repository; a failing one does not stop the next', async () => {
		const calls: { op: string; params: unknown }[] = [];
		const agent = fakeAgent(calls);
		const [first, second] = await two(agent);
		const flaky: AgentLike = {
			call: (op, params, options) =>
				op === 'restic.open' && (params as { repo: { path: string } }).repo.path === repo.path
					? Promise.reject(new Error('/mnt/x: the disk is not connected'))
					: agent.call(op, params, options)
		};
		calls.length = 0;
		const job = await done(runBackup('schedule', { db, agent: flaky }));
		expect(job.status).toBe('failed');
		expect(job.error).toContain('first');
		expect(job.error).not.toContain('second');
		expect(listRuns(10, db).map((r) => [r.repoId, r.kind, r.status])).toEqual([
			[second.id, 'forget', 'ok'],
			[second.id, 'files', 'ok'],
			[second.id, 'backup', 'ok'],
			[first.id, 'files', 'failed'],
			[first.id, 'backup', 'failed']
		]);
		// neither repository ends up inside the other one's backup
		const sent = calls.find((c) => c.op === 'restic.backup')!.params as { exclude: string[] };
		expect(sent.exclude).toEqual(expect.arrayContaining([repo.path, '/mnt/nas/atc']));
		expect(lastRun('files', db, first.id)?.status).toBe('failed');
		expect(lastRun('files', db, second.id)?.status).toBe('ok');
	});

	// regression: a repository whose disk is full failed before its run was written down;
	// the backup to the other one made a record, so nothing told of the one that got none
	it('writes a failed backup down for the repository whose disk has no room', async () => {
		const calls: { op: string; params: unknown }[] = [];
		const agent = fakeAgent(calls);
		const [first, second] = await two(agent);
		room.refuse = (paths) => paths.includes('/mnt/nas/atc');
		try {
			const job = await done(runBackup('schedule', { db, agent }));
			expect(job.status).toBe('failed');
			expect(job.error).toContain('second (no space left)');
		} finally {
			room.refuse = null;
		}
		const runs = listRuns(20, db).filter((r) => r.kind === 'backup');
		expect(runs.map((r) => [r.repoId, r.status, r.error]).sort()).toEqual(
			[
				[first.id, 'ok', null],
				[second.id, 'failed', 'no space left']
			].sort()
		);
		expect(lastGoodAt(second.id, db)).toBeNull();
		expect(lastGoodAt(first.id, db)).not.toBeNull();
	});

	// regression: any good file part counted as a good backup of the plan
	it('counts as the last good backup a whole one only', () => {
		const add = (
			kind: string,
			status: 'ok' | 'warning' | 'partial' | 'failed',
			startedAt: string,
			parentId: number | null = null
		) =>
			db
				.insert(backupRun)
				.values({ kind, repoId: 'r1', trigger: 'schedule', status, startedAt, parentId })
				.returning()
				.get().id;
		// history of before the whole backup had a record of its own
		add('files', 'ok', '2026-12-01');
		expect(lastGoodAt('r1', db)).toBe('2026-12-01');
		const whole = add('backup', 'warning', '2026-12-10');
		add('files', 'ok', '2026-12-10', whole);
		// one stack before a store update
		const stack = add('backup:stack:shop', 'ok', '2026-12-12');
		add('files', 'ok', '2026-12-12', stack);
		// stopped after its files were saved
		const stopped = add('backup', 'failed', '2026-12-13');
		add('files', 'ok', '2026-12-13', stopped);
		// the databases could not be dumped
		const partial = add('backup', 'partial', '2026-12-14');
		add('files', 'ok', '2026-12-14', partial);
		expect(lastGoodAt('r1', db)).toBe('2026-12-10');
		expect(lastPartialAt('r1', lastGoodAt('r1', db), db)).toBe('2026-12-14');
		add('backup', 'ok', '2026-12-15');
		expect(lastGoodAt('r1', db)).toBe('2026-12-15');
		expect(lastPartialAt('r1', lastGoodAt('r1', db), db)).toBeNull();
	});

	it('leaves out a repository that is not scheduled unless it is asked for', async () => {
		const agent = fakeAgent([]);
		const [first, second] = await two(agent);
		updateRepo(first.id, { scheduled: false }, db);
		await done(runBackup('schedule', { db, agent }));
		expect(new Set(listRuns(10, db).map((r) => r.repoId))).toEqual(new Set([second.id]));
		await done(runCheck('manual', { db, agent, repoIds: [first.id] }));
		expect(lastRun('check', db)?.repoId).toBe(first.id);
	});

	// regression: restic ends when its packs are in the cache of the mount; the backup was
	// "successful" and the older ones were let go while nothing had reached the remote disk
	describe('a repository on a remote disk', () => {
		const timing = { ...uploadTiming };
		beforeEach(() => {
			Object.assign(uploadTiming, { lookMs: 1, stallMs: 20, maxMs: 1000 });
			saveRemoteDisk(
				{
					kind: 'sftp',
					name: 'nas',
					readOnly: false,
					uid: 0,
					gid: 0,
					host: 'nas.example.com',
					port: 22,
					user: 'backup',
					path: '/srv',
					password: 'x',
					privateKey: ''
				} as never,
				db
			);
		});
		afterEach(() => void Object.assign(uploadTiming, timing));
		const onlyFiles = () => ({
			...getPlan(db),
			includeData: false,
			includeDatabases: false,
			includeDocker: false
		});
		const onNas = (calls: { op: string; params: unknown }[], pending: () => number): AgentLike => {
			const inner = fakeAgent(calls, new Set(), false);
			return {
				call: (op, params, options) =>
					op === 'restic.init'
						? Promise.resolve({
								ok: true,
								id: 'x',
								existed: false,
								path: '/mnt/nas/atc-restic',
								mount: '/mnt/nas'
							} as never)
						: op === 'remotedisk.status'
							? Promise.resolve({
									disks: [{ name: 'nas', state: 'connected', pending: pending(), error: null }]
								} as never)
							: inner.call(op, params, options)
			};
		};

		it('counts when the disk has taken all of it, and only then lets older backups go', async () => {
			const calls: { op: string; params: unknown }[] = [];
			let waiting = 3;
			const agent = onNas(calls, () => waiting--);
			await connectRepo({ ...repo, path: '/mnt/nas' }, '', { db, agent });
			setPlan(onlyFiles(), db);
			await done(runBackup('manual', { db, agent }));
			const run = lastBackup(db);
			expect(run?.status).toBe('ok');
			expect(run?.log).toMatch(/retention: kept/);
			// the retention came after the last file was there
			expect(waiting).toBeLessThan(0);
		});

		it('is a backup with a warning while files still wait, and lets nothing go', async () => {
			const calls: { op: string; params: unknown }[] = [];
			const agent = onNas(calls, () => 4);
			await connectRepo({ ...repo, path: '/mnt/nas' }, '', { db, agent });
			setPlan(onlyFiles(), db);
			await done(runBackup('manual', { db, agent }));
			const run = lastBackup(db);
			expect(run?.status).toBe('warning');
			expect(run?.log).toContain('upload to the remote disk (4 files still wait on this server)');
			expect(run?.log).toContain('retention skipped: the remote disk has not received the backup');
			expect(calls.some((c) => c.op.startsWith('restic.forget'))).toBe(false);
		});
	});

	it('refuses the same target twice and tells repositories with one name apart', async () => {
		const agent = fakeAgent([]);
		await connectRepo(repo, '', { db, agent });
		await expect(connectRepo(repo, 'other', { db, agent })).rejects.toThrow();
		await connectRepo({ ...repo, path: '/mnt/a/restic' }, '', { db, agent });
		expect(listRepos(db).map((r) => r.name)).toEqual(['restic', 'restic 2']);
	});

	it('remembers the disk and the folder the agent chose', async () => {
		const inner = fakeAgent([]);
		const agent: AgentLike = {
			call: (op, params, options) =>
				op === 'restic.init'
					? Promise.resolve({
							ok: true,
							id: 'x',
							existed: false,
							path: '/mnt/nas/atc-restic',
							mount: '/mnt/nas'
						} as never)
					: inner.call(op, params, options)
		};
		const { repo: saved } = await connectRepo({ ...repo, path: '/mnt/nas' }, '', { db, agent });
		expect(saved).toMatchObject({
			name: 'nas',
			spec: { path: '/mnt/nas/atc-restic', mount: '/mnt/nas' }
		});
	});

	it('stops when asked and records it as stopped', async () => {
		const inner = fakeAgent([]);
		let begun = false;
		const agent: AgentLike = {
			call: (op, params, options) => {
				if (op !== 'restic.backup') return inner.call(op, params, options);
				begun = true;
				return new Promise((_, reject) =>
					options?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
				);
			}
		};
		await two(agent);
		const job = runBackup('manual', { db, agent });
		// a moment of 30 ms was too short on a busy machine: the job was stopped before it began
		await vi.waitFor(() => expect(begun).toBe(true), { timeout: 5000 });
		expect(cancelJob(job.id)).toBe(true);
		expect((await done(job)).status).toBe('failed');
		expect(listRuns(10, db).map((r) => [r.kind, r.status, r.error])).toEqual([
			['files', 'failed', 'stopped'],
			['backup', 'failed', 'stopped']
		]);
	});

	it('moves the single repository of earlier versions into the list', () => {
		const old = createDb(':memory:');
		const files = readdirSync(MIGRATIONS_FOLDER)
			.filter((f) => f.endsWith('.sql'))
			.sort();
		const run = (f: string) =>
			old.$client.exec(
				readFileSync(join(MIGRATIONS_FOLDER, f), 'utf8').replaceAll('--> statement-breakpoint', '')
			);
		files.filter((f) => f < '0012').forEach(run);
		const enc = encryptSecret(JSON.stringify(repo));
		old.$client
			.prepare('insert into setting (key, value, updated_at) values (?, ?, ?)')
			.run('backup_repo_enc', JSON.stringify(enc), '2026-01-01');
		old.$client
			.prepare(
				"insert into backup_run (kind, trigger, status, started_at) values ('files','manual','ok','2026-01-01')"
			)
			.run();
		// 0012 moves it; the later ones bring the table up to what the code reads
		files.filter((f) => f >= '0012').forEach(run);
		expect(listRepos(old)).toEqual([
			{ id: 'main', name: 'restic', createdAt: '2026-01-01', scheduled: true, spec: repo }
		]);
		expect(lastRun('files', old, 'main')?.status).toBe('ok');
		// nothing of it is left among the settings; what is there, a later migration wrote
		expect(old.$client.prepare('select key from setting').all()).toEqual([
			{ key: 'host_cookie_since' }
		]);
	});

	// removing a repository while a backup ran on it left the run going on a forgotten repository
	it('says a repository is busy while an operation runs or waits on it', async () => {
		const target = { id: 'busy-repo', name: 'busy' } as Parameters<typeof inTurn>[0];
		let finish = (): void => undefined;
		const work = inTurn(
			target,
			() => undefined,
			new AbortController().signal,
			() => new Promise<void>((r) => (finish = r))
		);
		expect(repoBusy('busy-repo')).toBe(true);
		expect(repoBusy('other')).toBe(false);
		finish();
		await work;
		await new Promise((r) => setTimeout(r, 0));
		expect(repoBusy('busy-repo')).toBe(false);
	});
});
