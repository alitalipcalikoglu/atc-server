import { beforeEach, describe, expect, it, vi } from 'vitest';

type Call = (op: string, params: unknown) => Promise<unknown>;
const state = vi.hoisted((): { call: Call } => ({ call: () => Promise.resolve({}) }));
vi.mock('#lib/server/config.js', async (importActual) => ({
	config: {
		...(await importActual<typeof import('#lib/server/config.js')>()).config,
		APP_KEY: Buffer.alloc(32, 7).toString('base64'),
		DATA_DIR: `${process.env.TMPDIR ?? '/tmp'}/atc-restore-database-test`
	}
}));
vi.mock('#lib/server/agent/client.js', () => ({
	agent: { call: (op: string, params: unknown) => state.call(op, params) }
}));

import type { AgentLike } from '#lib/server/agent/client.js';
import type { Archive } from './archive.js';
import { createDatabase, getDatabase } from '#lib/server/databases/rows.js';
import {
	databaseBack,
	destroyDatabase,
	provisionDatabase,
	rebuildDatabase,
	syncDataVolumes,
	withDataVolume
} from '#lib/server/databases/containers.js';
import { DUMPS_DIR } from '#lib/server/databases/dumps.js';
import { loadsWhole } from '#lib/server/databases/load.js';
import { restoreDatabase } from '#lib/server/databases/load.js';
import type { DatabaseRow, DumpRow } from '#lib/server/databases/types.js';
import { database, dbDump } from '#lib/server/db/schema.js';
import { untilDone } from '#lib/server/platform/jobs.js';
import { type Db } from '#lib/server/db/index.js';
import { restoreDatabaseItem } from '#lib/server/backup/restore-database.js';
import { takeAway } from '#lib/server/backup/restore-docker-steps.js';
import type { RestoreContext } from './restore-context.js';
import { takeBack } from './restore-journal.js';
import { Undo } from '#lib/server/backup/undo.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import type { ResticSnapshot } from '#lib/shared/agent/ops.js';
import { testDb } from '#lib/server/db/db-testing.js';

type Container = {
	labels: Record<string, string>;
	state: 'running' | 'exited';
	volume: string;
	health: string;
};
let db: Db;
let row: DatabaseRow;
let containers: Map<string, Container>;
let calls: string[];
let fail: Record<string, Error>;

/** Where the image of the databases of these tests has its data. */
const DATA = '/var/lib/postgresql/data';
const notFound = (name: string) => new AgentError('not_found', `no such container: ${name}`);
const agent = {
	call: (op: string, params: Record<string, unknown>) => {
		const text = (v: unknown) => (typeof v === 'string' ? v : '');
		const id =
			text(params.id) || text(params.name) || text(params.image) || text([params.paths].flat()[0]);
		calls.push(`${op} ${text(params.action)} ${id}`.replace(/ +/g, ' ').trim());
		if (fail[op]) return Promise.reject(fail[op]);
		const c = containers.get(id);
		switch (op) {
			case 'docker.containers':
				return Promise.resolve({
					containers: [...containers].map(([name, x]) => ({ name, labels: x.labels }))
				});
			case 'docker.volumes':
				return Promise.resolve({
					volumes: [...new Set([...containers.values()].map((x) => x.volume))].map((name) => ({
						name
					}))
				});
			case 'docker.container.inspect':
				if (!c) return Promise.reject(notFound(id));
				return Promise.resolve({
					name: id,
					state: c.state,
					labels: c.labels,
					health: c.health,
					imageEnv: ['PGDATA=/var/lib/postgresql/data'],
					mounts: [{ type: 'volume', source: c.volume, destination: DATA }]
				});
			case 'docker.container.action':
				if (!c) return Promise.reject(notFound(id));
				if (params.action === 'remove') containers.delete(id);
				else c.state = params.action === 'start' ? 'running' : 'exited';
				return Promise.resolve({ ok: true });
			case 'docker.container.rename': {
				if (!c) return Promise.reject(notFound(id));
				const to = String(params.name);
				if (containers.has(to)) return Promise.reject(new AgentError('conflict', 'name in use'));
				containers.delete(id);
				containers.set(to, c);
				return Promise.resolve({ ok: true });
			}
			case 'docker.container.create': {
				const name = String(params.name);
				if (containers.has(name)) return Promise.reject(new AgentError('conflict', 'name in use'));
				containers.set(name, {
					labels: params.labels as Record<string, string>,
					state: 'running',
					volume: (params.volumes as { name: string }[])[0].name,
					health: 'healthy'
				});
				return Promise.resolve({ id: name });
			}
			default:
				return Promise.resolve({ ok: true });
		}
	}
} as unknown as AgentLike;

