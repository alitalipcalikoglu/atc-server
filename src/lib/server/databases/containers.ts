// The container of a managed database: made, made again, updated and removed, always on its volume.
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { dataPathOf, ENGINES, pgMajorOf } from '#lib/databases.js';
import * as m from '#lib/paraglide/messages.js';
import { agent } from '#lib/server/agent/client.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import { removeGone } from '#lib/server/platform/remove-files.js';
import { testConnection } from '#lib/server/databases/connection.js';
import { deleteDump, dumpDatabase, DUMPS_DIR, listDumps } from '#lib/server/databases/dumps.js';
import { LOG_DIR } from '#lib/server/databases/engines/rewind-parts.js';
import { logFolder, makeLogFolder, rewindFolder } from '#lib/server/databases/rewind-files.js';
import { engineOf } from '#lib/server/databases/engines/index.js';
import { databaseJob, provisionJobKind, updateJobKind } from '#lib/server/databases/holds.js';
import {
	allocateDbPort,
	busyDbPorts,
	deleteDatabaseRow,
	getDatabase,
	listDatabases,
	recordedPorts,
	secretsOf
} from '#lib/server/databases/rows.js';
import type { DatabaseRow } from '#lib/server/databases/types.js';
import { type Db, getDb } from '#lib/server/db/index.js';
import { database } from '#lib/server/db/schema.js';
import { bringPublicImage, imageAsRun } from '#lib/server/docker/image-local.js';
import { swapContainer } from '#lib/server/docker/container-swap.js';
import { listContainers } from '#lib/server/docker/docker.js';
import { log } from '#lib/server/log.js';
import { follow, type Job, settled } from '#lib/server/platform/jobs.js';
import { notThere } from '#lib/shared/agent/protocol.js';
import { errMessage } from '#lib/shared/error-message.js';
import { eq } from 'drizzle-orm';

/** Pulls the image and creates + starts the container as a job (pulling takes minutes). */
export async function pullWithProgress(
	a: AgentLike,
	image: string,
	emit: (line: string) => void
): Promise<void> {
	emit(`pulling ${image}`);
	await bringPublicImage(image, emit, { via: a });
}

/** Creates (and starts) the container of a database on its volume; `path` is where its data is. */
export async function createContainerOf(
	a: AgentLike,
	row: DatabaseRow,
	secrets: { password: string; rootPassword: string | null },
	path: string,
	/** `image`: the id of the image to make it from, when that is not the one the tag names now. */
	opts: {
		appendonly?: boolean;
		start?: boolean;
		labels?: Record<string, string>;
		image?: string;
		/** Runs this instead of the server as it usually is (a recovery, `rewind-restore.ts`). */
		cmd?: string[];
		binds?: { source: string; target: string; readOnly: boolean }[];
	} = {}
): Promise<{ id: string }> {
	const log = !opts.cmd && row.rewindDays !== null && engineOf(row).rewind !== undefined;
	if (log) await makeLogFolder(a, row);
	const spec = engineOf(row).container(row, secrets, { ...opts, log });
	return a.call(
		'docker.container.create',
		{
			name: row.containerName,
			image: opts.image ?? row.image,
			env: spec.env,
			// guarded, it must not come up with the server: another one may run it by then
			restartPolicy: row.guard ? 'no' : 'unless-stopped',
			cmd: opts.cmd ?? spec.cmd,
			labels: {
				...(opts.labels ?? { 'atc.database': row.id, 'atc.engine': row.engine }),
				// the name the id stands for: the list shows it, and its newer copy as an update
				...(opts.image ? { 'atc.image': row.image } : {})
			},
			ports: row.port
				? [{ container: ENGINES[row.engine].port, host: row.port, proto: 'tcp' }]
				: [],
			volumes: [{ name: row.volume, path }],
			binds: log
				? [{ source: logFolder(row), target: LOG_DIR, readOnly: false }]
				: (opts.binds ?? []),
			tmpfs: spec.scratch,
			nofile: 65536,
			...(row.memoryMb ? { memoryBytes: row.memoryMb * 1024 ** 2 } : {}),
			healthcheck: spec.healthcheck,
			start: opts.start ?? true
		},
		{ timeoutMs: 180_000 }
	);
}

const PORT_TAKEN = /port is already allocated|address already in use|failed to bind/i;
/**
 * Makes the container of a new database. When its port turns out to be somebody else's (taken since
 * it was chosen, or by something that listens on another address), once more on the next free one:
 * making it again by hand chose the same port every time.
 */
