// The run history and what a restore or a dump left on the disk.
import { repo, done, fakeAgent, addDatabase } from './backups-testing.js';
import { resetTurns } from '#lib/server/platform/turns.js';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { backupRun, database, dbDump } from '#lib/server/db/schema.js';
import { DUMPS_DIR, listDumps } from '#lib/server/databases/dumps.js';
import { resetJobs } from '#lib/server/platform/jobs.js';
import { cutBackupParts } from '#lib/server/backup/retention-run.js';
import { stopScheduler } from '#lib/server/platform/scheduler.js';
import {
	clearRestores,
	sweepRestoreFolders,
	restoredSnapshots,
	restoreFiles
} from '#lib/server/backup/restore-folders.js';
import {
	clearRuns,
	countClearableRuns,
	listRestores,
	lastRun,
	listRuns,
	pruneRuns,
	closeInterruptedRuns
} from '#lib/server/backup/backup-runs.js';
import { pullDatabaseDump, pulledDumps } from '#lib/server/backup/backup-snapshots.js';
import { SQLITE_COPIES, RESTORE_DIR } from '#lib/server/backup/backup-selection.js';
import { sweepBackupLeftovers } from '#lib/server/backup/backup-leftovers.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import type { Db } from '#lib/server/db/index.js';
import { testDb } from '#lib/server/db/db-testing.js';