const own = (volume: string, patch: Partial<Container> = {}): Container => ({
	labels: { 'atc.database': row.id, 'atc.engine': row.engine },
	state: 'running',
	volume,
	health: 'healthy',
	...patch
});
/** A database that was set up once, as every one in a backup was. */
function setUp(into: Db): DatabaseRow {
	const made = createDatabase({ name: 'Shop', engine: 'postgres', expose: false }, into);
	into.update(database).set({ made: true }).run();
	return { ...made, made: true };
}
const names = () => [...containers.keys()].sort();
const did = (op: string) => calls.filter((c) => c.startsWith(op));

beforeEach(() => {
	db = testDb();
	row = setUp(db);
	containers = new Map();
	calls = [];
	fail = {};
	state.call = (op, params) => agent.call(op as never, params as never);
});

// regression: the container in use was removed, then the image pulled. With the registry out
// of reach neither the restored nor the old database came up, and the journal that waited kept
// every other restore from starting
describe('a database restored from a backup', () => {
	const ctxOf = (undo: Undo): RestoreContext => {
		const saved = testDb();
		setUp(saved);
		const snapshot = {
			id: 'dump1',
			tags: ['db', `db:${row.id}`],
			time: '2026-12-20T02:00:00Z',
			hostname: 'h',
			paths: ['/shop.sql']
		} as unknown as ResticSnapshot;
		return {
			archive: { db: saved, secret: (v: string) => v } as unknown as Archive,
			db,
			a: agent,
			restic: agent,
			repo: { spec: {} } as RestoreContext['repo'],
			snapshots: [snapshot],
			actor: 'admin',
			newerImages: false,
			stamp: '20261224',
			emit: () => undefined,
			undo,
			finish: [],
			runners: {} as RestoreContext['runners']
		};
	};

	it('leaves the one in use alone when the image cannot be pulled', async () => {
		containers.set(row.containerName, own(row.volume));
		fail['docker.image.pull'] = new Error('registry: i/o timeout');
		await expect(restoreDatabaseItem(ctxOf(new Undo()), row.id)).rejects.toThrow('i/o timeout');
		expect(did('docker.container.action')).toEqual([]);
		expect(did('docker.container.rename')).toEqual([]);
		expect(containers.get(row.containerName)?.state).toBe('running');
	});

	it('sets the old container aside, and brings that very one back without a pull when the load fails', async () => {
		containers.set(row.containerName, own(row.volume));
		const undo = new Undo(null, (step, done) =>
			takeBack(step, agent, db, undefined, undefined, done)
		);
		const ctx = ctxOf(undo);
		// the dump does not load
		fail['docker.exec'] = new Error('pg_restore: error');
		fail['docker.exec.file'] = fail['docker.exec'];
		await expect(restoreDatabaseItem(ctx, row.id)).rejects.toThrow(/pg_restore/);
		const aside = `${row.containerName}-before-20261224`;
		expect(names()).toEqual([row.containerName, aside].sort());
		expect(containers.get(aside)).toMatchObject({ state: 'exited', volume: row.volume });
		// the registry goes away before the restore is taken back
		const pulls = did('docker.image.pull').length;
		fail['docker.image.pull'] = new Error('registry: i/o timeout');
		expect(await undo.rollback(() => undefined)).toEqual([]);
		expect(did('docker.image.pull')).toHaveLength(pulls);
		expect(names()).toEqual([row.containerName]);
		expect(containers.get(row.containerName)).toMatchObject({
			state: 'running',
			volume: row.volume
		});
	});
});

