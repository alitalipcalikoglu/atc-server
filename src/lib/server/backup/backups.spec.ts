// What a backup takes along, and how it ends.
import { tempDir } from '#lib/shared/temp-dir-testing.js';
import type { BackupPurpose } from '#lib/server/backup/backup-purpose.js';
import { repo, runBackup, done, snapOf, fakeAgent, addDatabase } from './backups-testing.js';
import { resetTurns } from '#lib/server/platform/turns.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SENSITIVE_PATHS } from '#lib/shared/sensitive-paths.js';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { stopPauses } from './backup-sources.js';
import { endInterruptedPause } from './backup-pause.js';
import { cancelJob, resetJobs } from '#lib/server/platform/jobs.js';
import { stopScheduler } from '#lib/server/platform/scheduler.js';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import { PG_DUMP } from '#lib/server/databases/engines/postgres.js';
import { getSetting, setSetting } from '#lib/server/settings.js';
import { connectRepo } from '#lib/server/backup/backup-connect.js';
import { databaseStdin, filesSelection, sqliteRoots } from '#lib/server/backup/backup-selection.js';
import { getPlan, setPlan, backupHooks } from '#lib/server/backup/backup-plan.js';
import {
	listRuns,
	partsOf,
	filesOfParts,
	snapshotPanelDb,
	backupOutcome,
	lastBackup,
	partsWindow,
	type BackupPart
} from '#lib/server/backup/backup-runs.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import { listRepos } from './backup-repos.js';
import type { Db } from '#lib/server/db/index.js';
import { listDatabases } from '#lib/server/databases/rows.js';
import { IMAGE_TAG } from '#lib/backups.js';
import { filesOf } from '#lib/server/backup/restore-docker-steps.js';
import { testDb } from '#lib/server/db/db-testing.js';
import { insertImageApp, settingsSchema } from '#lib/server/images/image-apps.js';