describe('the history of backups', () => {
	let db: Db;
	beforeEach(() => {
		db = testDb();
		resetJobs();
		resetTurns();
		stopScheduler();
	});
	afterEach(() => stopScheduler());

	it('keeps only the newest run records', () => {
		for (let i = 0; i < 12; i++)
			db.insert(backupRun)
				.values({
					kind: 'files',
					trigger: 'schedule',
					status: 'ok',
					startedAt: new Date(Date.UTC(2026, 0, 1 + i)).toISOString()
				})
				.run();
		expect(pruneRuns(db, 5)).toBe(7);
		expect(listRuns(50, db).map((r) => r.startedAt.slice(0, 10))).toEqual([
			'2026-01-12',
			'2026-01-11',
			'2026-01-10',
			'2026-01-09',
			'2026-01-08'
		]);
		expect(pruneRuns(db, 5)).toBe(0);
	});

	// regression: with a backup every night the window was full within weeks; the record of
	// an opened backup went with the rest, and its folder stayed where nothing listed or removed it
	it('keeps the record of an opened backup and of what still runs, however many came after', () => {
		const at = (d: number) => new Date(Date.UTC(2026, 0, d)).toISOString();
		const add = (kind: string, status: 'ok' | 'running' | 'failed', d: number) =>
			db
				.insert(backupRun)
				.values({ kind, trigger: 'manual', status, startedAt: at(d), log: '/r/a' })
				.run();
		add('restore', 'ok', 1);
		add('restore', 'failed', 1);
		add('backup', 'running', 1);
		for (let i = 2; i < 12; i++) add('files', 'ok', i);
		expect(pruneRuns(db, 5)).toBe(6);
		expect(listRestores(db)).toHaveLength(1);
		expect(
			listRuns(50, db)
				.map((r) => `${r.kind} ${r.status}`)
				.slice(5)
				.sort()
		).toEqual(['backup running', 'restore ok']);
	});

	// regression: the folder of a restore the panel ended in, and a whole one whose record
	// an earlier release had pruned, were on the disk with nothing that showed them
	it('removes half an opened backup and lists a whole one no record knows', async () => {
		const day = 24 * 3_600_000;
		const now = () => new Date('2026-12-24T12:00:00.000Z');
		const entry = (name: string, type: string, age = 0) => ({
			name,
			type,
			mtime: new Date(now().getTime() - age).toISOString()
		});
		const dir = RESTORE_DIR();
		db.insert(backupRun)
			.values({
				kind: 'restore',
				trigger: 'manual',
				status: 'ok',
				startedAt: 'x',
				log: `${dir}/known`
			})
			.run();
		const deleted: string[] = [];
		const agent = {
			call: (op: string, params: { paths?: string[] }) => {
				if (op === 'fs.delete') deleted.push(...params.paths!);
				return Promise.resolve(
					op === 'fs.list'
						? {
								entries: [
									entry('known', 'dir'),
									entry('abcdef01-1.part', 'dir'),
									entry('lost', 'dir', 40 * day),
									entry('manifest-old.json', 'file', 2 * day),
									entry('manifest-new.json', 'file')
								]
							}
						: {}
				);
			}
		} as unknown as AgentLike;
		expect(await sweepRestoreFolders({ db, agent, now })).toEqual({
			removed: [`${dir}/abcdef01-1.part`, `${dir}/manifest-old.json`],
			adopted: [`${dir}/lost`]
		});
		expect(deleted).toEqual([`${dir}/abcdef01-1.part`, `${dir}/manifest-old.json`]);
		expect(
			listRestores(db)
				.map((r) => r.log)
				.sort()
		).toEqual([`${dir}/known`, `${dir}/lost`]);
		// a second look finds nothing to do
		expect(await sweepRestoreFolders({ db, agent, now })).toMatchObject({ adopted: [] });
	});

	it('clears the run history but keeps running jobs and restores still on disk', async () => {
		const at = (d: number) => new Date(Date.UTC(2026, 0, d)).toISOString();
		const rows: {
			kind: string;
			status: 'ok' | 'failed' | 'running';
			startedAt: string;
			log?: string;
		}[] = [
			{ kind: 'files', status: 'ok', startedAt: at(1) },
			{ kind: 'forget', status: 'ok', startedAt: at(2) },
			{ kind: 'check', status: 'failed', startedAt: at(3) },
			{ kind: 'restore', status: 'failed', startedAt: at(4) },
			{ kind: 'restore', status: 'ok', startedAt: at(5), log: `${RESTORE_DIR()}/abc-1` },
			{ kind: 'files', status: 'running', startedAt: at(6) }
		];
		for (const r of rows)
			db.insert(backupRun)
				.values({ trigger: 'manual', ...r })
				.run();
		expect(countClearableRuns(db)).toBe(4);
		expect(clearRuns(db)).toBe(4);
		expect(countClearableRuns(db)).toBe(0);
		expect(listRuns(10, db).map((r) => [r.kind, r.status])).toEqual([
			['files', 'running'],
			['restore', 'ok']
		]);

		// the maintenance tab wipes the restore directories: fs.delete per run, records gone
		const calls: { op: string; params: unknown }[] = [];
		expect(await clearRestores({ db, agent: fakeAgent(calls) })).toEqual({
			deleted: 1,
			freedBytes: 2048
		});
		expect(calls.map((c) => c.op)).toEqual(['fs.du', 'fs.delete']);
		expect(listRuns(10, db).map((r) => r.kind)).toEqual(['files']);
	});

	// regression: a folder the disk or the agent refused to remove was dropped from the list anyway,
	// and its space reported freed
	it('keeps a restore whose folder could not be removed, and frees only what went', async () => {
		const at = (d: number) => new Date(Date.UTC(2026, 0, d)).toISOString();
		for (const [d, dir] of [
			[1, 'stuck'],
			[2, 'gone']
		] as const)
			db.insert(backupRun)
				.values({
					kind: 'restore',
					trigger: 'manual',
					status: 'ok',
					startedAt: at(d),
					log: `${RESTORE_DIR()}/${dir}`
				})
				.run();
		const calls: { op: string; params: unknown }[] = [];
		const base = fakeAgent(calls);
		const agent: AgentLike = {
			call: async (op, params, o) => {
				const p = params as { paths?: string[] };
				if (op === 'fs.delete' && p.paths?.[0].endsWith('/stuck'))
					throw new AgentError('internal', 'Input/output error');
				if (op === 'fs.delete' && p.paths?.[0].endsWith('/gone'))
					throw new AgentError('not_found', 'not found');
				return base.call(op as never, params as never, o);
			}
		};
		await expect(clearRestores({ db, agent })).rejects.toThrow('Input/output error');
		expect(listRestores(db).map((r) => r.log)).toEqual([`${RESTORE_DIR()}/stuck`]);
	});

	it('lists a finished restore no matter how many runs came after it', () => {
		const at = (d: number) => new Date(Date.UTC(2026, 0, d)).toISOString();
		db.insert(backupRun)
			.values({ kind: 'restore', trigger: 'manual', status: 'ok', startedAt: at(1), log: '/r/a' })
			.run();
		for (let i = 2; i < 40; i++)
			db.insert(backupRun)
				.values({ kind: 'files', trigger: 'schedule', status: 'ok', startedAt: at(i) })
				.run();
		expect(listRuns(30, db).some((r) => r.kind === 'restore')).toBe(false);
		expect(listRestores(db).map((r) => r.log)).toEqual(['/r/a']);
	});

	it('opens a snapshot again before it deletes the copy it replaces', async () => {
		const snap = 'abcdef0123456789';
		const stored = { id: 'r1', name: '', scheduled: true, spec: repo } as never;
		const at = (s: number) => () => new Date(Date.UTC(2026, 0, 1, 0, 0, s));
		const opened = () => restoredSnapshots(db).get(snap) ?? [];
		const calls: { op: string; params: unknown }[] = [];
		const deps = { db, agent: fakeAgent(calls) };
		await done(restoreFiles(stored, snap, [], { ...deps, now: at(1) }));
		const first = opened()[0].log;
		// a failed second try leaves the first copy alone
		const broken = { db, agent: fakeAgent([], new Set(['restic.restore'])), now: at(2) };
		await done(restoreFiles(stored, snap, [], broken, opened()));
		expect(opened().map((r) => r.log)).toEqual([first]);
		calls.length = 0;
		await done(restoreFiles(stored, snap, [], { ...deps, now: at(3) }, opened()));
		expect(calls.map((c) => c.op)).toEqual(['restic.restore', 'fs.rename', 'fs.delete']);
		expect(calls[2].params).toEqual({ paths: [first], recursive: true });
		expect(opened()).toHaveLength(1);
		expect(opened()[0].log).not.toBe(first);

		// two backups taken out of one snapshot never share a file
		const row = addDatabase(db);
		const pulled = () => pulledDumps(db).get('abcdef01') ?? [];
		await done(pullDatabaseDump(stored, row, snap, { ...deps, now: at(4) }));
		await done(pullDatabaseDump(stored, row, snap, { ...deps, now: at(5) }));
		expect(new Set(pulled().map((d) => d.path)).size).toBe(2);
		await done(pullDatabaseDump(stored, row, snap, { ...deps, now: at(6) }, pulled()));
		expect(pulled()).toHaveLength(1);
	});

	// regression: the dump pulled out of a backup was written down when its file was whole;
	// a panel that ended before that left a file no list showed
	it('writes a dump pulled out of a backup down before its file begins, and leaves nothing of one that fails', async () => {
		const stored = { id: 'r1', name: '', scheduled: true, spec: repo } as never;
		const row = addDatabase(db);
		const dumps = () =>
			db.select({ status: dbDump.status, size: dbDump.size, path: dbDump.path }).from(dbDump).all();
		const calls: { op: string; params: unknown }[] = [];
		const base = fakeAgent(calls);
		const during: string[] = [];
		const agent: AgentLike = {
			call: (op, params, o) => {
				if (op === 'restic.dump') during.push(...dumps().map((d) => d.status));
				return base.call(op, params, o);
			}
		};
		await done(pullDatabaseDump(stored, row, 'abcdef0123456789', { db, agent }));
		expect(during).toEqual(['running']);
		expect(dumps().map((d) => d.status)).toEqual(['ok']);

		calls.length = 0;
		const failing = fakeAgent(calls, new Set(['restic.dump']));
		const job = await done(
			pullDatabaseDump(stored, row, 'abcdef0123456789', { db, agent: failing })
		);
		expect(job.status).toBe('failed');
		expect(dumps()).toHaveLength(1);
		expect(calls.filter((c) => c.op === 'fs.delete')).toHaveLength(1);

		// the database is deleted while the file is written: no record can name it, so it goes
		calls.length = 0;
		const deleting: AgentLike = {
			call: (op, params, o) => {
				if (op === 'restic.dump') db.delete(database).run();
				return base.call(op, params, o);
			}
		};
		expect(
			(await done(pullDatabaseDump(stored, row, 'abcdef0123456789', { db, agent: deleting })))
				.status
		).toBe('failed');
		expect(calls.filter((c) => c.op === 'fs.delete')).toHaveLength(1);
	});

	// regression: the whole copies of SQLite files went when the next backup began (never,
	// with the schedule off), and half a dump of a backup stayed with no record
	it('removes at the start of the panel what a backup it ended in left on the disk', async () => {
		const row = addDatabase(db);
		const dir = `${DUMPS_DIR()}/${row.id}`;
		db.insert(dbDump)
			.values({
				databaseId: row.id,
				path: `${dir}/restic-aaaa1111-1.dump`,
				status: 'ok',
				createdAt: 'x'
			})
			.run();
		const deleted: unknown[] = [];
		const agent = {
			call: (op: string, params: { path?: string; paths?: string[] }) => {
				if (op === 'fs.delete') return Promise.resolve(void deleted.push(params));
				if (op !== 'fs.list') return Promise.resolve({});
				const file = (name: string, hour = 1) => ({
					name,
					type: 'file',
					size: hour * 100,
					mtime: `2026-12-24T0${hour}:00:00.000Z`
				});
				return Promise.resolve({
					entries:
						params.path === dir
							? [
									file('restic-aaaa1111-1.dump'),
									file('deploy-20261224T040000Z.dump', 4),
									file('20261224T030000Z.dump', 3),
									file('20261224T020000Z-upload-shop.sql', 2),
									// still being written when the agent ended
									file('restic-bbbb2222-1.dump.part'),
									file('20261224T050000Z.dump.part'),
									file('restore-1.dump.part'),
									// not a name of the panel: an admin put it there
									file('mine.sql'),
									{ name: '20261224T040000Z.dump', type: 'dir' }
								]
							: []
				});
			}
		} as unknown as AgentLike;
		expect(await sweepBackupLeftovers({ db, agent })).toEqual({
			removed: [
				SQLITE_COPIES(),
				`${dir}/restic-bbbb2222-1.dump.part`,
				`${dir}/20261224T050000Z.dump.part`,
				`${dir}/restore-1.dump.part`
			],
			adopted: [
				`${dir}/20261224T020000Z-upload-shop.sql`,
				`${dir}/20261224T030000Z.dump`,
				`${dir}/deploy-20261224T040000Z.dump`
			]
		});
		// regression: an older copy of the panel's database came back, and every dump taken since
		// was deleted at the next start; now the list shows them again
		expect(listDumps(row.id, 2, db)).toMatchObject([
			{ path: `${dir}/deploy-20261224T040000Z.dump`, size: 400, status: 'ok' },
			{ path: `${dir}/20261224T030000Z.dump`, createdAt: '2026-12-24T03:00:00.000Z' }
		]);
		expect((await sweepBackupLeftovers({ db, agent })).adopted).toEqual([]);
		expect(deleted[0]).toEqual({ paths: [SQLITE_COPIES()], recursive: true });
	});

	it('finds the last file backup behind a window full of database runs', () => {
		const at = (d: number) => new Date(Date.UTC(2026, 0, d)).toISOString();
		db.insert(backupRun)
			.values({ kind: 'files', trigger: 'schedule', status: 'ok', startedAt: at(1) })
			.run();
		for (let i = 2; i < 40; i++)
			db.insert(backupRun)
				.values({ kind: 'db:x', trigger: 'schedule', status: 'ok', startedAt: at(i) })
				.run();
		expect(listRuns(30, db).some((r) => r.kind === 'files')).toBe(false);
		expect(lastRun('files', db)?.startedAt).toBe(at(1));
	});

	// the same for a backup that was cut before the parts were written down as it goes
	it('knows a backup of the history that failed, though nothing else names its parts', () => {
		const [parent] = db
			.insert(backupRun)
			.values({
				kind: 'backup',
				repoId: 'r1',
				trigger: 'schedule',
				status: 'failed',
				startedAt: 'x'
			})
			.returning()
			.all();
		const part = (kind: string, snapshotId: string | null, parentId = parent.id) =>
			db
				.insert(backupRun)
				.values({
					kind,
					repoId: 'r1',
					trigger: 'schedule',
					status: 'ok',
					startedAt: 'x',
					snapshotId,
					parentId
				})
				.run();
		part('files', 'files1');
		part('db:shop', 'dump1');
		part('db:blog', null);
		expect(cutBackupParts('r1', 'files1', db)).toEqual(['dump1']);
		expect(cutBackupParts('r2', 'files1', db)).toBeNull();
		expect(cutBackupParts('r1', 'other', db)).toBeNull();
		// one that ended is no cut backup: a lost list stays a lost list
		db.update(backupRun).set({ status: 'warning' }).where(eq(backupRun.id, parent.id)).run();
		expect(cutBackupParts('r1', 'files1', db)).toBeNull();
	});

	it('closes the runs a restart of the panel cut off', () => {
		db.insert(backupRun)
			.values({ kind: 'files', trigger: 'schedule', status: 'running', startedAt: '2026-01-01' })
			.run();
		expect(closeInterruptedRuns(db)).toBe(1);
		expect(lastRun('files', db)).toMatchObject({ status: 'failed', error: 'interrupted' });
		expect(closeInterruptedRuns(db)).toBe(0);
	});
});