// regression: PostgreSQL's own format was loaded table by table, so a load that ended half
// way left a part dropped and a part loaded; and nothing saved what a load that no transaction
// holds was about to replace
describe('a dump loaded into a database in use', () => {
	const head = (content: string, binary = false) => {
		const call = agent.call.bind(agent);
		state.call = (op, params) =>
			op === 'fs.read'
				? Promise.resolve({
						content: binary ? Buffer.from(content, 'latin1').toString('base64') : content,
						binary
					})
				: op === 'docker.exec'
					? (calls.push(`docker.exec ${(params as { cmd: string[] }).cmd[0]}`), fail['docker.exec'])
						? Promise.reject(fail['docker.exec'])
						: Promise.resolve({ exitCode: 0, bytes: 10 })
					: call(op as never, params as never);
		return {
			call: (op: string, params: unknown) => state.call(op, params)
		} as unknown as AgentLike;
	};
	const dumpOf = (r: DatabaseRow): DumpRow => ({
		id: 1,
		databaseId: r.id,
		path: '/x/in.sql',
		size: 1,
		status: 'ok',
		error: null,
		createdAt: '2026-12-24T00:00:00.000Z',
		finishedAt: null
	});
	const dumps = () => db.select().from(dbDump).all();

	it('knows which dumps load all or nothing', async () => {
		const maria = createDatabase({ name: 'M', engine: 'mariadb', expose: false }, db);
		const dump = { path: '/x/in' };
		expect(await loadsWhole(head('PGDMP\x01\x0e\x00', true), row, dump)).toBe(true);
		expect(await loadsWhole(head('CREATE TABLE a (id int);'), row, dump)).toBe(true);
		expect(await loadsWhole(head('--\n-- PostgreSQL database cluster dump\n--'), row, dump)).toBe(
			false
		);
		// compressed: nothing says what is in it
		expect(await loadsWhole(head('\x1f\x8b\x08\x00', true), row, dump)).toBe(false);
		expect(await loadsWhole(head('anything'), maria, dump)).toBe(false);
	});

	it('saves what is there before a load that cannot be taken back', async () => {
		const a = head('-- PostgreSQL database cluster dump');
		await untilDone(() => restoreDatabase(row, dumpOf(row), { db, agent: a }));
		// the dump of what was there, then the load
		expect(did('docker.exec')).toHaveLength(2);
		expect(dumps().map((d) => d.status)).toEqual(['ok']);
	});

	// found by the real test: the name of a dump says the second it was taken in, and the copy
	// saved before a load wrote over the dump of the same second, the one about to be loaded
	it('never saves that copy over another dump', async () => {
		const a = head('-- PostgreSQL database cluster dump');
		const now = () => new Date('2026-12-24T06:44:51.000Z');
		for (let i = 0; i < 3; i++)
			await untilDone(() => restoreDatabase(row, dumpOf(row), { db, agent: a, now }));
		const paths = dumps().map((d) => d.path.split('/').at(-1));
		expect(paths).toEqual([
			'load-20261224T064451Z.dump',
			'load-20261224T064451Z-2.dump',
			'load-20261224T064451Z-3.dump'
		]);
	});

	it('loads nothing when that copy cannot be taken, unless asked to', async () => {
		const a = head('-- PostgreSQL database cluster dump');
		fail['docker.exec'] = new AgentError('no_space', 'no space left on the disk');
		await expect(
			untilDone(() => restoreDatabase(row, dumpOf(row), { db, agent: a }))
		).rejects.toThrow(/no space left/);
		// only the dump was tried: the load never began
		expect(did('docker.exec')).toHaveLength(1);
		expect(dumps().map((d) => d.status)).toEqual(['failed']);
		delete fail['docker.exec'];
		calls = [];
		await untilDone(() => restoreDatabase(row, dumpOf(row), { db, agent: a, safety: false }));
		expect(did('docker.exec')).toHaveLength(1);
		expect(did('fs.read')).toEqual([]);
	});

	it('takes no copy for a load that is all or nothing, or into a database made for it', async () => {
		await untilDone(() => restoreDatabase(row, dumpOf(row), { db, agent: head('PGDMP', true) }));
		const a = head('-- PostgreSQL database cluster dump');
		await untilDone(() => restoreDatabase(row, dumpOf(row), { db, agent: a, scratch: true }));
		expect(did('docker.exec')).toHaveLength(2);
		expect(dumps()).toEqual([]);
	});
});