async function createOnFreePort(
	theDb: () => Db,
	a: AgentLike,
	row: DatabaseRow,
	path: string,
	emit: (line: string) => void
): Promise<{ id: string }> {
	try {
		return await createContainerOf(a, row, secretsOf(row), path);
	} catch (e) {
		if (row.port === null || !PORT_TAKEN.test(errMessage(e))) throw e;
		const db = theDb();
		const used = [...recordedPorts(db), row.port];
		const port = allocateDbPort([...used, ...(await busyDbPorts(used))]);
		db.update(database).set({ port }).where(eq(database.id, row.id)).run();
		emit(`-- port ${row.port} is in use by something else on this server; ${port} instead`);
		return createContainerOf(a, { ...row, port }, secretsOf(row), path);
	}
}

/**
 * A volume of that name from before this database was asked for holds somebody's data, made with a
 * password nobody here knows: a new server started on it answered no login. One
 * made since then is of an earlier try of this database.
 */
async function refuseForeignVolume(a: AgentLike, row: DatabaseRow): Promise<void> {
	const { volumes } = await a.call('docker.volumes', {}, { timeoutMs: 60_000 });
	const there = volumes.find((v) => v.name === row.volume);
	// Docker writes whole seconds
	const second = (at: string): number => Math.floor(Date.parse(at) / 1000);
	if (there && !(there.created !== null && second(there.created) >= second(row.createdAt)))
		throw new Error(m.db_error_volume_taken({ volume: row.volume }));
}

/** Why this server cannot run the engine at all; null when it can. */
export async function processorMissing(
	engine: DatabaseRow['engine'],
	cpuinfo: () => Promise<string> = () => readFile('/proc/cpuinfo', 'utf8')
): Promise<string | null> {
	const driver = engineOf({ engine });
	if (!driver.runsOn) return null;
	return driver.runsOn(await cpuinfo().catch(() => ''))
		? null
		: m.db_error_processor({ engine: ENGINES[engine].label });
}

export function provisionDatabase(
	row: DatabaseRow,
	/** `pulled`: the image is here already (a restore gets it before it stops anything). */
	deps: { db?: Db; agent?: AgentLike; waitMs?: number; pulled?: boolean } = {}
): Job {
	const a = deps.agent ?? agent;
	return databaseJob(
		row.id,
		'alone',
		provisionJobKind(row.id),
		async (emit) => {
			const setUp = (): void =>
				void (deps.db ?? getDb())
					.update(database)
					.set({ made: true })
					.where(eq(database.id, row.id))
					.run();
			const missing = await processorMissing(row.engine);
			if (missing) throw new Error(missing);
			if (!row.made) await refuseForeignVolume(a, row);
			await a.call('docker.network.ensure', { name: 'atc' }, { timeoutMs: 60_000 });
			if (!deps.pulled) await pullWithProgress(a, row.image, emit);
			const r = await createOnFreePort(
				() => deps.db ?? getDb(),
				a,
				row,
				await dataPathIn(a, row),
				emit
			);
			emit(`started ${row.containerName} (${r.id})`);
			setUp();
			// the first start sets the data directory up; a dump or an app would fail until then
			emit('== waiting until it answers');
			if (!(await answers(row, a, deps.waitMs)))
				throw new Error(`${row.name} started but does not answer; see the log of its container`);
			// The health check takes a refused login for an answer: a first start that stopped half way
			// left a database without the app's account, called done. Data that was there before may
			// have another password by now, which is said and no more.
			const refused = await signInRefused(row, a, deps.waitMs);
			if (refused !== null) {
				if (!row.made) throw new Error(m.db_error_first_sign_in({ error: refused }));
				emit(`-- ${m.db_note_sign_in({ error: refused })}`);
			}
			emit('== done');
			return { ok: true, id: r.id };
		},
		{ exclusive: true }
	);
}

/** What the database says to the app's own login; null when it is let in. Asked a few times. */
async function signInRefused(
	row: DatabaseRow,
	a: AgentLike,
	waitMs = 1000
): Promise<string | null> {
	for (let i = 1; ; i++) {
		const { login, detail } = await testConnection(row, a);
		if (login) return null;
		if (i === 5) return detail ?? '-';
		await sleep(waitMs);
	}
}

