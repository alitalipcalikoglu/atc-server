import { ownHostnames, rememberHostname } from '#lib/server/panel/own-hostnames.js';
import { resetTurns } from '#lib/server/platform/turns.js';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SENSITIVE_PATHS } from '#lib/shared/sensitive-paths.js';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';

vi.mock('#lib/server/config.js', async () => {
	const actual =
		await vi.importActual<typeof import('#lib/server/config.js')>('#lib/server/config.js');
	return {
		config: {
			...actual.config,
			APP_KEY: Buffer.alloc(32, 7).toString('base64'),
			DATA_DIR: '/var/lib/atc-test'
		}
	};
});

// what is put on the disk, in order with the agent's calls
const order = vi.hoisted(() => [] as string[]);
/** A disk without room for a backup: `refuse` names the paths that lie on it. */
const room = vi.hoisted(() => ({ refuse: null as null | ((paths: string[]) => boolean) }));
vi.mock('#lib/server/platform/room.js', async (importActual) => ({
	...(await importActual<typeof import('#lib/server/platform/room.js')>()),
	needRoom: (...paths: string[]) =>
		room.refuse?.(paths) ? Promise.reject(new Error('no space left')) : Promise.resolve()
}));
vi.mock('#lib/server/db/durable.js', () => ({
	onDisk: () => {
		order.push('disk');
		return Promise.resolve();
	}
}));

import { createDb, MIGRATIONS_FOLDER } from '#lib/server/db/index.js';
import type { ResticSnapshot } from '#lib/shared/agent/ops.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { backupRun, backupSet, database, dbDump } from '#lib/server/db/schema.js';
import { DUMPS_DIR } from '#lib/server/databases/dumps.js';
import { endInterruptedPause } from './backup-pause.js';
import { cancelJob, observeJob, resetJobs, type Job } from '#lib/server/platform/jobs.js';
import { cutBackupParts } from '#lib/server/backup/retention-run.js';
import {
	scheduledTasks,
	startScheduler,
	stopScheduler,
	tick
} from '#lib/server/platform/scheduler.js';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import { PG_DUMP } from '#lib/server/databases/engines/postgres.js';
import { getSetting, setSetting } from '#lib/server/settings.js';
import { ListTooLong, snapshotBytes } from './snapshot-list.js';
import { forgetSetParts, getSetStatus, recordSet, setsOfRepo } from './backup-sets.js';
import {
	clearRestores,
	clearRuns,
	countClearableRuns,
	connectRepo,
	ensureDefaultRepo,
	removeRepo,
	wipeRepo,
	databaseStdin,
	forgetSnapshots,
	findSnapshot,
	listForPage,
	listSnapshots,
	keepWholeBackups,
	lastGoodAt,
	lastPartialAt,
	filesSelection,
	DEFAULT_PLAN,
	firstPlan,
	getPlan,
	listRestores,
	pullDatabaseDump,
	SQLITE_COPIES,
	sweepBackupLeftovers,
	sweepRestoreFolders,
	pulledDumps,
	restoredSnapshots,
	restoreFiles,
	lastRun,
	listRuns,
	RESTORE_DIR,
	pruneRuns,
	registerSchedules,
	closeInterruptedRuns,
	runBackup as runWith,
	partsOf,
	filesOfParts,
	runCheck,
	checkHints,
	otherHosts,
	repairRepo,
	REPAIRS,
	setPlan,
	snapshotPanelDb,
	type AgentLike,
	inTurn,
	repoBusy,
	backupHooks,
	backupOutcome,
	lastBackup,
	partsWindow,
	sqliteRoots,
	type BackupPart
} from './backups.js';
import { describeRepo, listRepos, updateRepo } from './backup-repos.js';
import { uploadTiming } from './backup-uploads.js';
import { saveRemoteDisk } from '#lib/server/host/remote-disks.js';

const repo = { kind: 'local' as const, path: '/srv/backups/restic', password: 'secret-password' };
/** With a stand-in for the copy of the panel's database: here it lies in memory. */
const runBackup: typeof runWith = (trigger, deps) =>
	runWith(trigger, { copyPanel: () => Promise.resolve('/copy'), ...deps });
const done = (job: Job) =>
	new Promise<Job>((r) => {
		const t = setInterval(() => {
			if (job.status !== 'running') {
				clearInterval(t);
				r(job);
			}
		}, 5);
	});

/** What a snapshot id of the fake says of its part after its first 16: the tags, in hex. */
const snapOf = (tags: readonly string[]): string =>
	Buffer.from(`${tags.join('-')}snap`)
		.toString('hex')
		.slice(0, 48)
		.padEnd(16, '0');
/** What the fakes of one test made, as `restic snapshots` lists it. */
const made = new WeakMap<object, ResticSnapshot[]>();
let madeCount = 0;
function fakeAgent(
	calls: { op: string; params: unknown }[],
	fail: Set<string> = new Set(),
	/** A database part comes back with a warning (restic wrote to stderr). */
	dbWarns = true
): AgentLike {
	return {
		async call(op, params, o) {
			await Promise.resolve();
			calls.push({ op, params });
			if (fail.has(op)) throw new Error(`${op} boom`);
			switch (op) {
				case 'restic.init':
					return { ok: true, id: 'x', existed: false } as never;
				case 'restic.backup': {
					const p = params as { tags: string[]; paths: string[]; stdinFilename?: string };
					const list = made.get(calls) ?? [];
					made.set(calls, list);
					// hex like restic's own: new in its first 16 (a short id tells snapshots apart, as
					// restic's random ones do), then which part it is (the tags spelled in hex)
					const id = `${(madeCount++).toString(16).padStart(16, '0')}${snapOf(p.tags)}`;
					list.push({
						id,
						shortId: id.slice(0, 8),
						time: new Date(Date.now() + madeCount).toISOString(),
						hostname: hostname(),
						paths: p.stdinFilename ? [`/${p.stdinFilename}`] : p.paths,
						tags: p.tags,
						summary: null
					});
					return {
						ok: true,
						snapshotId: id,
						filesNew: 1,
						filesChanged: 0,
						filesUnmodified: 0,
						dataAdded: 5,
						totalBytesProcessed: 100,
						totalFilesProcessed: 3,
						durationSec: 1,
						warnings: dbWarns && p.tags.includes('db') ? ['x'] : []
					} as never;
				}
				case 'restic.forget':
					return { ok: true, removed: 2, kept: 9 } as never;
				case 'restic.snapshot-list': {
					const tags = (params as { tags?: string[] }).tags ?? [];
					const all = [...(made.get(calls) ?? [])]
						.reverse()
						.filter((s) => tags.every((t) => s.tags.includes(t)));
					for (let i = 0; i < all.length; i += 500)
						o?.onEvent?.('progress', { snapshots: all.slice(i, i + 500) });
					return { count: all.length } as never;
				}
				case 'restic.forget-snapshots':
					made.set(
						calls,
						(made.get(calls) ?? []).filter(
							(s) => !(params as { snapshots: string[] }).snapshots.includes(s.id)
						)
					);
					return {
						ok: true,
						removed: (params as { snapshots: string[] }).snapshots.length
					} as never;
				case 'fs.du':
					return { bytes: 2048, files: 3 } as never;
				case 'sqlite.copies':
					return { files: [] } as never;
				case 'docker.exec':
					o?.onEvent?.('log', { stream: 'out', line: 'done' });
					return { exitCode: 0 } as never;
				default:
					return { ok: true } as never;
			}
		}
	};
}