// regression: a PostgreSQL made before 1.33.1 has its data in an unnamed volume; the record
// named the panel's own, which a restore removed and a take-back mounted, empty
describe('a database whose data is in another volume than its record names', () => {
	const unnamed = 'f'.repeat(64);

	it('gets its record put right from its container, while that one is there', async () => {
		containers.set(row.containerName, own(unnamed));
		expect((await withDataVolume(row, agent, db)).volume).toBe(unnamed);
		expect(getDatabase(row.id, db)?.volume).toBe(unnamed);
		// nothing to read once the container is gone: the record stays as it is
		containers.clear();
		expect((await withDataVolume(getDatabase(row.id, db)!, agent, db)).volume).toBe(unnamed);
	});

	it('is put right for all of them when the panel starts', async () => {
		containers.set(row.containerName, own(unnamed));
		expect(await syncDataVolumes(agent, db)).toBe(1);
		expect(await syncDataVolumes(agent, db)).toBe(0);
	});

	it('loses that volume, not the one of the record, when it is deleted with its data', async () => {
		containers.set(row.containerName, own(unnamed));
		await destroyDatabase(row, { removeVolume: true }, db, agent);
		expect(calls).toContain(`docker.volume.remove ${unnamed}`);
		expect(calls).not.toContain(`docker.volume.remove ${row.volume}`);
	});
});

// regression: a step that made the old container again failed on its name whenever that
// container was still there, at every start of the panel
describe('the step that brings the container of a database back', () => {
	const back = (aside?: string) =>
		databaseBack(row.id, row.containerName, aside, { agent, db, waitMs: 0 });
	const aside = 'atc-db-shop-before-1';

	it('gives the one set aside its name again, in place of what the restore made', async () => {
		containers.set(aside, own(row.volume, { state: 'exited' }));
		containers.set(row.containerName, own(`${row.volume}-1`));
		await back(aside);
		expect(names()).toEqual([row.containerName]);
		expect(containers.get(row.containerName)).toMatchObject({
			state: 'running',
			volume: row.volume
		});
		expect(did('docker.image.pull')).toEqual([]);
		// a second run (the panel ended during the first) finds it back and only asks it
		calls = [];
		await back(aside);
		expect(did('docker.container.action')).toEqual([]);
		expect(did('docker.container.create')).toEqual([]);
	});

	it('starts the one that was only stopped when the panel ended', async () => {
		containers.set(row.containerName, own(row.volume, { state: 'exited' }));
		await back(aside);
		expect(containers.get(row.containerName)?.state).toBe('running');
		expect(did('docker.container.create')).toEqual([]);
	});

	it('runs for a journal of an older release: a container still there is started, not made again', async () => {
		containers.set(row.containerName, own(row.volume, { state: 'exited' }));
		const step = { label: 'old database', op: 'db-provision' as const, id: row.id };
		await takeBack(step, agent, db);
		await takeBack(step, agent, db);
		expect(containers.get(row.containerName)?.state).toBe('running');
		expect(did('docker.container.create')).toEqual([]);
	});

	it('makes it again from the record when nothing is left of it', async () => {
		await back(aside);
		expect(containers.get(row.containerName)).toMatchObject({ volume: row.volume });
		expect(did('docker.image.pull')).toHaveLength(1);
	});

	it('replaces a half-made one on another volume, and never touches a container that is not its own', async () => {
		containers.set(row.containerName, own(`${row.volume}-1`));
		await back();
		expect(containers.get(row.containerName)).toMatchObject({ volume: row.volume });

		containers.set(row.containerName, own(row.volume, { labels: {} }));
		await expect(back(aside)).rejects.toThrow(/not the one of this database/);
		expect(names()).toEqual([row.containerName]);
	});

	it('says so when the database does not answer, and can be run again', async () => {
		containers.set(row.containerName, own(row.volume, { state: 'exited', health: 'starting' }));
		await expect(back()).rejects.toThrow(/does not answer/);
		containers.get(row.containerName)!.health = 'healthy';
		await back();
		expect(getDatabase(row.id, db)?.containerName).toBe(row.containerName);
	});
});