/** A container by its name; null when there is none. */
export const containerNamed = (a: AgentLike, name: string) =>
	a.call('docker.container.inspect', { id: name }, { timeoutMs: 20_000 }).catch((e: unknown) => {
		if (notThere(e)) return null;
		throw e;
	});

/**
 * The container of a database as it was before a restore that did not end: the one the restore set
 * aside (`aside`) gets its name back and is started. No image is pulled for that, so it comes back
 * with the registry out of reach, and with the release it ran (before: the old one was
 * removed and made again from its tag). Safe to run again: a container that is back already is
 * started and asked; one that is gone (removed by hand, a journal of before 1.62.7) is made again
 * from the record.
 */
export async function databaseBack(
	id: string,
	name: string,
	aside: string | undefined,
	deps: { agent?: AgentLike; db?: Db; waitMs?: number; emit?: (line: string) => void } = {}
): Promise<void> {
	const a = deps.agent ?? agent;
	const emit = deps.emit ?? (() => undefined);
	const row = getDatabase(id, deps.db ?? getDb());
	const ours = (c: { labels: Record<string, string> }) => c.labels['atc.database'] === id;
	const drop = async (container: string) => {
		for (const action of ['stop', 'remove'] as const)
			await a.call(
				'docker.container.action',
				{ id: container, action, timeoutSec: 60 },
				{ timeoutMs: 180_000 }
			);
	};
	const old = aside ? await containerNamed(a, aside) : null;
	let there = await containerNamed(a, name);
	// only a container the panel made for this database is ever taken away
	if (there && !ours(there))
		throw new Error(`the container ${name} is not the one of this database; it was left alone`);
	if (old && aside) {
		if (!ours(old)) throw new Error(`the container ${aside} is not the one of this database`);
		// what the restore put in its place
		if (there) await drop(name);
		emit(`-- ${aside} is ${name} again`);
		await a.call('docker.container.rename', { id: aside, name }, { timeoutMs: 60_000 });
		there = await containerNamed(a, name);
	} else if (there && row && !there.mounts.some((mount) => mount.source === row.volume)) {
		// on another volume than the record names: the half-made one of the restore
		await drop(name);
		there = null;
	}
	if (!there) {
		if (row)
			await follow(provisionDatabase(row, { db: deps.db, agent: a, waitMs: deps.waitMs }), emit);
		return;
	}
	if (there.state !== 'running')
		await a.call(
			'docker.container.action',
			{ id: name, action: 'start', timeoutSec: 60 },
			{ timeoutMs: 180_000 }
		);
	if (!(await answers({ containerName: name }, a, deps.waitMs)))
		throw new Error(`${name} started but does not answer; see the log of its container`);
}

/** Where the image of the database, which is here already, keeps its data. */
export async function dataPathIn(
	a: AgentLike,
	row: Pick<DatabaseRow, 'engine' | 'image'>,
	runs: string | null = null
): Promise<string> {
	if (!engineOf(row).filesOfMajor) return dataPathOf(row.engine, []);
	const { env = [] } = await a.call(
		'docker.image.config',
		{ image: row.image, local: true },
		{ timeoutMs: 45_000 }
	);
	const major = pgMajorOf(env);
	// another major starts an empty cluster beside the old one: the data moves through a dump
	if (runs !== null && major !== null && major !== runs)
		throw new Error(m.db_error_major({ from: runs, to: major }));
	return dataPathOf(row.engine, env);
}

/**
 * The volume mounted where the data is. Databases made before 1.33.1 from PostgreSQL 17 or older
 * have it in an unnamed volume beside the one of the panel; from then on that one is theirs.
 */
export const dataVolume = (
	mounts: readonly { type: string; source: string; destination: string }[],
	path: string
): string | null =>
	mounts.find((x) => x.type === 'volume' && x.destination === path)?.source ?? null;

/**
 * The record of a database with the volume its data really is in. Read from its container, so it
 * has to be asked while that one is there: once the container is gone nothing names an unnamed
 * volume any more. Audit 2026-12-23: only a rebuild from the panel put the record right; a restore
 * or a deletion went by the record, and left the data of such a database behind or without it.
 */
export async function withDataVolume(
	row: DatabaseRow,
	a: AgentLike = agent,
	db: Db = getDb()
): Promise<DatabaseRow> {
	const current = await containerNamed(a, row.containerName);
	if (!current) return row;
	const volume = dataVolume(current.mounts, dataPathOf(row.engine, current.imageEnv));
	if (volume === null || volume === row.volume) return row;
	log.warn(
		{ database: row.id, volume, was: row.volume },
		'database: the record named another volume'
	);
	db.update(database).set({ volume }).where(eq(database.id, row.id)).run();
	return { ...row, volume };
}