const addDatabase = (db: ReturnType<typeof createDb>) =>
	db
		.insert(database)
		.values({
			id: 'db1',
			name: 'shop',
			engine: 'postgres',
			version: '18',
			image: 'postgres:18',
			containerName: 'atc-db-db1',
			volume: 'atc-db-db1',
			port: 5001,
			dbName: 'shop',
			dbUser: 'shop',
			passwordEnc: encryptSecret('pw'),
			rootPasswordEnc: null,
			status: 'running',
			createdAt: new Date().toISOString(),
			updatedAt: new Date().toISOString()
		} as never)
		.returning()
		.get();

// regression: the installer asked for a backup time that nothing read
describe('the first plan', () => {
	it('uses the time answered at the installation when it is one', () => {
		expect(firstPlan('15 2 * * *')).toEqual({ ...DEFAULT_PLAN, cron: '15 2 * * *' });
		for (const nothing of [undefined, '', 'gece üçte'])
			expect(firstPlan(nothing)).toBe(DEFAULT_PLAN);
	});
});

describe('backups', () => {
	let db: ReturnType<typeof createDb>;
	beforeEach(() => {
		db = createDb(':memory:');
		migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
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

	// audit 2026-12-23: with a backup every night the window was full within weeks; the record of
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

	// audit 2026-12-23: the folder of a restore the panel ended in, and a whole one whose record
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

	// review: a folder the disk or the agent refused to remove was dropped from the list anyway,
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

	// audit 2026-12-23: the dump pulled out of a backup was written down when its file was whole;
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

	// audit 2026-12-23: the whole copies of SQLite files went when the next backup began (never,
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
				const file = (name: string) => ({ name, type: 'file' });
				return Promise.resolve({
					entries:
						params.path === dir
							? [
									file('restic-aaaa1111-1.dump'),
									file('restic-bbbb2222-1.dump'),
									file('20261224T030000Z.dump'),
									// not a name of the panel: an admin put it there
									file('mine.sql'),
									{ name: '20261224T040000Z.dump', type: 'dir' }
								]
							: []
				});
			}
		} as unknown as AgentLike;
		expect(await sweepBackupLeftovers({ db, agent })).toEqual([
			SQLITE_COPIES(),
			`${dir}/restic-bbbb2222-1.dump`,
			`${dir}/20261224T030000Z.dump`
		]);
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

	// review: the page read `--latest 200` (200 of each path, in one answer) and an action looked
	// its snapshot up in that list: an old one seemed gone, a big list did not fit an answer
	it('lists every snapshot of a filter from the pages the agent sends, newest first', async () => {
		const calls: { op: string; params: unknown }[] = [];
		await connectRepo(repo, '', { db, agent: fakeAgent(calls) });
		const snap = (i: number) => ({
			id: `${i.toString(16).padStart(8, '0')}${'a'.repeat(56)}`,
			shortId: i.toString(16).padStart(8, '0'),
			time: new Date(Date.UTC(2026, 0, 1) + ((i * 7) % 1300) * 60_000).toISOString(),
			hostname: 'me',
			paths: [`/srv/${i}`],
			tags: i % 2 ? ['files'] : ['db', 'db:x'],
			summary: null
		});
		const seen: unknown[] = [];
		const agent: AgentLike = {
			call: ((op: string, params: unknown, o?: { onEvent?: (e: string, d: unknown) => void }) => {
				seen.push({ op, params });
				if (op === 'restic.snapshot') {
					const id = (params as { id: string }).id;
					const one = Array.from({ length: 1300 }, (_, i) => snap(i)).find((s) =>
						s.id.startsWith(id)
					);
					return Promise.resolve({ snapshot: one ?? null });
				}
				const list = Array.from({ length: 1300 }, (_, i) => snap(i)).filter((s) =>
					(params as { tags: string[] }).tags.every((t) => s.tags.includes(t))
				);
				for (let i = 0; i < list.length; i += 300)
					o?.onEvent?.('progress', { snapshots: list.slice(i, i + 300) });
				return Promise.resolve({ count: list.length });
			}) as AgentLike['call']
		};
		const r = listRepos(db)[0];
		const files = await listSnapshots(r, ['files'], { db, agent });
		expect(files).toHaveLength(650);
		expect(files.every((s) => s.tags.includes('files'))).toBe(true);
		expect(files.map((s) => s.time)).toEqual([...files.map((s) => s.time)].sort().reverse());
		expect(seen.at(-1)).toMatchObject({ op: 'restic.snapshot-list', params: { tags: ['files'] } });
		// the oldest one is found by its id, not looked for in a list
		expect((await findSnapshot(r, snap(1299).shortId, { db, agent }))?.id).toBe(snap(1299).id);
		expect(await findSnapshot(r, 'ffffffff', { db, agent })).toBeNull();
	});

	it('forgets chosen snapshots in chunks, prunes once and records a forget run', async () => {
		const calls: { op: string; params: unknown }[] = [];
		await connectRepo(repo, '', { db, agent: fakeAgent(calls) });
		calls.length = 0;
		const ids = Array.from({ length: 150 }, (_, i) => `${i.toString(16).padStart(8, '0')}abcdef00`);
		const job = await done(forgetSnapshots(listRepos(db)[0], ids, { db, agent: fakeAgent(calls) }));
		expect(job.status).toBe('ok');
		const forget = calls.filter((c) => c.op === 'restic.forget-snapshots');
		expect(forget.map((c) => (c.params as { snapshots: string[] }).snapshots.length)).toEqual([
			100, 50
		]);
		expect(forget.map((c) => (c.params as { prune: boolean }).prune)).toEqual([false, true]);
		expect(job.lines.at(-1)).toBe('removed 150 snapshots');
		expect(listRuns(5, db).map((r) => [r.kind, r.status, r.log])).toEqual([
			['forget', 'ok', 'removed 150 snapshots']
		]);
	});

	// review: backups that lost a part were marked only after the last group; a group that failed left
	// those of the groups before it marked whole
	it('marks a backup partial with the group that took a part of it', async () => {
		const id = (n: number) => `${n.toString(16).padStart(8, '0')}abcdef00`;
		const calls: { op: string; params: unknown }[] = [];
		const base = fakeAgent(calls);
		const { repo: r } = await connectRepo(repo, '', { db, agent: base });
		// one part in the first group; the file snapshot of `late` is only in the second
		recordSet(r.id, id(900), [id(0)], 'ok', db);
		recordSet(r.id, id(120), [id(1)], 'ok', db);
		recordSet(r.id, id(901), [id(130)], 'ok', db);
		let groups = 0;
		const left = [900, 120, 901].map((n) => ({
			id: id(n),
			shortId: id(n).slice(0, 8),
			time: '2026-12-01T00:00:00Z',
			hostname: 'h',
			paths: [],
			tags: ['files'],
			summary: null
		}));
		const agent = {
			call: (op: string, params: unknown, o?: { onEvent?: (e: string, d: unknown) => void }) => {
				if (op === 'restic.forget-snapshots' && ++groups === 2)
					return Promise.reject(new Error('repository locked'));
				if (op === 'restic.snapshot-list') {
					o?.onEvent?.('progress', { snapshots: left });
					return Promise.resolve({ count: left.length });
				}
				return base.call(op as never, params as never, o);
			}
		} as AgentLike;
		const ids = Array.from({ length: 150 }, (_, i) => id(i));
		const job = await done(forgetSnapshots(r, ids, { db, agent }));
		expect(job.status).toBe('failed');
		expect(getSetStatus(r.id, id(900), db)).toBe('partial');
		expect(getSetStatus(r.id, id(120), db)).toBe('partial');
		// what the failed group did is read from the repository: this part is gone too
		expect(getSetStatus(r.id, id(901), db)).toBe('partial');
	});

	// review: past the limit the page said "could not be read", and nothing else worked either
	it('a repository too big for the page says so; retention goes on working on it', async () => {
		const base = fakeAgent([]);
		const { repo: r } = await connectRepo(repo, '', { db, agent: base });
		// each names folders of its own: some 80 MB with the figures' share, less without
		const count = 125_000;
		const agent = {
			call: (op: string, params: unknown, o?: { onEvent?: (e: string, d: unknown) => void }) => {
				if (op !== 'restic.snapshot-list') return base.call(op as never, params as never, o);
				for (let i = 0; i < count; i += 1000)
					o?.onEvent?.('progress', {
						snapshots: Array.from({ length: 1000 }, (_, n) => ({
							id: `${(i + n).toString(16).padStart(8, '0')}abcdef00`,
							shortId: 'x',
							time: '2026-12-01T00:00:00Z',
							hostname: 'elsewhere',
							paths: ['/srv'],
							tags: ['files'],
							summary: { totalBytesProcessed: 1, totalFilesProcessed: 1, dataAdded: 1 }
						}))
					});
				return Promise.resolve({ count });
			}
		} as AgentLike;
		const start = snapshotBytes();
		await expect(listForPage(r, { db, agent })).rejects.toBeInstanceOf(ListTooLong);
		const kept = await keepWholeBackups(r, getPlan(db).policy, false, {
			db,
			a: agent,
			signal: new AbortController().signal,
			emit: () => undefined
		});
		expect(kept.removed).toBe(0);
		expect(snapshotBytes()).toBe(start);
	}, 60_000);

	// review: when the repository did not answer after such a failure either, the backup went on
	// looking whole
	it('does not call a backup whole while nobody knows what a failed deletion left', async () => {
		const base = fakeAgent([]);
		const { repo: r } = await connectRepo(repo, '', { db, agent: base });
		recordSet(r.id, 'files1', ['part1'], 'ok', db);
		recordSet(r.id, 'files2', ['part2'], 'ok', db);
		let answers = false;
		const row = (id: string) => ({
			...{ id, shortId: id, time: '2026-12-01T00:00:00Z', hostname: 'h', paths: [], tags: [] },
			summary: null
		});
		const agent = {
			call: (op: string, params: unknown, o?: { onEvent?: (e: string, d: unknown) => void }) => {
				if (op === 'restic.forget-snapshots')
					return Promise.reject(new Error('input/output error'));
				if (op !== 'restic.snapshot-list') return base.call(op as never, params as never, o);
				if (!answers) return Promise.reject(new Error('input/output error'));
				// the first part went before the error, the second did not
				o?.onEvent?.('progress', { snapshots: ['files1', 'files2', 'part2'].map(row) });
				return Promise.resolve({ count: 3 });
			}
		} as AgentLike;
		const job = await done(forgetSnapshots(r, ['part1', 'part2'], { db, agent }));
		expect(job.status).toBe('failed');
		for (const files of ['files1', 'files2']) {
			expect(getSetStatus(r.id, files, db)).toBeNull();
			expect(setsOfRepo(r.id, db).get(files)?.status).toBeNull();
		}
		// review: a backup that begins and ends while the list is read is not in it; its parts must not
		// look let go of
		answers = true;
		const slow = {
			call: async (op: string, params: unknown, o?: never) => {
				const answer = await agent.call(op as never, params as never, o);
				if (op === 'restic.snapshot-list')
					await inTurn(
						r,
						() => undefined,
						new AbortController().signal,
						() => {
							recordSet(r.id, 'files3', ['part3'], 'ok', db);
							return Promise.resolve();
						}
					);
				await new Promise((done) => setTimeout(done, 5));
				return answer;
			}
		} as unknown as AgentLike;
		await listForPage(r, { db, agent: slow });
		expect(getSetStatus(r.id, 'files3', db)).toBe('ok');
		expect(partsOf(r.id, 'files3', db)?.size).toBe(1);
		expect(getSetStatus(r.id, 'files1', db)).toBeNull();
		db.delete(backupSet).where(eq(backupSet.filesId, 'files3')).run();
		// nothing in between: the page's list settles it
		await listForPage(r, { db, agent });
		expect(getSetStatus(r.id, 'files1', db)).toBe('partial');
		expect(getSetStatus(r.id, 'files2', db)).toBe('ok');
	});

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

	it('selects paths from the plan and builds a docker dump command without secrets on argv', () => {
		const plan = {
			...getPlan(db),
			includeApps: false,
			extraPaths: ['/home/deploy'],
			exclude: ['*.log']
		};
		const sel = filesSelection(plan);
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
		// audit 2026-12-23: retention runs after a backup with warnings too (skipped, nothing was
		// ever let go where every night has one); the whole backups are kept among themselves
		expect(listRuns(10, db).map((r) => `${r.kind}:${r.status}`)).toContain('forget:ok');
		const runs = listRuns(10, db).filter((r) => r.kind !== 'forget');
		expect(runs.map((r) => [r.kind, r.status, r.trigger])).toEqual([
			['db:db1', 'warning', 'manual'],
			['files', 'ok', 'manual'],
			// the whole backup: saved, but with a part that may be incomplete (review: it showed as ok)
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

	// review: retention put the parts together from the run history; once it was cleared, each kind
	// of part was kept by its own tags, and a backup's database outlived its files
	it('keeps or lets go of whole backups after the run history is cleared', async () => {
		const calls: { op: string; params: unknown }[] = [];
		const agent = fakeAgent(calls, new Set(), false);
		await connectRepo(repo, '', { db, agent });
		const none = { keepHourly: 0, keepDaily: 0, keepWeekly: 0, keepMonthly: 0, keepYearly: 0 };
		setPlan(
			{
				...getPlan(db),
				includeData: false,
				includeDocker: false,
				policy: { keepLast: 2, ...none }
			},
			db
		);
		addDatabase(db);
		await done(runBackup('manual', { db, agent }));
		const first = (made.get(calls) ?? []).map((s) => s.id);
		expect(first).toHaveLength(3);
		const files = first.find((id) => id.slice(16).startsWith(snapOf(['files', 'listed'])))!;
		db.delete(database).run();
		await done(runBackup('manual', { db, agent }));
		clearRuns(db);
		// the parts are still known without the history
		expect(partsOf(listRepos(db)[0].id, files, db)?.size).toBe(1);
		await done(runBackup('manual', { db, agent }));
		const forgotten = calls
			.filter((c) => c.op === 'restic.forget-snapshots')
			.flatMap((c) => (c.params as { snapshots: string[] }).snapshots);
		// all of the first backup, its file snapshot last; nothing of the two kept
		expect(forgotten).toHaveLength(3);
		expect(new Set(forgotten)).toEqual(new Set(first));
		expect(forgotten.at(-1)).toBe(files);
		expect(partsOf(listRepos(db)[0].id, files, db)).toBeNull();
	});

	// review: a run cut short was weighed again and could keep the rest of a backup it had begun to
	// let go of; parts let go by hand or elsewhere stayed written down as parts
	it('finishes what a cut run began, and keeps the parts written down in step with the repository', async () => {
		const calls: { op: string; params: unknown }[] = [];
		const agent = fakeAgent(calls, new Set(), false);
		await connectRepo(repo, '', { db, agent });
		const none = { keepHourly: 0, keepDaily: 0, keepWeekly: 0, keepMonthly: 0, keepYearly: 0 };
		setPlan(
			{
				...getPlan(db),
				includeData: false,
				includeDocker: false,
				policy: { keepLast: 9, ...none }
			},
			db
		);
		addDatabase(db);
		await done(runBackup('manual', { db, agent }));
		const first = (made.get(calls) ?? []).map((s) => s.id);
		const files = first.find((id) => id.slice(16).startsWith(snapOf(['files', 'listed'])))!;
		const dump = first.find(
			(id) => id !== files && !id.slice(16).startsWith(snapOf(['manifest']))
		)!;
		const repoId = listRepos(db)[0].id;
		// a run cut short had let go of the database part of the first backup and was to let go of
		// the rest; weighed again (keep 9) the policy would keep it all
		setSetting('retention_pending', { [repoId]: first.filter((id) => id !== dump) }, db);
		made.set(
			calls,
			(made.get(calls) ?? []).filter((x) => x.id !== dump)
		);
		forgetSetParts(repoId, [dump], db);
		await done(runBackup('manual', { db, agent }));
		const forgotten = () =>
			calls
				.filter((c) => c.op === 'restic.forget-snapshots')
				.flatMap((c) => (c.params as { snapshots: string[] }).snapshots);
		expect(new Set(forgotten())).toEqual(new Set(first.filter((id) => id !== dump)));
		expect(getSetting('retention_pending', db)?.[repoId]).toBeUndefined();
		expect(partsOf(listRepos(db)[0].id, files, db)).toBeNull();
		// a part let go elsewhere: the backup it belonged to is whole no more
		const second = (made.get(calls) ?? []).map((x) => x.id);
		const files2 = second.find((id) => id.slice(16).startsWith(snapOf(['files', 'listed'])))!;
		const dump2 = [...(partsOf(listRepos(db)[0].id, files2, db) ?? [])][0];
		made.set(
			calls,
			(made.get(calls) ?? []).filter((x) => x.id !== dump2)
		);
		await done(runBackup('manual', { db, agent }));
		expect(getSetStatus(repoId, files2, db)).toBe('partial');
		expect(partsOf(listRepos(db)[0].id, files2, db)?.size).toBe(0);
		// let go by hand: no part of anything, and what is left of its backup is not whole
		const third = (made.get(calls) ?? []).find(
			(x) => x.id.slice(16).startsWith(snapOf(['files', 'listed'])) && x.id !== files2
		)!.id;
		const part3 = [...(partsOf(listRepos(db)[0].id, third, db) ?? [])][0];
		await done(forgetSnapshots(listRepos(db)[0], [part3], { db, agent }));
		expect(partsOf(listRepos(db)[0].id, third, db)?.size).toBe(0);
		expect(getSetStatus(repoId, third, db)).toBe('partial');
	});

	// review: a snapshot restic answered for without an id counted as a part saved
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

	// review: retention guessed the parts of a backup whose list is lost by their time
	it('keeps a backup whose list of parts is lost, whole, and says so', async () => {
		const calls: { op: string; params: unknown }[] = [];
		const at = (h: number) => new Date(Date.UTC(2026, 11, 20, h)).toISOString();
		const s = (id: string, h: number, tags: string[]): ResticSnapshot => ({
			id: id.padEnd(64, '0'),
			shortId: id.slice(0, 8),
			time: at(h),
			hostname: hostname(),
			paths: ['/srv'],
			tags,
			summary: null
		});
		const list = [
			s('1111', 1, ['files', 'listed']),
			s('2222', 2, ['db', 'db:x']),
			s('3333', 5, ['files', 'listed']),
			{
				...s('4444', 6, ['manifest']),
				paths: [`/atc-backup-manifest-${'3333'.padEnd(16, '0')}.json`]
			}
		];
		const files = new Map<string, string>();
		const agent: AgentLike = {
			call: async (op, params, o) => {
				await Promise.resolve();
				calls.push({ op, params });
				if (op === 'restic.snapshot-list') {
					o?.onEvent?.('progress', { snapshots: list });
					return { count: list.length } as never;
				}
				// the list of the newer backup, as restic dumps it into a file the agent then reads
				if (op === 'restic.dump') {
					files.set(
						(params as { outFile: string }).outFile,
						JSON.stringify({ atc: 'backup', v: 1, files: '3333'.padEnd(16, '0'), parts: [] })
					);
					return {} as never;
				}
				if (op === 'fs.read')
					return { content: files.get((params as { path: string }).path) ?? '' } as never;
				return { ok: true, removed: 0 } as never;
			}
		};
		await connectRepo(repo, '', { db, agent });
		const lines: string[] = [];
		const none = { keepHourly: 0, keepDaily: 0, keepWeekly: 0, keepMonthly: 0, keepYearly: 0 };
		const r = await keepWholeBackups(listRepos(db)[0], { keepLast: 1, ...none }, false, {
			db,
			a: agent,
			signal: new AbortController().signal,
			emit: (l) => void lines.push(l)
		});
		expect(r.removed).toBe(0);
		expect(lines.join('\n')).toContain('backup 1111 kept');
	});

	describe('retention of a repository by itself', () => {
		const at = (h: number) => new Date(Date.UTC(2026, 11, 20, h)).toISOString();
		const s = (id: string, h: number, tags: string[], host = hostname()): ResticSnapshot => ({
			id: id.padEnd(64, '0'),
			shortId: id.slice(0, 8),
			time: at(h),
			hostname: host,
			paths: ['/srv'],
			tags,
			summary: null
		});
		const none = { keepHourly: 0, keepDaily: 0, keepWeekly: 0, keepMonthly: 0, keepYearly: 0 };
		/**
		 * A repository holding `list`; `there`: what is found when asked for by id.
		 * A repository holding `list`; `lose`: a page of the list lost on the way.
		 */
		const world = (list: ResticSnapshot[], lose = false) => {
			const calls: { op: string; params: Record<string, unknown> }[] = [];
			const agent: AgentLike = {
				call: async (op, params, o) => {
					await Promise.resolve();
					const p = params as Record<string, unknown>;
					calls.push({ op, params: p });
					order.push(op);
					if (op === 'restic.snapshot-list') {
						for (let i = lose ? 500 : 0; i < list.length; i += 500)
							o?.onEvent?.('progress', { snapshots: list.slice(i, i + 500) });
						return { count: list.length } as never;
					}
					return { ok: true, removed: 0 } as never;
				}
			};
			return { calls, agent };
		};
		const run = async (agent: AgentLike, prune = false) => {
			if (listRepos(db).length === 0) await connectRepo(repo, '', { db, agent });
			const lines: string[] = [];
			const r = await keepWholeBackups(listRepos(db)[0], { keepLast: 1, ...none }, prune, {
				db,
				a: agent,
				signal: new AbortController().signal,
				emit: (l) => void lines.push(l)
			});
			return { r, lines };
		};
		const forgets = (calls: { op: string; params: Record<string, unknown> }[]) =>
			calls.filter((c) => c.op === 'restic.forget-snapshots').map((c) => c.params);

		// audit 2026-12-23: from the day the server got a new name its older backups counted as
		// another server's, and were never thinned again
		it("thins the backups taken under a name the server had before, and no other server's", async () => {
			const list = [
				s('aaaa', 1, ['files'], 'old-name'),
				s('bbbb', 3, ['files'], 'old-name'),
				s('cccc', 5, ['files']),
				s('dddd', 2, ['files'], 'someone-else'),
				s('eeee', 4, ['files'], 'someone-else')
			];
			const before = world(list);
			await run(before.agent);
			// the name is not known yet: only today's count, and there is one of them
			expect(forgets(before.calls)).toEqual([]);
			expect(otherHosts(list, ownHostnames(db))).toEqual([
				{ host: 'old-name', count: 2 },
				{ host: 'someone-else', count: 2 }
			]);

			rememberHostname('old-name', db);
			rememberHostname('old-name', db);
			rememberHostname(hostname(), db);
			expect([...ownHostnames(db)]).toEqual([hostname(), 'old-name']);
			const after = world(list);
			await run(after.agent);
			expect(forgets(after.calls)).toMatchObject([
				{ snapshots: ['aaaa'.padEnd(64, '0'), 'bbbb'.padEnd(64, '0')] }
			]);
			expect(otherHosts(list, ownHostnames(db))).toEqual([{ host: 'someone-else', count: 2 }]);
		});

		// review: what it began to let go of was written, but not waited for on the disk
		it('puts what it begins to let go of on the disk before the first goes', async () => {
			const { calls, agent } = world([s('aaaa', 1, ['files']), s('bbbb', 5, ['files'])]);
			order.length = 0;
			await run(agent);
			expect(forgets(calls)).toMatchObject([{ snapshots: ['aaaa'.padEnd(64, '0')] }]);
			const first = order.indexOf('restic.forget-snapshots');
			expect(order.slice(0, first)).toContain('disk');
		});

		// review: retention listed the last 1000 of each path: a snapshot begun on past them was taken
		// for gone, and the parts of a backup whose file snapshot was past them for loose ones
		it('weighs every snapshot of the repository, sent in pages', async () => {
			const others = Array.from({ length: 1200 }, (_, i) =>
				s(`f${String(i).padStart(7, '0')}`, 2, ['files'], 'another-server')
			);
			const begun = s('cccc', 1, ['db', 'db:x']);
			const { calls, agent } = world([...others, begun]);
			await connectRepo(repo, '', { db, agent });
			setSetting(
				'retention_pending',
				{ [listRepos(db)[0].id]: [begun.id, 'dddd'.padEnd(64, '0')] },
				db
			);
			await run(agent);
			// one already gone is not asked for: restic would let go of none of the list
			expect(forgets(calls)[0]).toMatchObject({ snapshots: [begun.id] });
		});
		it('lets go of nothing when a page of the list did not come', async () => {
			const list = Array.from({ length: 600 }, (_, i) =>
				s(`f${String(i).padStart(7, '0')}`, i % 24, ['files'])
			);
			const { calls, agent } = world(list, true);
			await expect(run(agent)).rejects.toThrow('incomplete');
			expect(forgets(calls)).toEqual([]);
		});

		// review: the data of a cut run's snapshots stayed with nothing new to let go of; and the
		// record that a prune was owed went before the prune ran
		it('drops the data of what an earlier run let go of, until a prune ran', async () => {
			const { calls, agent } = world([s('aaaa', 1, ['files']), s('bbbb', 5, ['files'])]);
			await connectRepo(repo, '', { db, agent });
			const id = listRepos(db)[0].id;
			// a run without prune lets go of one: the prune is owed
			await run(agent);
			expect(getSetting('retention_prune_due', db)?.[id]).toBe(true);
			// the prune fails: still owed
			const failing: AgentLike = {
				call: (op, params, o) =>
					op === 'restic.forget-snapshots'
						? Promise.reject(new Error('repository away'))
						: agent.call(op as never, params as never, o)
			};
			const one = world([s('bbbb', 5, ['files'])]);
			await expect(
				run(
					{
						call: (op, p, o) =>
							op === 'restic.snapshot-list'
								? one.agent.call(op as never, p as never, o as never)
								: failing.call(op as never, p as never, o as never)
					},
					true
				)
			).rejects.toThrow('away');
			expect(getSetting('retention_prune_due', db)?.[id]).toBe(true);
			// nothing new to let go of: the prune alone runs, then nothing is owed
			const { r } = await run(one.agent, true);
			expect(forgets(one.calls)).toMatchObject([{ snapshots: [], prune: true }]);
			expect(r.pruned).toBe(true);
			expect(getSetting('retention_prune_due', db)?.[id]).toBeUndefined();
			expect(calls.length).toBeGreaterThan(0);
		});

		// review: the parts of a backup whose list is lost were found by time only; one a clock had
		// moved went with its tag group
		it('lets go of no snapshot no backup names while a list is lost', async () => {
			const { calls, agent } = world([
				s('1111', 1, ['files', 'listed']),
				s('5555', 10, ['db', 'db:x']),
				s('6666', 12, ['db', 'db:x']),
				s('7777', 14, ['files'])
			]);
			const { lines } = await run(agent);
			expect(forgets(calls)).toEqual([]);
			expect(lines.join('\n')).toContain('no backup names kept');
		});
	});

	// review: when the list of parts could not be written the backup still counted as whole, and
	// retention ran
	it('tries the list of parts twice; without it the backup is incomplete and retention waits', async () => {
		const calls: { op: string; params: unknown }[] = [];
		const agent = fakeAgent(calls, new Set(), false);
		await connectRepo(repo, '', { db, agent });
		addDatabase(db);
		setPlan({ ...getPlan(db), includeData: false, includeDocker: false }, db);
		const flaky: AgentLike = {
			call: async (op: string, params: unknown, o?: unknown) => {
				if (op === 'restic.backup' && (params as { tags: string[] }).tags.includes('manifest')) {
					calls.push({ op: 'manifest', params });
					throw new Error('repository away');
				}
				return agent.call(op as never, params as never, o as never);
			}
		};
		const job = await done(runBackup('manual', { db, agent: flaky }));
		expect(calls.filter((c) => c.op === 'manifest')).toHaveLength(2);
		expect(calls.map((c) => c.op)).not.toContain('restic.forget');
		expect(job.status).not.toBe('ok');
		expect(listRuns(10, db).find((r) => r.kind === 'backup')?.log).toMatch(
			/failed .* list of parts/
		);
	});

	// review: a list of parts restic answered for without a snapshot counted as written
	it('counts a list of parts written only when restic made its snapshot', async () => {
		const calls: { op: string; params: unknown }[] = [];
		const agent = fakeAgent(calls, new Set(), false);
		await connectRepo(repo, '', { db, agent });
		setPlan({ ...getPlan(db), includeData: false, includeDocker: false }, db);
		const empty = {
			call: async (op: string, params: unknown, o?: unknown) => {
				const r = await agent.call(op as never, params as never, o as never);
				return op === 'restic.backup' && (params as { tags: string[] }).tags.includes('manifest')
					? ({ ...(r as object), snapshotId: null } as never)
					: r;
			}
		} as AgentLike;
		const job = await done(runBackup('manual', { db, agent: empty }));
		expect(job.status).not.toBe('ok');
		expect(calls.map((c) => c.op)).not.toContain('restic.forget');
		expect(listRuns(10, db).find((r) => r.kind === 'backup')?.status).toBe('partial');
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
		// review: a copy of the repository added as another one knows nothing of these
		expect(partsOf('another-repo', files, db)).toBeNull();
		expect(filesOfParts('another-repo', [runs[0].snapshotId!], db).size).toBe(0);
		// retention left the older complete backups alone
		expect(calls.some((c) => c.op === 'restic.forget')).toBe(false);
		setPlan({ ...getPlan(db), includeDocker: false }, db);
		await done(runBackup('manual', { db, agent, docker }));
		expect(backups()).toEqual([]);
	});

	// audit 2026-12-23: a volume with driver options (NFS, a bind) is an empty folder while none of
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
		expect((await done(runBackup('manual', { db, agent, docker }))).status).toBe('ok');
		expect(steps()).toEqual(['hold shop_media', 'copy', 'release shop_media']);
		expect(listRuns(5, db).find((r) => r.kind === 'backup')?.status).toBe('ok');

		mountFails = true;
		await done(runBackup('manual', { db, agent, docker }));
		expect(steps()).toEqual(['hold shop_media', 'copy']);
		const run = listRuns(5, db).find((r) => r.kind === 'backup')!;
		expect(run.status).toBe('partial');
		expect(run.log).toContain('docker shop: volume shop_media');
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
				// audit 2026-12-23: written down before it is started, for a panel that ends meanwhile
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

	// review: a database started for its dump that could not be stopped again was named in the log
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
		await connectRepo(repo, '', { db, agent });
		addDatabase(db);
		setPlan({ ...getPlan(db), includeData: false, includeDocker: false }, db);
		await done(runBackup('manual', { db, agent }));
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

	// audit 2026-12-26: a second database beside the application's own was in no backup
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
			await done(runBackup('manual', { db, agent, docker }));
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

	// audit 2026-12-26: after the backup of one stack the plan page took the others for deleted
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
				stack: 'shop',
				docker: () => Promise.resolve([all[1]]),
				copyPanel: () => Promise.resolve(((copied = names()), '/copy'))
			})
		);
		// the copy of that backup knows the one stack it holds
		expect(copied).toEqual(['shop']);
		expect(names()).toEqual(['cache', 'shop']);
		// a copy that fails leaves the plan page what it knew, too (quality review 2026-12-26)
		await done(
			runBackup('manual', {
				db,
				agent,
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
					'manifest'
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
			['manifest', []]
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
		await done(runBackup('manual', { db, agent, docker, copyPanel, stack: 'shop' }));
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
		// review: the backup of one stack took the registry logins the full one leaves out
		const files = calls.find((c) => c.op === 'restic.backup')!.params as { exclude: string[] };
		expect(files.exclude).toEqual(expect.arrayContaining([...SENSITIVE_PATHS]));
		const gone = await done(runBackup('manual', { db, agent, docker, copyPanel, stack: 'gone' }));
		expect([gone.status, gone.error]).toEqual(['failed', 'stack gone not found']);
	});

	it('takes the live release along, without its modules', () => {
		// audit 2026-12-26: without the panel's records a backup could not be opened at all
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
		expect(at('**/node_modules')).toBeGreaterThan(at('!/srv/apps/shop/releases/2'));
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
		expect(calls.some((c) => c.op === 'restic.forget')).toBe(false);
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
		const one = await done(runBackup('manual', { db, agent, docker, stack: 'shop' }));
		expect(one.error).toBe('docker could not be read: docker: connect ENOENT');
	});

	it('tells the outcome and the window of the parts', () => {
		const part = (status: BackupPart['status'], at: string): BackupPart => ({
			label: at,
			status,
			startedAt: `2026-12-20T03:0${at}:00.000Z`,
			finishedAt: `2026-12-20T03:0${at}:30.000Z`
		});
		// review: a backup with unreadable files or a live database copy showed as complete
		expect(backupOutcome([part('ok', '1'), part('warning', '2')])).toBe('warning');
		expect(backupOutcome([part('ok', '1'), part('ok', '2')])).toBe('ok');
		expect(backupOutcome([part('ok', '1'), part('failed', '2')])).toBe('partial');
		expect(backupOutcome([part('failed', '1')])).toBe('failed');
		expect(partsWindow([part('ok', '3'), part('ok', '1')])).toEqual({
			from: '2026-12-20T03:01:00.000Z',
			to: '2026-12-20T03:03:30.000Z'
		});
	});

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

	// audit 2026-12-23: a repository whose disk is full failed before its run was written down;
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

	// audit 2026-12-23: any good file part counted as a good backup of the plan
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

	// audit 2026-12-23: restic ends when its packs are in the cache of the mount; the backup was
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

	// audit 2026-12-23: a check could only say "repair the index" in its log; the administrator had
	// to run restic in a shell with a password the panel does not show
	it('repairs a repository by what the check said, and says in the check what to do', async () => {
		const calls: { op: string; params: unknown }[] = [];
		const inner = fakeAgent(calls);
		const agent: AgentLike = {
			call: (op, params, options) => {
				if (op === 'restic.repair') {
					calls.push({ op, params });
					return Promise.resolve({ ok: true } as never);
				}
				if (op === 'restic.check')
					return Promise.resolve({
						ok: true,
						errors: 0,
						suggestPrune: true,
						suggestRepairIndex: true
					} as never);
				return inner.call(op, params, options);
			}
		};
		const { repo: saved } = await connectRepo(repo, '', { db, agent });
		await done(runCheck('manual', { db, agent, repoIds: [saved.id] }));
		const check = lastRun('check', db);
		expect([check?.status, check?.error]).toEqual(['warning', null]);
		expect(check?.log).toContain('Depoyu onar › Dizini yeniden oluştur');
		expect(check?.log).toContain('Depoyu onar › Kullanılmayan veriyi temizle');
		expect(checkHints({ errors: 2, suggestPrune: false, suggestRepairIndex: false })).toEqual([
			expect.stringContaining('Depoda 2 hata bulundu')
		]);
		expect(checkHints({ errors: 0, suggestPrune: false, suggestRepairIndex: false })).toEqual([]);

		calls.length = 0;
		for (const what of REPAIRS)
			expect((await done(repairRepo(saved, what, { db, agent }))).status).toBe('ok');
		expect(calls.filter((c) => c.op.startsWith('restic.')).map((c) => [c.op, c.params])).toEqual([
			['restic.repair', { repo: saved.spec, what: 'index' }],
			['restic.forget-snapshots', { repo: saved.spec, snapshots: [], prune: true }],
			['restic.repair', { repo: saved.spec, what: 'snapshots' }],
			['restic.snapshot-list', { repo: saved.spec, tags: [] }]
		]);
	});

	// audit 2026-12-26: the repaired snapshots have new ids; the backup fell to pieces
	it('keeps the parts of a backup together when a repair writes them again', async () => {
		const calls: { op: string; params: unknown }[] = [];
		const inner = fakeAgent(calls, new Set(), false);
		const again = (id: string) => `f${id.slice(1)}`;
		const agent: AgentLike = {
			call: (op, params, options) => {
				if (op !== 'restic.repair') return inner.call(op, params, options);
				made.set(
					calls,
					made
						.get(calls)!
						.map((s) =>
							s.tags.includes('manifest') ? s : { ...s, id: again(s.id), original: s.id }
						)
				);
				return Promise.resolve({ ok: true } as never);
			}
		};
		const { repo: saved } = await connectRepo(repo, '', { db, agent });
		setPlan({ ...getPlan(db), includeDocker: false }, db);
		addDatabase(db);
		expect((await done(runBackup('manual', { db, agent }))).status).toBe('ok');
		const files = made.get(calls)!.find((s) => s.tags.includes('files'))!.id;
		const [dump] = partsOf(saved.id, files, db)!;
		await done(repairRepo(saved, 'snapshots', { db, agent }));
		expect(partsOf(saved.id, files, db)).toBeNull();
		expect(partsOf(saved.id, again(files), db)).toEqual(new Set([again(dump)]));
		// it lost data: no whole backup any more
		expect(getSetStatus(saved.id, again(files), db)).toBe('partial');
		expect(listRuns(10, db).find((r) => r.kind === 'db:db1')?.snapshotId).toBe(again(dump));
	});

	// audit 2026-12-26: only the log of the job said so
	it('says in the record of a check that the rehearsal could not be done', async () => {
		const inner = fakeAgent([]);
		const agent: AgentLike = {
			call: (op, params, options) =>
				op === 'restic.check'
					? Promise.resolve({
							ok: true,
							errors: 0,
							suggestPrune: false,
							suggestRepairIndex: false
						} as never)
					: op === 'restic.snapshot-list'
						? Promise.reject(new Error('repository away'))
						: inner.call(op, params, options)
		};
		const { repo: saved } = await connectRepo(repo, '', { db, agent });
		await done(runCheck('manual', { db, agent, repoIds: [saved.id] }));
		const check = lastRun('check', db);
		expect(check?.status).toBe('warning');
		expect(check?.log).toContain('rehearsal not done: repository away');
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
		const agent: AgentLike = {
			call: (op, params, options) =>
				op === 'restic.backup'
					? new Promise((_, reject) =>
							options?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
						)
					: inner.call(op, params, options)
		};
		await two(agent);
		const job = runBackup('manual', { db, agent });
		await new Promise((r) => setTimeout(r, 30));
		expect(cancelJob(job.id)).toBe(true);
		expect((await done(job)).status).toBe('failed');
		expect(listRuns(10, db).map((r) => [r.kind, r.status, r.error])).toEqual([
			['files', 'failed', 'stopped'],
			['backup', 'failed', 'stopped']
		]);
	});

	// audit 2026-12-23: the parts were written down when the backup ended. One that was stopped
	// after its files were saved looked like a backup whose list was lost: kept for ever, with
	// every snapshot no backup names
	it('writes down the parts of a backup that is stopped, and lets them go after the next one', async () => {
		const calls: { op: string; params: unknown }[] = [];
		const inner = fakeAgent(calls);
		let hang = true;
		const agent: AgentLike = {
			call: (op, params, options) =>
				hang && op === 'restic.backup' && (params as { tags: string[] }).tags.includes('db')
					? new Promise((_, reject) =>
							options?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
						)
					: inner.call(op, params, options)
		};
		await connectRepo(repo, '', { db, agent });
		const [r] = listRepos(db);
		addDatabase(db);
		setPlan({ ...getPlan(db), includeData: false, includeDocker: false }, db);
		const job = runBackup('manual', { db, agent });
		await expect.poll(() => (made.get(calls) ?? []).length).toBe(1);
		await new Promise((wait) => setTimeout(wait, 30));
		expect(cancelJob(job.id)).toBe(true);
		expect((await done(job)).status).toBe('failed');
		const cut = made.get(calls)!.find((x) => x.tags.includes('files'))!;
		expect(getSetStatus(r.id, cut.id, db)).toBe('failed');
		// a first pass of a backup that stops apps, left by one that did not end
		made.get(calls)!.push({ ...cut, id: 'f'.repeat(64), shortId: 'ffffffff', tags: ['warm'] });

		hang = false;
		const lines: string[] = [];
		const next = runBackup('manual', { db, agent });
		observeJob(next.id, (e) => e.type === 'line' && lines.push(e.line));
		expect((await done(next)).status).not.toBe('failed');
		const left = made.get(calls)!.map((x) => x.id);
		expect(left).not.toContain(cut.id);
		expect(left).not.toContain('f'.repeat(64));
		expect(left).toHaveLength(3);
		expect(lines.join('\n')).not.toContain('the list of its parts is missing');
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

	it('writes a consistent copy of the panel database', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'atc-bk-'));
		try {
			const copy = await snapshotPanelDb(db, join(dir, 'sub', 'panel.db'));
			expect(statSync(copy).size).toBeGreaterThan(0);
			await snapshotPanelDb(db, copy); // overwrites
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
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