// regression: a container that could not be stopped or removed was passed over; the step
// after it failed on "the name is in use" and the true reason was nowhere
describe('taking a container away for a restore', () => {
	const ctx = (lines: string[]) => ({ a: agent, emit: (l: string) => void lines.push(l) });

	it('is done when the container is gone, and when there was none', async () => {
		containers.set('atc-db-x', own('v'));
		const lines: string[] = [];
		await takeAway(ctx(lines), 'atc-db-x');
		expect(names()).not.toContain('atc-db-x');
		await takeAway(ctx(lines), 'atc-db-x');
		expect(lines).toEqual([]);
	});

	it('says why a container was not removed, and stops there', async () => {
		containers.set('atc-db-x', own('v'));
		fail['docker.container.action'] = new AgentError('exec_failed', 'driver failed to remove');
		const lines: string[] = [];
		await expect(takeAway(ctx(lines), 'atc-db-x')).rejects.toThrow(
			'atc-db-x was not removed: driver failed to remove'
		);
		expect(lines).toEqual(['-- atc-db-x was not stopped: driver failed to remove']);
	});
});

// regression: both removals passed their failure over and the record went all the same. The
// container started again with Docker, held its port, and was listed nowhere
describe('a database that is deleted', () => {
	const destroy = (opts: { forget?: boolean } = {}) =>
		destroyDatabase(row, { removeVolume: true, dumps: true, ...opts }, db, agent);
	const dump = () =>
		db
			.insert(dbDump)
			.values({
				databaseId: row.id,
				path: '/var/lib/atc-server/dumps/shop/1.dump',
				status: 'ok',
				createdAt: '2026-12-26T00:00:00Z'
			})
			.run();

	it('keeps its record and its backups while Docker does not answer', async () => {
		dump();
		containers.set(row.containerName, own(row.volume));
		fail['docker.container.inspect'] = new AgentError('unavailable', 'connect ECONNREFUSED');
		await expect(destroy()).rejects.toThrow('ECONNREFUSED');
		expect(getDatabase(row.id, db)).toBeDefined();
		expect(did('fs.delete')).toEqual([]);
		// a volume another container uses
		fail = { 'docker.volume.remove': new AgentError('conflict', 'volume is in use') };
		await expect(destroy()).rejects.toThrow('volume is in use');
		expect(getDatabase(row.id, db)).toBeDefined();
		// what is not there any more is gone: the next try ends it
		fail = { 'docker.volume.remove': new AgentError('not_found', 'no such volume') };
		await destroy();
		expect(getDatabase(row.id, db)).toBeUndefined();
		// regression: the folder of its backups stayed behind, empty
		expect(did('fs.delete').at(-1)).toBe(`fs.delete ${DUMPS_DIR()}/${row.id}`);
	});

	it('is given up when the admin asks for that', async () => {
		fail['docker.container.action'] = new AgentError('unavailable', 'connect ECONNREFUSED');
		fail['docker.volume.remove'] = fail['docker.container.action'];
		await destroy({ forget: true });
		expect(getDatabase(row.id, db)).toBeUndefined();
	});
});

// regression: a database whose image did not come was said to have lost its data, and could
// not be tried again
describe('the first setup of a database', () => {
	beforeEach(() => {
		db.update(database).set({ made: false }).run();
		row = getDatabase(row.id, db)!;
	});
	const again = () =>
		untilDone(() =>
			rebuildDatabase(getDatabase(row.id, db)!, {
				db,
				agent,
				waitMs: 0,
				containers: () => Promise.resolve([])
			})
		);

	it('is tried again after its image did not come', async () => {
		fail['docker.image.pull'] = new AgentError('exec_failed', 'toomanyrequests');
		await expect(again()).rejects.toThrow('toomanyrequests');
		expect(getDatabase(row.id, db)?.made).toBe(false);
		fail = {};
		await again();
		expect(names()).toEqual([row.containerName]);
		expect(getDatabase(row.id, db)?.made).toBe(true);
	});

	it('does not start on a volume from before it, but on one of its own earlier try', async () => {
		const volume = (created: string) => {
			state.call = (op, params) =>
				op === 'docker.volumes'
					? Promise.resolve({ volumes: [{ name: row.volume, created }] })
					: agent.call(op as never, params as never);
		};
		const via = { call: (op: string, params: unknown) => state.call(op, params) } as never;
		const provision = () => untilDone(() => provisionDatabase(row, { db, agent: via, waitMs: 0 }));
		volume('2020-01-01T00:00:00Z');
		await expect(provision()).rejects.toThrow(row.volume);
		expect(did('docker.container.create')).toEqual([]);
		// Docker writes whole seconds, the record has parts of them
		volume(`${row.createdAt.slice(0, 19)}Z`);
		await provision();
		expect(names()).toEqual([row.containerName]);
	});
});