/** Panel start: every record names the volume its data is in; returns how many were put right. */
export async function syncDataVolumes(a: AgentLike = agent, db: Db = getDb()): Promise<number> {
	let fixed = 0;
	for (const row of listDatabases(db)) {
		const now = await withDataVolume(row, a, db).catch(() => row);
		if (now.volume !== row.volume) fixed++;
	}
	return fixed;
}

/** What every step of a job on one database works with. */
export type DbWork = {
	db: Db;
	a: AgentLike;
	row: DatabaseRow;
	secrets: { password: string; rootPassword: string | null };
	emit: (line: string) => void;
};

/**
 * Replaces the container on the same volume with the environment and command `next` and `secrets`
 * call for (a short outage): used when identifiers, the port or a key/value store's password change.
 */
export async function recreateContainer(
	{ db, a, row, secrets, emit }: DbWork,
	/**
	 * `next`: the database as it is to be, when something of it changes.
	 * `volume`: the data is put on this one, which is written to the record once it runs there.
	 * `newImage`: the image the tag names now is wanted (an update); otherwise the container is made
	 * from the very image it runs.
	 */
	{
		next = row,
		...opts
	}: { next?: DatabaseRow; appendonly?: boolean; volume?: string; newImage?: boolean } = {}
): Promise<string> {
	emit(`== recreating ${row.containerName}`);
	const current = await a.call(
		'docker.container.inspect',
		{ id: row.containerName },
		{ timeoutMs: 20_000 }
	);
	const path = await dataPathIn(a, next, pgMajorOf(current.imageEnv ?? []));
	const had = dataVolume(current.mounts ?? [], path) ?? next.volume;
	const volume = opts.volume ?? had;
	if (!opts.volume && volume !== next.volume) {
		emit(`-- the data is in the volume ${volume}; it stays there`);
		db.update(database).set({ volume }).where(eq(database.id, row.id)).run();
	}
	// A change of port, of names or of the password is no update. The tag may name a newer image by
	// now (pulled for another stack, or by an update that failed at its dump): made from the tag, the
	// database would start on that one without a dump, and MariaDB upgrades its files by itself.
	const runs = opts.newImage ? next.image : await imageAsRun(next.image, current.imageId, emit, a);
	const image = runs === next.image ? undefined : runs;
	const create = () =>
		createContainerOf(a, { ...next, volume }, secrets, path, {
			appendonly: opts.appendonly,
			image
		});
	const r = await swapContainer(
		a,
		{ name: row.containerName, state: current.state },
		create,
		emit,
		{
			db
		}
	);
	if (opts.volume) db.update(database).set({ volume }).where(eq(database.id, row.id)).run();
	emit(`started ${next.containerName} (${r.id})`);
	return had;
}

/**
 * Makes the container of a database again after somebody removed it: the data is in its volume. With
 * the volume gone or empty nothing is made, since an empty database would look like a working one.
 */
export function rebuildDatabase(
	row: DatabaseRow,
	deps: { db?: Db; agent?: AgentLike; waitMs?: number; containers?: typeof listContainers } = {}
): Job {
	const a = deps.agent ?? agent;
	return databaseJob(
		row.id,
		'alone',
		updateJobKind(row.id),
		async (emit) => {
			const all = await (deps.containers ?? listContainers)(true);
			if (all.some((c) => c.name === row.containerName)) throw new Error(m.db_error_not_lost());
			// never set up (its image did not come): there is no data to look for, it is tried again
			if (!row.made) {
				await follow(provisionDatabase(row, deps), emit);
				return { ok: true };
			}
			const { volumes } = await a.call('docker.volumes', {}, { timeoutMs: 60_000 });
			const volume = volumes.find((v) => v.name === row.volume);
			if (!volume) throw new Error(m.db_error_volume_gone({ volume: row.volume }));
			await pullWithProgress(a, row.image, emit);
			const { env = [] } = await a.call(
				'docker.image.config',
				{ image: row.image, local: true },
				{ timeoutMs: 45_000 }
			);
			const mark = engineOf(row).dataMark(dataPathOf(row.engine, env), pgMajorOf(env));
			if (mark !== null)
				await a
					.call('fs.stat', { path: `${volume.mountpoint}/${mark}` }, { timeoutMs: 20_000 })
					.catch((e: unknown) => {
						throw new Error(m.db_error_volume_empty({ volume: row.volume }), { cause: e });
					});
			await follow(provisionDatabase(row, deps), emit);
			return { ok: true };
		},
		{ exclusive: true }
	);
}