describe('a backup', () => {
	let db: Db;
	beforeEach(() => {
		db = testDb();
		resetJobs();
		resetTurns();
		stopScheduler();
	});
	afterEach(() => stopScheduler());

	it('selects paths from the plan and builds a docker dump command without secrets on argv', () => {
		const plan = {
			...getPlan(db),
			includeApps: false,
			extraPaths: ['/home/deploy'],
			exclude: ['*.log']
		};
		const sel = filesSelection(plan);
		// what the backup service keeps for other servers
		expect(filesSelection(plan, [], [], ['/srv/atc-depot']).exclude).toContain('/srv/atc-depot');
		expect(sel.paths).toEqual([
			'/etc/atc-server',
			'/etc/caddy',
			'/var/lib/atc-test',
			'/srv/sites',
			'/home/deploy'
		]);
		expect(sel.exclude).toContain('/var/lib/atc-test/panel.db');
		expect(sel.exclude).toContain('*.log');
		// review item: registry logins are kept in the clear by the agent; the panel's copy is encrypted
		expect(sel.exclude).toEqual(
			expect.arrayContaining(['/etc/atc-server/registry-accounts.json', '/etc/atc-server/docker'])
		);
		const row = {
			id: 'db1',
			name: 'shop',
			engine: 'postgres' as const,
			containerName: 'atc-db-db1',
			dbName: 'shop',
			dbUser: 'shop',
			passwordEnc: encryptSecret('pw-shop'),
			rootPasswordEnc: null
		};
		const s = databaseStdin(row as never);
		expect(s.command).toEqual([
			'docker',
			'exec',
			'--env-file',
			'{envFile}',
			'atc-db-db1',
			'sh',
			'-c',
			PG_DUMP,
			'dump',
			'shop',
			'shop'
		]);
		expect(s.env).toEqual({ PGPASSWORD: 'pw-shop' });
		expect(s.command.join(' ')).not.toContain('pw-shop');
		expect(s.filename).toBe('db/db1.dump');
	});

	it('runs files + databases + retention and records every run', async () => {
		const calls: { op: string; params: unknown }[] = [];
		await connectRepo(repo, '', { db, agent: fakeAgent(calls) });
		addDatabase(db);
		setPlan({ ...getPlan(db), includeData: false, includeDocker: false }, db);
		const job = await done(runBackup('manual', { db, agent: fakeAgent(calls) }));
		expect(job.status).toBe('ok');
		const ops = calls.map((c) => c.op);
		// files, the database, and the list of both
		expect(ops.filter((o) => o === 'restic.backup')).toHaveLength(3);
		const list = calls.filter((c) => c.op === 'restic.backup').at(-1)!.params as {
			tags: string[];
			stdinText: string;
			stdinFilename: string;
		};
		expect(list.tags).toEqual(['manifest']);
		// the text goes to restic through a file, not an argument, and the list is named after its files
		const named = JSON.parse(list.stdinText) as { files: string; parts: string[] };
		expect(list.stdinFilename).toBe(`atc-backup-manifest-${named.files}.json`);
		const ids = listRuns(10, db).flatMap((r) => (r.snapshotId ? [r.snapshotId] : []));
		expect(ids.some((id) => id.startsWith(named.files))).toBe(true);
		expect(named.parts).toHaveLength(1);
		// regression: retention runs after a backup with warnings too (skipped, nothing was
		// ever let go where every night has one); the whole backups are kept among themselves
		expect(listRuns(10, db).map((r) => `${r.kind}:${r.status}`)).toContain('forget:ok');
		const runs = listRuns(10, db).filter((r) => r.kind !== 'forget');
		expect(runs.map((r) => [r.kind, r.status, r.trigger])).toEqual([
			['db:db1', 'warning', 'manual'],
			['files', 'ok', 'manual'],
			// the whole backup: saved, but with a part that may be incomplete (before: it showed as ok)
			['backup', 'warning', 'manual']
		]);
		expect(runs[2].log).toMatch(/parts taken between /);
		expect(runs[2].log).toMatch(/retention: kept \d+, removed 0/);
		expect(runs[2].log).not.toMatch(/retention skipped/);
		expect(runs[1].snapshotId?.slice(16).startsWith(snapOf(['files', 'listed']))).toBe(true);
		expect(runs[1].bytes).toBe(100);
		// a clean backup applies retention; the first one prunes, the next in the same week only forgets
		const clean = () => fakeAgent(calls, new Set(), false);
		const prunes = () =>
			calls
				.filter((c) => c.op === 'restic.forget-snapshots')
				.map((c) => (c.params as { prune: boolean }).prune);
		const none = { keepHourly: 0, keepDaily: 0, keepWeekly: 0, keepMonthly: 0, keepYearly: 0 };
		setPlan({ ...getPlan(db), policy: { keepLast: 1, ...none } }, db);
		await done(runBackup('manual', { db, agent: clean() }));
		expect(calls.at(-1)?.op).toBe('restic.forget-snapshots');
		expect(prunes()).toEqual([true]);
		// pruning rewrote the repository after every backup: now once a week
		await done(runBackup('manual', { db, agent: clean() }));
		expect(prunes()).toEqual([true, false]);
		const week = new Date(Date.now() + 7 * 86_400_000 + 1000);
		await done(runBackup('manual', { db, agent: clean(), now: () => week }));
		expect(prunes()).toEqual([true, false, true]);
	});

	// regression: a snapshot restic answered for without an id counted as a part saved
	it('counts a part without a snapshot as failed', async () => {
		const calls: { op: string; params: unknown }[] = [];
		const agent = fakeAgent(calls, new Set(), false);
		await connectRepo(repo, '', { db, agent });
		setPlan({ ...getPlan(db), includeData: false, includeDocker: false }, db);
		addDatabase(db);
		const empty: AgentLike = {
			call: async (op, params, o) => {
				const r = await agent.call(op, params, o);
				return op === 'restic.backup' && (params as { tags: string[] }).tags[0] === 'db'
					? ({ ...(r as object), snapshotId: null } as never)
					: r;
			}
		};
		const job = await done(runBackup('manual', { db, agent: empty }));
		expect(job.status).not.toBe('ok');
		expect(listRuns(5, db).find((r) => r.kind === 'db:db1')?.status).toBe('failed');
	});

	// a failed dump fell back to a copy of the live files and the backup ended as a success
	it('dumps the databases of a stack and copies the rest; a failed dump is kept as a marked copy and the backup is incomplete', async () => {
		const source = {
			kind: 'stack' as const,
			name: 'shop',
			volumes: [
				{ name: 'shop_db', path: '/v/shop_db' },
				{ name: 'shop_html', path: '/v/shop_html' }
			],
			databases: [
				{
					service: 'db',
					containerName: 'shop-db-1',
					engine: 'mysql' as const,
					volumes: ['shop_db']
				}
			]
		};
		const docker = () => Promise.resolve([source]);
		const calls: { op: string; params: unknown }[] = [];
		const agent = fakeAgent(calls);
		await connectRepo(repo, '', { db, agent });
		setPlan({ ...getPlan(db), includeData: false }, db);
		const backups = () =>
			calls.splice(0).flatMap((c) => {
				const p = c.params as { tags: string[]; paths: string[] };
				return c.op === 'restic.backup' && p.tags[0] === 'docker'
					? [[p.tags[2] ?? '', p.paths]]
					: [];
			});
		await done(runBackup('manual', { db, agent, docker }));
		expect(backups()).toEqual([
			['service:db', []],
			['', ['/v/shop_html']]
		]);
		const refusing: AgentLike = {
			call: (op, params, options) =>
				(params as { tags?: string[] }).tags?.[2]?.startsWith('service:')
					? Promise.reject(new Error('Access denied'))
					: agent.call(op, params, options)
		};
		const job = await done(runBackup('manual', { db, agent: refusing, docker }));
		expect(backups()).toEqual([['inconsistent', ['/v/shop_db', '/v/shop_html']]]);
		expect(job.status).toBe('failed');
		// retention ran: the backup with a part missing is weighed as such
		const runs = listRuns(5, db).filter((r) => r.kind !== 'forget');
		expect(runs.map((r) => [r.kind, r.status])).toEqual([
			['stack:shop', 'warning'],
			['stack:shop', 'failed'],
			['files', 'ok'],
			['backup', 'partial']
		]);
		expect(runs[0].log).toMatch(/may not be consistent/);
		expect(runs[3].error).toBe('docker shop/db');
		// the parts know their backup: a restore takes them by that, not by the time they were saved
		const files = runs[2].snapshotId!;
		const parts = partsOf(listRepos(db)[0].id, files, db)!;
		expect(parts.has(runs[0].snapshotId!)).toBe(true);
		expect(parts.has(files)).toBe(false);
		const repoId = listRepos(db)[0].id;
		expect(filesOfParts(repoId, [runs[0].snapshotId!], db).get(runs[0].snapshotId!)).toBe(files);
		expect(partsOf(repoId, 'unknown', db)).toBeNull();
		// regression: a copy of the repository added as another one knows nothing of these
		expect(partsOf('another-repo', files, db)).toBeNull();
		expect(filesOfParts('another-repo', [runs[0].snapshotId!], db).size).toBe(0);
		// retention left the older complete backups alone
		expect(calls.some((c) => c.op === 'restic.forget-snapshots')).toBe(false);
		setPlan({ ...getPlan(db), includeDocker: false }, db);
		await done(runBackup('manual', { db, agent, docker }));
		expect(backups()).toEqual([]);
	});

	// regression: a volume with driver options (NFS, a bind) is an empty folder while none of
	// its containers runs; that folder was saved and the backup counted as whole
	it('mounts a volume Docker mounts from elsewhere for the copy, and counts the part as failed when it cannot', async () => {
		const source = {
			kind: 'stack' as const,
			name: 'shop',
			volumes: [
				{ name: 'shop_html', path: '/v/shop_html' },
				{ name: 'shop_media', path: '/v/shop_media', outside: true }
			],
			databases: []
		};
		const docker = () => Promise.resolve([source]);
		const gaps = () => Promise.resolve([]);
		const calls: { op: string; params: unknown }[] = [];
		const base = fakeAgent(calls);
		let mountFails = false;
		const agent: AgentLike = {
			call: async (op, params, options) => {
				const r = await base.call(op, params, options);
				if (op !== 'docker.volume.hold') return r;
				const p = params as { release?: boolean };
				if (mountFails && !p.release) throw new Error('mount: connection timed out');
				return { held: !p.release } as never;
			}
		};
		await connectRepo(repo, '', { db, agent });
		setPlan({ ...getPlan(db), includeData: false }, db);
		const steps = () =>
			calls.splice(0).flatMap((c) => {
				const p = c.params as { tags?: string[]; name?: string; release?: boolean };
				if (c.op === 'docker.volume.hold') return [`${p.release ? 'release' : 'hold'} ${p.name}`];
				return c.op === 'restic.backup' && p.tags![0] === 'docker' ? ['copy'] : [];
			});
		expect((await done(runBackup('manual', { db, agent, docker, gaps }))).status).toBe('ok');
		expect(steps()).toEqual(['hold shop_media', 'copy', 'release shop_media']);
		expect(listRuns(5, db).find((r) => r.kind === 'backup')?.status).toBe('ok');

		mountFails = true;
		await done(runBackup('manual', { db, agent, docker, gaps }));
		expect(steps()).toEqual(['hold shop_media', 'copy']);
		const run = listRuns(5, db).find((r) => r.kind === 'backup')!;
		expect(run.status).toBe('partial');
		expect(run.log).toContain('docker shop: volume shop_media');
	});

	// regression: "its files are copied too" was said of a volume that is in no copy, and all was well
	it('counts a server whose dump lacks a database as failed when its volume has no name', async () => {
		const volume = 'f'.repeat(64);
		const source = {
			...{ kind: 'stack' as const, name: 'blog', volumes: [] },
			databases: [
				{ service: 'db', containerName: 'blog-db-1', engine: 'mysql' as const, volumes: [volume] }
			]
		};
		const inner = fakeAgent([], new Set(), false);
		const agent: AgentLike = {
			call: (op, params, o) => {
				if (op !== 'docker.exec') return inner.call(op, params, o);
				for (const line of ['schema:blog', 'schema:shop', 'own:blog', 'done'])
					o?.onEvent?.('log', { stream: 'out', line });
				return Promise.resolve({ exitCode: 0 } as never);
			}
		};
		await connectRepo(repo, '', { db, agent });
		setPlan({ ...getPlan(db), includeData: false }, db);
		const docker = () => Promise.resolve([source]);
		const gaps = () => Promise.resolve([]);
		await done(runBackup('manual', { db, agent, docker, gaps }));
		expect(lastBackup(db)?.status).toBe('partial');
	});

	// regression: a list of gaps nobody could read counted as "there are none"
	it('is no clean backup when nobody could tell what is in none', async () => {
		const agent = fakeAgent([]);
		await connectRepo(repo, '', { db, agent });
		setPlan({ ...getPlan(db), includeData: false, includeDocker: false }, db);
		const gaps = () => Promise.reject(new Error('timeout'));
		await done(runBackup('manual', { db, agent, gaps }));
		expect(lastBackup(db)?.status).toBe('warning');
	});

	// regression: an app without a dump was copied while it ran, and its update went ahead on that
	it('before an update, stops what it cannot dump, and refuses a copy that may not be sound', async () => {
		const calls: { op: string; params: unknown }[] = [];
		const base = fakeAgent(calls);
		const seen: string[] = [];
		let bound = false;
		const agent: AgentLike = {
			call: (op, params, options) => {
				if (op === 'docker.containers')
					return Promise.resolve({
						containers: [
							{
								...{ id: 'w1', name: 'wiki-app-1', state: 'running', composeProject: 'wiki' },
								labels: { 'com.docker.compose.project': 'wiki' }
							}
						]
					} as never);
				if (op === 'docker.container.action') {
					const { action } = params as { action: string };
					if (bound) return Promise.reject(new AgentError('forbidden', 'not again'));
					seen.push(action);
					return Promise.resolve({ ok: true } as never);
				}
				if (op === 'restic.backup' && (params as { tags: string[] }).tags.includes('docker'))
					seen.push('copy');
				return base.call(op, params, options);
			}
		};
		const source = {
			...{ kind: 'stack' as const, name: 'wiki', live: ['app'], databases: [] },
			volumes: [{ name: 'wiki_data', path: '/v/wiki_data' }]
		};
		const docker = () => Promise.resolve([source]);
		const named = vi.fn(() => Promise.resolve([]));
		await connectRepo(repo, '', { db, agent });
		const run = (update: boolean) => {
			const how: BackupPurpose = update ? { for: 'update', stack: 'wiki' } : {};
			return done(runBackup('manual', { db, agent, docker, gaps: named, ...how }));
		};
		const first = await run(true);
		expect(first.status).toBe('ok');
		// what this backup does not hold is asked of its own folders, not of the plan
		expect(named).toHaveBeenCalledWith(db, [source], [expect.stringContaining('/stacks/wiki')]);
		expect(seen.filter((x) => x !== 'copy')).toEqual(['stop', 'start']);
		expect(seen.indexOf('stop')).toBeLessThan(seen.lastIndexOf('copy'));
		// as any other backup it is copied while it runs, with a warning
		seen.length = 0;
		expect((await run(false)).status).toBe('ok');
		expect(seen).toEqual(['copy']);
		expect(listRuns(9, db).find((r) => r.kind === 'backup')?.status).toBe('warning');
		// one that cannot be stopped is no way back for an update
		bound = true;
		expect((await run(true)).status).toBe('failed');
	});

	// its dump failed every night and the whole backup counted as incomplete
	it('starts a stopped database for its dump and stops it again, whatever becomes of the dump', async () => {
		const calls: { op: string; params: unknown }[] = [];
		const base = fakeAgent(calls);
		let dumpFails = false;
		const agent: AgentLike = {
			call: async (op, params, options) => {
				if (dumpFails && op === 'restic.backup' && (params as { tags: string[] }).tags[0] === 'db')
					throw new Error('no dump');
				// regression: written down before it is started, for a panel that ends meanwhile
				if (op === 'docker.container.action')
					noted.push([...(getSetting('backup_started', db) ?? [])]);
				const r = await base.call(op, params, options);
				return op === 'docker.container.inspect'
					? ({ state: 'exited', health: 'healthy' } as never)
					: r;
			}
		};
		const noted: string[][] = [];
		await connectRepo(repo, '', { db, agent });
		const row = addDatabase(db);
		setPlan({ ...getPlan(db), includeData: false, includeDocker: false }, db);
		const actions = () =>
			calls.splice(0).flatMap((c) => {
				const p = c.params as { action?: string; tags?: string[] };
				if (c.op === 'docker.container.action') return [p.action];
				return c.op === 'restic.backup' ? [p.tags![0]] : [];
			});
		expect((await done(runBackup('manual', { db, agent }))).status).toBe('ok');
		expect(actions()).toEqual(['files', 'start', 'db', 'stop', 'manifest']);
		expect(noted).toEqual([[row.containerName], [row.containerName]]);
		expect(getSetting('backup_started', db)).toBeUndefined();
		dumpFails = true;
		expect((await done(runBackup('manual', { db, agent }))).status).toBe('failed');
		expect(actions()).toEqual(['files', 'start', 'stop', 'manifest']);
	});

	// regression: a database started for its dump that could not be stopped again was named in the log
	// only: the backup counted as whole and the admin did not hear the database kept running
	it('says so in the outcome when a database started for its dump is not stopped again', async () => {
		const calls: { op: string; params: unknown }[] = [];
		const base = fakeAgent(calls);
		const agent: AgentLike = {
			call: async (op, params, options) => {
				if (op === 'docker.container.action' && (params as { action: string }).action === 'stop')
					throw new Error('container is restarting');
				const r = await base.call(op, params, options);
				return op === 'docker.container.inspect'
					? ({ state: 'exited', health: 'healthy' } as never)
					: r;
			}
		};
		stopPauses.fill(1);
		await connectRepo(repo, '', { db, agent });
		const row = addDatabase(db);
		setPlan({ ...getPlan(db), includeData: false, includeDocker: false }, db);
		await done(runBackup('manual', { db, agent }));
		// regression: forgotten all the same, it ran on for good
		expect(getSetting('backup_started', db)).toEqual([row.containerName]);
		const summary = listRuns(10, db).find((r) => r.kind === 'backup');
		expect(summary?.status).toBe('warning');
		expect(summary?.log).toContain('left running');
	});

	it('takes whole copies of SQLite files along, removes them and names the ones it could not copy', async () => {
		const calls: { op: string; params: unknown }[] = [];
		const base = fakeAgent(calls);
		const files = [
			{ path: '/srv/apps/notes/shared/a.db', bytes: 10 },
			{ path: '/srv/apps/notes/shared/b.db', bytes: 10, error: 'malformed' }
		];
		const agent: AgentLike = {
			call: async (op, params, options) => {
				const r = await base.call(op, params, options);
				return op === 'sqlite.copies' ? ({ files } as never) : r;
			}
		};
		await connectRepo(repo, '', { db, agent });
		setPlan({ ...getPlan(db), includeData: false, includeDocker: false }, db);
		await done(runBackup('manual', { db, agent }));
		const copies = '/var/lib/atc-test/backup/sqlite';
		const backup = calls.find((c) => c.op === 'restic.backup')!.params as { paths: string[] };
		expect(backup.paths).toContain(copies);
		expect(calls.find((c) => c.op === 'fs.delete')?.params).toMatchObject({ paths: [copies] });
		const run = listRuns(10, db).find((r) => r.kind === 'files');
		expect(run).toMatchObject({ status: 'warning' });
		expect(run?.log).toContain('SQLite /srv/apps/notes/shared/b.db: malformed');
	});

	it('looks for SQLite files in the live release only', () => {
		const r = sqliteRoots({ ...getPlan(db), exclude: ['/srv/apps/x/tmp', '**/*.log'] }, [
			'/srv/apps/shop/releases/2'
		]);
		expect(r.roots).toContain('/srv/apps');
		expect(r.exclude).toEqual(['/srv/apps/shop/releases', '/srv/apps/x/tmp']);
		expect(r.keep).toEqual(['/srv/apps/shop/releases/2']);
	});

	// regression: a second database beside the application's own was in no backup
	it('copies the files too where the login of a dump does not see every database', async () => {
		const source = {
			kind: 'stack' as const,
			name: 'blog',
			volumes: [{ name: 'blog_db', path: '/v/blog_db' }],
			databases: [
				{
					service: 'db',
					containerName: 'blog-db-1',
					engine: 'mysql' as const,
					volumes: ['blog_db']
				}
			]
		};
		const calls: { op: string; params: unknown }[] = [];
		const inner = fakeAgent(calls, new Set(), false);
		let says = ['schema:blog', 'own:blog', 'done'];
		const agent: AgentLike = {
			call: (op, params, o) => {
				if (op !== 'docker.exec') return inner.call(op, params, o);
				for (const line of says) o?.onEvent?.('log', { stream: 'out', line });
				return Promise.resolve({ exitCode: 0 } as never);
			}
		};
		await connectRepo(repo, '', { db, agent });
		setPlan({ ...getPlan(db), includeData: false }, db);
		const docker = () => Promise.resolve([source]);
		const run = async () => {
			calls.length = 0;
			await done(runBackup('manual', { db, agent, docker, gaps: () => Promise.resolve([]) }));
			return calls.flatMap((c) => {
				const p = c.params as { tags: string[]; paths: string[] };
				return c.op === 'restic.backup' && p.tags[0] === 'docker' ? [p.paths] : [];
			});
		};
		expect(await run()).toEqual([[]]);
		expect(lastBackup(db)?.status).toBe('ok');
		says = ['schema:blog', 'schema:shop@002done', 'own:blog', 'done'];
		expect(await run()).toEqual([[], ['/v/blog_db']]);
		expect(lastBackup(db)?.status).toBe('warning');
		expect(listRuns(5, db).find((r) => r.kind === 'stack:blog')?.log).toContain('shop-one');
		// nobody can tell: the files come along
		says = [];
		expect(await run()).toEqual([[], ['/v/blog_db']]);
	});

	// regression: found by the fault test: a database that stood still held the backup until somebody
	// cancelled it, and no later one ran
	it('goes on without a database that stands still', async () => {
		addDatabase(db);
		const [row] = listDatabases(db);
		const source = {
			kind: 'stack' as const,
			name: 'blog',
			volumes: [{ name: 'blog_db', path: '/v/blog_db' }],
			databases: [
				{
					service: 'db',
					containerName: 'blog-db-1',
					engine: 'postgres' as const,
					volumes: ['blog_db']
				}
			]
		};
		const calls: { op: string; params: unknown }[] = [];
		const inner = fakeAgent(calls, new Set(), false);
		const agent: AgentLike = {
			call: (op, params, o) =>
				op === 'docker.exec'
					? Promise.reject(new AgentError('timeout', 'docker exec timed out'))
					: inner.call(op, params, o)
		};
		await connectRepo(repo, '', { db, agent });
		setPlan({ ...getPlan(db), includeData: false }, db);
		await done(runBackup('manual', { db, agent, docker: () => Promise.resolve([source]) }));
		const saved = calls.flatMap((c) =>
			c.op === 'restic.backup' ? [c.params as { stdinCommand?: string[]; paths: string[] }] : []
		);
		// no dump was begun; the files of the stack's own database came along, and so did the rest
		expect(saved.filter((p) => p.stdinCommand)).toEqual([]);
		expect(saved.some((p) => p.paths.includes('/v/blog_db'))).toBe(true);
		expect(lastBackup(db)?.status).toBe('partial');
		expect(listRuns(9, db).find((r) => r.kind === `db:${row.id}`)?.error).toContain(
			'did not answer'
		);
	});

	// regression: after the backup of one stack the plan page took the others for deleted
	it('goes on knowing the other sources after a backup of one stack', async () => {
		const calls: { op: string; params: unknown }[] = [];
		const agent = fakeAgent(calls);
		await connectRepo(repo, '', { db, agent });
		const of = (kind: 'stack' | 'container', name: string) => ({
			kind,
			name,
			volumes: [],
			databases: []
		});
		const names = () =>
			(JSON.parse(decryptSecret(getSetting('docker_sources_enc', db)!)) as { name: string }[]).map(
				(s) => s.name
			);
		const all = [of('container', 'cache'), of('stack', 'shop')];
		await done(runBackup('manual', { db, agent, docker: () => Promise.resolve(all) }));
		let copied: string[] = [];
		await done(
			runBackup('manual', {
				db,
				agent,
				for: 'update',
				stack: 'shop',
				docker: () => Promise.resolve([all[1]]),
				copyPanel: () => Promise.resolve(((copied = names()), '/copy'))
			})
		);
		// regression: volumes nobody could look into were copied as files, and the backup was whole
		const unsure = await done(
			runBackup('manual', {
				db,
				agent,
				docker: (_db, _only, unread) => (unread?.('timeout'), Promise.resolve(all))
			})
		);
		expect(unsure.error).toContain('databases in volumes (not looked for)');
		// the copy of that backup knows the one stack it holds
		expect(copied).toEqual(['shop']);
		expect(names()).toEqual(['cache', 'shop']);
		// a copy that fails leaves the plan page what it knew, too
		await done(
			runBackup('manual', {
				db,
				agent,
				for: 'update',
				stack: 'shop',
				docker: () => Promise.resolve([all[1]]),
				copyPanel: () => Promise.reject(new Error('no copy'))
			})
		).catch(() => undefined);
		expect(names()).toEqual(['cache', 'shop']);
	});

	describe('a stack that is stopped while it is copied', () => {
		const source = {
			kind: 'stack' as const,
			name: 'shop',
			volumes: [
				{ name: 'shop_db', path: '/v/shop_db' },
				{ name: 'shop_html', path: '/v/shop_html' }
			],
			databases: [
				{
					service: 'db',
					containerName: 'shop-db-1',
					engine: 'mysql' as const,
					volumes: ['shop_db']
				}
			]
		};
		const other = { kind: 'stack' as const, name: 'blog', volumes: [], databases: [] };
		const running = ['shop-db-1', 'shop-web-1', 'shop-worker-1', 'blog-web-1'].map((name) => ({
			name,
			state: 'running',
			labels: { 'com.docker.compose.project': name.split('-')[0] }
		}));
		const setup = async () => {
			const calls: { op: string; params: unknown }[] = [];
			const base = fakeAgent(calls);
			const agent: AgentLike = {
				call: async (op, params, options) => {
					const r = await base.call(op, params, options);
					return op === 'docker.containers' ? ({ containers: running } as never) : r;
				}
			};
			await connectRepo(repo, '', { db, agent });
			setPlan({ ...getPlan(db), includeData: false, pause: ['stack:shop', 'app:gone'] }, db);
			const steps = () =>
				calls.splice(0).flatMap((c) => {
					const p = c.params as { action?: string; id?: string; tags?: string[] };
					if (c.op === 'docker.container.action') return [`${p.action} ${p.id}`];
					if (c.op === 'restic.forget-snapshots') return ['forget warm'];
					return c.op === 'restic.backup' ? [p.tags!.join(' ')] : [];
				});
			return { agent, steps, docker: () => Promise.resolve([other, source]) };
		};

		it('copies once while it runs, then stops its services, keeps the database and takes all parts in one stop', async () => {
			const { agent, steps, docker } = await setup();
			const job = await done(runBackup('manual', { db, agent, docker }));
			expect(job.status).toBe('ok');
			expect(steps()).toEqual([
				'warm',
				'stop shop-web-1',
				'stop shop-worker-1',
				'files listed',
				'docker stack:shop service:db',
				'docker stack:shop',
				'start shop-worker-1',
				'start shop-web-1',
				'forget warm',
				'manifest'
			]);
			expect(lastBackup(db)?.log).toMatch(/chosen apps stopped for \d+ s/);
			expect(getSetting('backup_paused', db)).toBeUndefined();
			expect(getSetting('backup_downtime', db)?.seconds).toBeGreaterThanOrEqual(0);
		});

		// regression: a copy cut by the time limit counted as a whole backup and ran the retention
		it('a copy cut by the time limit is incomplete, and what follows is marked live', async () => {
			const { agent, steps, docker } = await setup();
			vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
			try {
				let release = () => {};
				const slow: AgentLike = {
					call: async (op, params, options) => {
						const tags = (params as { tags?: string[] }).tags;
						if (op === 'restic.backup' && tags?.[0] === 'files')
							await new Promise<void>((go) => (release = go));
						return agent.call(op, params, options);
					}
				};
				const job = runBackup('manual', { db, agent: slow, docker });
				await vi.waitFor(() => expect(steps()).toContain('stop shop-worker-1'));
				await vi.advanceTimersByTimeAsync(11 * 60_000);
				release();
				const ended = await done(job);
				expect(ended.status).not.toBe('ok');
				expect(steps()).toEqual([
					'start shop-worker-1',
					'start shop-web-1',
					'files listed',
					'docker stack:shop service:db',
					'docker stack:shop inconsistent',
					'forget warm',
					'manifest incomplete'
				]);
				const log = lastBackup(db)?.log ?? '';
				expect(log).toContain('time limit');
				expect(log).toMatch(/retention: kept \d+, removed \d+/);
			} finally {
				vi.useRealTimers();
			}
		});

		it('starts it again when the copy fails or the backup is stopped', async () => {
			const { agent, steps, docker } = await setup();
			const started: { job?: ReturnType<typeof runBackup> } = {};
			const stopping: AgentLike = {
				call: async (op, params, options) => {
					const tags = (params as { tags?: string[] }).tags;
					if (op === 'restic.backup' && tags?.[0] === 'files') {
						cancelJob(started.job!.id);
						throw new Error('cancelled');
					}
					return agent.call(op, params, options);
				}
			};
			const job = runBackup('manual', { db, agent: stopping, docker });
			started.job = job;
			await done(job);
			expect(steps().slice(-2)).toEqual(['start shop-worker-1', 'start shop-web-1']);
			expect(getSetting('backup_paused', db)).toBeUndefined();
		});

		it('starts what a panel that ended in the middle had stopped, and remembers what would not start', async () => {
			setSetting(
				'backup_paused',
				{ since: 'x', processes: ['app-notes'], containers: ['shop-web-1', 'shop-worker-1'] },
				db
			);
			const started: string[] = [];
			const agent: AgentLike = {
				call: (op, params) => {
					const name =
						(params as { id?: string; name?: string }).id ?? (params as { name: string }).name;
					if (name === 'shop-web-1') return Promise.reject(new Error('no such container'));
					started.push(`${op} ${name}`);
					return Promise.resolve({ ok: true } as never);
				}
			};
			expect(await endInterruptedPause({ db, agent })).toEqual(['shop-web-1']);
			expect(started).toEqual(['docker.container.action shop-worker-1', 'pm2.action app-notes']);
			expect(getSetting('backup_paused', db)?.containers).toEqual(['shop-web-1']);
		});
	});

	it('copies the live folder of a database only when its dump failed, and never beside a dump', async () => {
		const docker = () =>
			Promise.resolve([
				{
					kind: 'stack' as const,
					name: 'cloud',
					volumes: [],
					databases: [
						{
							service: 'db',
							containerName: 'cloud-db-1',
							engine: 'postgres' as const,
							volumes: [],
							folders: ['/srv/pg']
						}
					]
				}
			]);
		const calls: { op: string; params: unknown }[] = [];
		const agent = fakeAgent(calls);
		await connectRepo(repo, '', { db, agent });
		setPlan({ ...getPlan(db), includeData: false }, db);
		const taken = () =>
			calls.splice(0).flatMap((c) => {
				const p = c.params as { paths: string[]; exclude: string[]; tags: string[] };
				if (c.op !== 'restic.backup') return [];
				return [
					p.tags[0] === 'files'
						? ['files', p.exclude.includes('/srv/pg/*')]
						: [p.tags.at(-1), p.paths]
				];
			});
		await done(runBackup('manual', { db, agent, docker }));
		expect(taken()).toEqual([
			['files', true],
			['service:db', []],
			['manifest', []]
		]);
		const refusing: AgentLike = {
			call: (op, params, options) =>
				(params as { tags?: string[] }).tags?.[2] === 'service:db'
					? Promise.reject(new Error('Access denied'))
					: agent.call(op, params, options)
		};
		await done(runBackup('manual', { db, agent: refusing, docker }));
		expect(taken()).toEqual([
			['files', true],
			['inconsistent', ['/srv/pg']],
			// a backup server does not count the time of the others from it
			['incomplete', []]
		]);
	});

	// an error outside the parts left a record that said the backup had gone well
	it('never writes down a backup that broke as a good one', async () => {
		const agent = fakeAgent([]);
		await connectRepo(repo, '', { db, agent });
		const docker = () => Promise.resolve([null as never]);
		setPlan({ ...getPlan(db), includeData: false }, db);
		expect((await done(runBackup('manual', { db, agent, docker }))).status).toBe('failed');
		expect(lastBackup(db)?.status).toBe('failed');
	});

	// a store update backed up the whole server first: every repo and every database, for one app
	it('backs up one stack with the panel records only, apart from the full backups', async () => {
		const stackOf = (name: string) => ({
			kind: 'stack' as const,
			name,
			volumes: [{ name: `${name}_data`, path: `/v/${name}_data` }],
			databases: []
		});
		const docker = () => Promise.resolve([stackOf('shop'), stackOf('blog')]);
		const calls: { op: string; params: unknown }[] = [];
		const agent = fakeAgent(calls);
		await connectRepo(repo, '', { db, agent });
		setPlan({ ...getPlan(db), includeDocker: false }, db);
		addDatabase(db);
		const copyPanel = () => Promise.resolve('/var/lib/atc-test/backup/panel.db');
		await done(runBackup('manual', { db, agent, docker, copyPanel, for: 'update', stack: 'shop' }));
		const backups = calls
			.filter((c) => c.op === 'restic.backup')
			.map((c) => c.params as { tags: string[]; paths: string[] });
		expect(backups.map((b) => [b.tags, b.paths])).toEqual([
			[
				['files', 'listed', 'partial', 'only:shop'],
				['/etc/atc-server', '/var/lib/atc-test/backup', '/var/lib/atc-test/stacks/shop']
			],
			[['docker', 'stack:shop', 'partial'], ['/v/shop_data']],
			[['manifest'], []]
		]);
		// regression: the backup of one stack took the registry logins the full one leaves out
		const files = calls.find((c) => c.op === 'restic.backup')!.params as { exclude: string[] };
		expect(files.exclude).toEqual(expect.arrayContaining([...SENSITIVE_PATHS]));
		const gone = await done(
			runBackup('manual', { db, agent, docker, copyPanel, for: 'update', stack: 'gone' })
		);
		expect([gone.status, gone.error]).toEqual(['failed', 'stack gone not found']);
	});

	// a restore could only make the image again: from other packages, or not at all
	it('takes the image of an app built here as well, where that is asked for', async () => {
		const image = 'localhost/atc-build/blog:20261228-101500';
		const calls: { op: string; params: unknown }[] = [];
		const fake = fakeAgent(calls);
		const agent: AgentLike = {
			call: (op, params, options) =>
				op === 'fs.read' && (params as { path: string }).path.endsWith('/blog/compose.yaml')
					? Promise.resolve({ content: JSON.stringify({ services: { blog: { image } } }) } as never)
					: fake.call(op, params, options)
		};
		await connectRepo(repo, '', { db, agent });
		const git = { kind: 'git', url: 'https://git.test/acme/blog.git', branch: 'main' } as const;
		insertImageApp('blog', git, settingsSchema.parse({ port: 80, saveImage: true }), db);
		insertImageApp('shop', git, settingsSchema.parse({ port: 80 }), db);
		const source = (name: string) => ({
			kind: 'stack' as const,
			name,
			volumes: [],
			databases: []
		});
		const docker = () => Promise.resolve([source('blog'), source('shop')]);
		await done(runBackup('manual', { db, agent, docker }));
		const images = calls
			.map((c) => c.params as { tags?: string[]; stdinCommand?: string[] })
			.filter((p) => p.stdinCommand?.includes('save'));
		expect(images).toMatchObject([
			{ tags: ['docker', 'stack:blog', IMAGE_TAG], stdinCommand: ['docker', 'save', image] }
		]);
		// no other reader takes it for the data of the app
		expect(filesOf([{ tags: images[0].tags }] as never, source('blog'))).toBeUndefined();
	});

	// regression: the backup before a restore was one of the plan: a site the plan leaves out was
	// replaced without a copy of it anywhere
	it('takes what a restore replaces, whatever the plan leaves out', async () => {
		const calls: { op: string; params: unknown }[] = [];
		const agent = fakeAgent(calls);
		await connectRepo(repo, '', { db, agent });
		setPlan(
			{
				...getPlan(db),
				includeSites: false,
				includeApps: false,
				includeDatabases: false,
				includeDocker: false,
				includeData: false,
				exclude: ['/srv/sites/home', '*.html']
			},
			db
		);
		addDatabase(db);
		const source = (name: string) => ({
			kind: 'container' as const,
			name,
			volumes: [{ name, path: `/v/${name}` }],
			databases: []
		});
		await done(
			runBackup('manual', {
				db,
				agent,
				copyPanel: () => Promise.resolve('/var/lib/atc-test/backup/panel.db'),
				docker: () => Promise.resolve([source('cache'), source('other')]),
				for: 'restore',
				scope: {
					name: 'restore:all',
					folders: ['/srv/sites/home'],
					databases: listDatabases(db),
					docker: new Set(['container:cache', 'stack:gone']),
					settings: false
				}
			})
		);
		const taken = calls
			.filter((c) => c.op === 'restic.backup')
			.map((c) => c.params as { tags: string[]; paths: string[]; exclude: string[] });
		expect(taken[0].paths).toContain('/srv/sites/home');
		expect(taken[0].exclude).not.toContain('*.html');
		expect(taken[0].tags).toEqual(expect.arrayContaining(['partial', 'only:restore:all']));
		expect(taken.slice(1).map((t) => t.tags[0] + (t.paths[0] ?? ''))).toEqual([
			'db',
			'docker/v/cache',
			'manifest'
		]);
		expect(listRuns(10, db).some((r) => r.kind === 'backup:before:restore:all')).toBe(true);
	});

	// regression: the restore went on after a backup with files it could not read, and replaced them
	it('fails before a restore when what it saved is not whole, and only then', async () => {
		const inner = fakeAgent([]);
		const agent: AgentLike = {
			call: async (op, params, options) => {
				const r = await inner.call(op, params, options);
				return op === 'restic.backup' && (params as { tags: string[] }).tags.includes('files')
					? { ...r, warnings: ['/srv/sites/home/a.txt: permission denied'] }
					: r;
			}
		};
		await connectRepo(repo, '', { db, agent });
		const scope = {
			name: 'site:home',
			folders: ['/srv/sites/home'],
			databases: [],
			docker: new Set<string>(),
			settings: false as const
		};
		const copyPanel = () => Promise.resolve('/var/lib/atc-test/backup/panel.db');
		const before = await done(runBackup('manual', { db, agent, copyPanel, for: 'restore', scope }));
		expect(before.status).toBe('failed');
		expect(before.error).toContain('files: incomplete');
		const none = () => Promise.resolve([]);
		const planned = runBackup('manual', { db, agent, copyPanel, docker: none, gaps: none });
		expect((await done(planned)).status).toBe('ok');
	});

	// regression: a cache file deleted while it was read refused the update of its app; and what may
	// be overlooked for an update was overlooked before a restore too, which replaces the data
	it('overlooks before an update only that files went while they were read', async () => {
		const inner = fakeAgent([]);
		let warning = 'lstat /v/x/cache/1: no such file or directory';
		const agent: AgentLike = {
			call: async (op, params, options) => {
				const r = await inner.call(op, params, options);
				return op === 'restic.backup' && (params as { tags: string[] }).tags.includes('docker')
					? { ...r, warnings: [warning, 'Warning: at least one source file could not be read'] }
					: r;
			}
		};
		await connectRepo(repo, '', { db, agent });
		const source = {
			...{ kind: 'stack' as const, name: 'wiki', databases: [] },
			volumes: [{ name: 'wiki_data', path: '/v/wiki_data' }]
		};
		const docker = () => Promise.resolve([source]);
		const gaps = () => Promise.resolve([]);
		const scope = {
			...{ name: 'stack:wiki', folders: [], databases: [], settings: false as const },
			docker: new Set(['stack:wiki'])
		};
		const go = (how: BackupPurpose) =>
			done(runBackup('manual', { db, agent, docker, gaps, ...how }));
		expect((await go({ for: 'update', stack: 'wiki' })).status).toBe('ok');
		expect((await go({ for: 'restore', scope })).status).toBe('failed');
		warning = 'open /v/x/db: permission denied';
		expect((await go({ for: 'update', stack: 'wiki' })).status).toBe('failed');
	});

	it('refuses before a restore what was not looked through, unless that was accepted', async () => {
		const agent = fakeAgent([]);
		await connectRepo(repo, '', { db, agent });
		const source = {
			...{
				kind: 'stack' as const,
				name: 'wiki',
				databases: [],
				unseen: ['/v/wiki_data', '/mnt/media']
			},
			volumes: [{ name: 'wiki_data', path: '/v/wiki_data' }]
		};
		const docker = () => Promise.resolve([source]);
		const scope = {
			name: 'stack:wiki',
			folders: ['/var/lib/atc-test/stacks/wiki'],
			databases: [],
			docker: new Set(['stack:wiki']),
			settings: false as const
		};
		const copyPanel = () => Promise.resolve('/var/lib/atc-test/backup/panel.db');
		const go = () =>
			done(runBackup('manual', { db, agent, docker, copyPanel, for: 'restore', scope }));
		expect((await go()).error).toContain('/v/wiki_data not looked through');
		// regression: a folder the restore leaves alone refused it, and nothing offered to accept that
		expect((await go()).error).not.toContain('/mnt/media');
		setPlan({ ...getPlan(db), accepted: ['unseen:/v/wiki_data'] }, db);
		expect(await go()).toMatchObject({ status: 'ok' });
	});

	it('takes the live release along, without its modules', () => {
		// regression: without the panel's records a backup could not be opened at all
		const bare = filesSelection({ ...getPlan(db), includeData: false, exclude: ['*.db'] });
		expect(bare.paths).toEqual(
			expect.arrayContaining(['/var/lib/atc-test/backup', '/var/lib/atc-test/stacks'])
		);
		expect(bare.paths).not.toContain('/var/lib/atc-test');
		expect(bare.exclude.slice(-2)).toEqual(['*.db', '!/var/lib/atc-test/backup/panel.db']);
		const { exclude } = filesSelection(getPlan(db), [], ['/srv/apps/shop/releases/2']);
		const at = (p: string) => exclude.indexOf(p);
		expect(at('/srv/apps/*/releases/*')).toBeGreaterThan(-1);
		// restic follows the last pattern that matches
		expect(at('!/srv/apps/shop/releases/2')).toBeGreaterThan(at('/srv/apps/*/releases/*'));
		const modules = '/srv/apps/*/releases/**/node_modules';
		expect(at(modules)).toBeGreaterThan(at('!/srv/apps/shop/releases/2'));
		// an app that came built runs on the modules in its output
		expect(at('!/srv/apps/*/releases/**/.output/server/node_modules')).toBeGreaterThan(at(modules));
		// regression: every folder of that name was left out, also the ones of a site and of a folder
		// the admin added, and nothing said so
		expect(exclude.filter((p) => p.startsWith('**/'))).toEqual([]);
		expect(
			exclude.filter((p) => p.startsWith('/srv/sites/') && p.includes('node_modules'))
		).toEqual([]);
	});

	it('marks failures, keeps going and fails the job when everything failed', async () => {
		const calls: { op: string; params: unknown }[] = [];
		await connectRepo(repo, '', { db, agent: fakeAgent(calls) });
		setPlan(
			{ ...getPlan(db), includeData: false, includeDatabases: false, includeDocker: false },
			db
		);
		const job = await done(
			runBackup('schedule', { db, agent: fakeAgent(calls, new Set(['restic.backup'])) })
		);
		expect(job.status).toBe('failed');
		expect(job.error).toContain('files');
		expect(listRuns(10, db).map((r) => [r.kind, r.status])).toEqual([
			['files', 'failed'],
			['backup', 'failed']
		]);
		expect(calls.some((c) => c.op === 'restic.forget-snapshots')).toBe(false);
	});

	// a backup whose database part failed ended as a success, retention ran and a store update
	// went ahead on it
	it('ends as incomplete when some parts failed: the job fails and retention is skipped', async () => {
		const calls: { op: string; params: unknown }[] = [];
		const agent = fakeAgent(calls);
		await connectRepo(repo, '', { db, agent });
		addDatabase(db);
		setPlan({ ...getPlan(db), includeData: false, includeDocker: false }, db);
		const failing: AgentLike = {
			call: (op, params, options) =>
				op === 'restic.backup' && (params as { tags: string[] }).tags[0] === 'db'
					? Promise.reject(new Error('dump exited with 1'))
					: agent.call(op, params, options)
		};
		const finished: string[] = [];
		backupHooks.finished.push((r) => finished.push(`${r.kind}:${r.status}`));
		const job = await done(runBackup('manual', { db, agent: failing }));
		backupHooks.finished.pop();
		expect(job.status).toBe('failed');
		expect(job.error).toContain('db shop');
		expect(lastBackup(db)).toMatchObject({ kind: 'backup', status: 'partial', error: 'db shop' });
		// a backup with a part missing is weighed as such: nothing whole goes for it
		expect(lastBackup(db)?.log).toMatch(/retention: kept \d+, removed 0/);
		expect(finished.at(-1)).toBe('backup:partial');
	});

	// Docker that could not be read was skipped in silence and the backup counted as complete
	it('counts unreadable Docker as a failed part and keeps the last known Docker list', async () => {
		const agent = fakeAgent([]);
		await connectRepo(repo, '', { db, agent });
		setPlan({ ...getPlan(db), includeData: false, includeDatabases: false }, db);
		setSetting('docker_sources_enc', encryptSecret('[{"kind":"stack","name":"kept"}]'), db);
		const docker = () => Promise.reject(new Error('docker: connect ENOENT'));
		const job = await done(runBackup('manual', { db, agent, docker }));
		expect(job.status).toBe('failed');
		expect(lastBackup(db)).toMatchObject({ status: 'partial', error: 'docker' });
		expect(decryptSecret(getSetting('docker_sources_enc', db)!)).toContain('kept');
		// a backup of one stack has nothing to save without Docker
		const one = await done(
			runBackup('manual', { db, agent, docker, for: 'update', stack: 'shop' })
		);
		expect(one.error).toBe('docker could not be read: docker: connect ENOENT');
	});

	it('tells the outcome and the window of the parts', () => {
		const part = (status: BackupPart['status'], at: string): BackupPart => ({
			label: at,
			status,
			startedAt: `2026-12-20T03:0${at}:00.000Z`,
			finishedAt: `2026-12-20T03:0${at}:30.000Z`
		});
		// regression: a backup with unreadable files or a live database copy showed as complete
		expect(backupOutcome([part('ok', '1'), part('warning', '2')])).toBe('warning');
		expect(backupOutcome([part('ok', '1'), part('ok', '2')])).toBe('ok');
		expect(backupOutcome([part('ok', '1'), part('failed', '2')])).toBe('partial');
		expect(backupOutcome([part('failed', '1')])).toBe('failed');
		// regression: a note beside it made a backup that saved nothing one that saved a part, and the
		// older ones were thinned out
		expect(backupOutcome([part('failed', '1'), { ...part('warning', '2'), remark: true }])).toBe(
			'failed'
		);
		expect(partsWindow([part('ok', '3'), part('ok', '1')])).toEqual({
			from: '2026-12-20T03:01:00.000Z',
			to: '2026-12-20T03:03:30.000Z'
		});
	});

	it('writes a consistent copy of the panel database', async () => {
		const dir = tempDir('atc-bk-');
		const copy = await snapshotPanelDb(db, join(dir, 'sub', 'panel.db'));
		expect(statSync(copy).size).toBeGreaterThan(0);
		await snapshotPanelDb(db, copy); // overwrites
	});
});