const HEALTH_TRIES = 180;
/** Waits until the health check of the database's container passes; false when it never does. */
export async function answers(
	row: Pick<DatabaseRow, 'containerName'>,
	a: AgentLike = agent,
	waitMs = 1000
): Promise<boolean> {
	for (let i = 0; i < HEALTH_TRIES; i++) {
		const { health } = await a.call(
			'docker.container.inspect',
			{ id: row.containerName },
			{ timeoutMs: 20_000 }
		);
		if (health === 'healthy') return true;
		await sleep(waitMs);
	}
	return false;
}

/**
 * Pulls the image again and, when it changed, recreates the container from it on the same volume.
 * A dump is taken first: a newer engine may rewrite its files so that the old one cannot read them.
 */
export function upgradeDatabase(
	row: DatabaseRow,
	deps: { db?: Db; agent?: AgentLike; containers?: typeof listContainers; waitMs?: number } = {}
): Job {
	const a = deps.agent ?? agent;
	const own = async () =>
		(await (deps.containers ?? listContainers)(true)).find((c) => c.name === row.containerName);
	return databaseJob(
		row.id,
		'alone',
		updateJobKind(row.id),
		async (emit) => {
			await pullWithProgress(a, row.image, emit);
			const current = await own();
			if (!current) throw new Error(`${row.containerName} not found`);
			if (!current.imageUpdate) {
				emit('== already up to date');
				return { ok: true, changed: false };
			}
			if (current.state !== 'running')
				throw new Error('start the database first: a dump is needed');
			emit('== dump before the update');
			const dump = dumpDatabase(row, { db: deps.db, agent: deps.agent });
			await settled(dump.id, 24 * 60 * 60_000);
			if (dump.status !== 'ok')
				throw new Error(`nothing was changed, the dump failed: ${dump.error}`);
			const { path } = dump.result as { path: string };
			emit(path);
			await recreateContainer(
				{ db: deps.db ?? getDb(), a, row, secrets: secretsOf(row), emit },
				{ newImage: true }
			);
			emit('== waiting until it answers');
			if (!(await answers(row, a, deps.waitMs)))
				throw new Error(`the new version does not answer; the dump taken before it: ${path}`);
			emit('== done');
			return { ok: true, changed: true };
		},
		{ exclusive: true }
	);
}

/**
 * Removes the container, the volume and the record. What Docker says it does not have is gone; any
 * other answer keeps the record. With both failures passed over, a Docker that did not answer left
 * the container behind: it started again later, held its port, and was listed nowhere.
 * `forget` gives the record up all the same. `dumps`: its backups go too, last, so a
 * database that could not be removed keeps them.
 */
export async function destroyDatabase(
	row: DatabaseRow,
	opts: { removeVolume: boolean; forget?: boolean; dumps?: boolean },
	db: Db = getDb(),
	a: AgentLike = agent
): Promise<void> {
	// asked before the container goes: afterwards nothing says where its data was
	const failed = (e: unknown): void => {
		if (opts.forget || notThere(e)) return;
		throw new Error(m.db_error_delete({ why: errMessage(e) }), { cause: e });
	};
	// its timer would go on without a container to stop
	if (row.guard)
		await a
			.call('docker.fence', { name: row.containerName, seconds: null }, { timeoutMs: 60_000 })
			.catch(failed);
	if (opts.removeVolume)
		row = await withDataVolume(row, a, db).catch((e: unknown) => (failed(e), row));
	await a
		.call(
			'docker.container.action',
			{ id: row.containerName, action: 'remove', timeoutSec: 10 },
			{ timeoutMs: 120_000 }
		)
		.catch(failed);
	if (opts.removeVolume)
		await a.call('docker.volume.remove', { name: row.volume }, { timeoutMs: 60_000 }).catch(failed);
	if (engineOf(row).rewind) await removeGone(a, rewindFolder(row.id), { recursive: true });
	if (opts.dumps) {
		for (const dump of listDumps(row.id, 10_000, db)) await deleteDump(dump, db, a);
		await removeGone(a, `${DUMPS_DIR()}/${row.id}`, { recursive: true });
	}
	deleteDatabaseRow(row.id, db);
}
