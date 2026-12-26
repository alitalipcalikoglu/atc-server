// Loads a dump into a managed database, or into a new one beside it.
import { setTimeout as sleep } from 'node:timers/promises';
import { engineRepo, ENGINES, imageVersion } from '#lib/databases.js';
import * as m from '#lib/paraglide/messages.js';
import { agent } from '#lib/server/agent/client.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import {
	containerNamed,
	createContainerOf,
	provisionDatabase,
	recreateContainer
} from '#lib/server/databases/containers.js';
import { isUploaded, takeDump } from '#lib/server/databases/dumps.js';
import { engineOf } from '#lib/server/databases/engines/index.js';
import { cliOf, isKeyValue, rdbRestoreScript } from '#lib/server/databases/engines/key-value.js';
import { copyJobKind, databaseJob, restoreJobKind } from '#lib/server/databases/holds.js';
import {
	createDatabase,
	deleteDatabaseRow,
	secretsOf,
	volumeFor
} from '#lib/server/databases/rows.js';
import type { DatabaseRow, DumpRow } from '#lib/server/databases/types.js';
import { type Db, getDb } from '#lib/server/db/index.js';
import { database } from '#lib/server/db/schema.js';
import { fake } from '#lib/server/fake.js';
import { follow, type Job } from '#lib/server/platform/jobs.js';
import { AgentError, UNLIMITED_MS } from '#lib/shared/agent/protocol.js';
import { errMessage } from '#lib/shared/error-message.js';
import { eq } from 'drizzle-orm';

/** Whether a dump loads all or nothing (see `DatabaseEngine.loadsWhole`). */
export const loadsWhole = (
	a: AgentLike,
	row: Pick<DatabaseRow, 'engine'>,
	dump: Pick<DumpRow, 'path'>
): Promise<boolean> =>
	engineOf(row).loadsWhole(() => a.call('fs.read', { path: dump.path, maxBytes: 2048 }));

export function restoreDatabase(
	row: DatabaseRow,
	dump: DumpRow,
	/**
	 * `scratch`: the database holds nothing yet (it was made for this load), so a key/value file is
	 * loaded on the volume it has; one in use is loaded into a copy first.
	 */
	deps: {
		db?: Db;
		agent?: AgentLike;
		scratch?: boolean;
		/** False: load a dump that cannot be taken back without saving what is there first. */
		safety?: boolean;
		now?: () => Date;
	} = {}
): Job {
	const a = deps.agent ?? agent;
	const secrets = secretsOf(row);
	const rc = engineOf(row).load(row, secrets, isUploaded(dump));
	return databaseJob(
		row.id,
		'alone',
		restoreJobKind(row.id),
		async (emit) => {
			if (!rc) {
				await (deps.scratch ? loadRdbInPlace : restoreRdb)(
					deps.db ?? getDb(),
					a,
					row,
					secrets,
					dump,
					emit
				);
				emit('== done');
				return { ok: true };
			}
			// A load that cannot be taken back as a whole, or a file from elsewhere (it may hold one
			// table, and takes the place of all): what is there now is saved first, and without that
			// copy nothing is loaded. Audit 2026-12-23: the window only advised it.
			const checked = deps.scratch || deps.safety === false || fake();
			if (!checked && (isUploaded(dump) || !(await loadsWhole(a, row, dump)))) {
				emit('== saving the database as it is first');
				try {
					const kept = await takeDump(row, { ...deps, auto: 'load' }, emit);
					emit(`== saved as ${kept.path}`);
				} catch (e) {
					throw new Error(m.db_error_safety_dump({ why: errMessage(e) }), { cause: e });
				}
			}
			emit(`$ load ${dump.path} into ${row.containerName}`);
			if (fake()) return { ok: true };
			const r = await a
				.call(
					'docker.exec',
					{
						id: row.containerName,
						cmd: rc.cmd,
						env: rc.env,
						stdinFile: dump.path,
						gunzip: true,
						timeoutMs: UNLIMITED_MS
					},
					{
						timeoutMs: UNLIMITED_MS,
						onEvent: (e, d) => e === 'log' && emit(String((d as { line: string }).line))
					}
				)
				.catch((e: unknown) => {
					// the disk guard refused it or stopped it: say what state the database is in
					if (e instanceof AgentError && e.code === 'no_space')
						emit(
							'== no room on the disk: a load that had begun was stopped in the middle, and the database may hold only part of the dump. Make room, then load the dump again.'
						);
					throw e;
				});
			if (r.exitCode !== 0) throw new Error(`restore exited with ${r.exitCode}`);
			emit('== done');
			return { ok: true };
		},
		{ exclusive: true }
	);
}

/**
 * Loads a dump into a new database next to the one it came from: same engine and inner names
 * (a MariaDB dump names its database), its own container, volume, port and password. The source is
 * never touched. When the load fails the new database stays, to look at or delete.
 */
export function restoreToNewDatabase(
	source: DatabaseRow,
	dump: DumpRow,
	name: string,
	deps: { agent?: AgentLike; db?: Db; waitMs?: number; version?: string } = {}
): { row: DatabaseRow; job: Job } {
	const db = deps.db ?? getDb();
	const made = createDatabase(
		{
			name,
			engine: source.engine,
			dbName: source.dbName ?? undefined,
			dbUser: source.dbUser ?? undefined,
			expose: source.port !== null
		},
		db
	);
	// the exact image of the source unless another version was asked for
	const image =
		deps.version && deps.version !== imageVersion(source.image)
			? `${engineRepo(source.engine)}:${deps.version}`
			: source.image;
	db.update(database).set({ image }).where(eq(database.id, made.id)).run();
	const row = { ...made, image };
	try {
		const job = databaseJob(
			row.id,
			'alone',
			copyJobKind(row.id),
			async (emit) => {
				await follow(provisionDatabase(row, deps), emit);
				emit(`== load the backup into ${row.name}`);
				await follow(restoreDatabase(row, dump, { ...deps, scratch: true }), emit);
				return { ok: true };
			},
			{ exclusive: true }
		);
		return { row, job };
	} catch (err) {
		deleteDatabaseRow(row.id, db);
		throw err;
	}
}

/** The commands a restore of a key/value store sends to the server in the container `name`. */
function rdbServer(
	a: AgentLike,
	row: Pick<DatabaseRow, 'engine'>,
	name: string,
	secrets: { password: string },
	emit: (line: string) => void
) {
	if (!isKeyValue(row.engine)) throw new Error(`${row.engine} is no key/value store`);
	const bin = cliOf(row.engine);
	const cli = `${bin} --no-auth-warning`;
	const dataPath = ENGINES[row.engine].dataPath;
	const env = [`REDISCLI_AUTH=${secrets.password}`];
	const exec = async (
		label: string | null,
		cmd: string[],
		stdinFile?: string,
		quiet = false
	): Promise<string[]> => {
		if (label) emit(`== ${label}`);
		if (fake())
			return [
				'PONG',
				'aof_enabled:1',
				'aof_rewrite_in_progress:0',
				'aof_rewrite_scheduled:0',
				'aof_last_bgrewrite_status:ok'
			];
		const lines: string[] = [];
		const r = await a.call(
			'docker.exec',
			{ id: name, cmd, env, stdinFile, timeoutMs: UNLIMITED_MS },
			{
				timeoutMs: UNLIMITED_MS,
				onEvent: (e, d) => {
					if (e !== 'log') return;
					const line = String((d as { line: string }).line);
					lines.push(line);
					if (!quiet) emit(line);
				}
			}
		);
		if (r.exitCode !== 0) throw new Error(`${label ?? cmd.join(' ')}: exited with ${r.exitCode}`);
		return lines;
	};
	return {
		/** Nothing is written from here on, and the file is put where the next start reads it. */
		put: async (file: string) => {
			await exec('disable appendonly and save points', [
				'sh',
				'-c',
				`${cli} CONFIG SET appendonly no && ${cli} CONFIG SET save ""`
			]);
			await exec(
				`write ${dataPath}/dump.rdb from ${file}`,
				['sh', '-c', rdbRestoreScript(dataPath)],
				file
			);
		},
		/** Waits until the server answers; gives up at once when its container keeps ending. */
		up: async (why: string) => {
			for (let i = 0; ; i++) {
				const pong = await exec(null, [bin, '--no-auth-warning', 'PING'], undefined, true).catch(
					() => []
				);
				if (pong.some((l) => l.includes('PONG'))) return;
				// a server that ended over the file is started again and again: no use waiting a minute
				const state = i >= 5 && !fake() ? (await containerNamed(a, name))?.state : 'running';
				if (i >= 60 || (state !== 'running' && state !== 'created')) throw new Error(why);
				await sleep(1000);
			}
		},
		/** Turns AOF on again and waits until what was loaded is written to it. */
		persist: async () => {
			await exec('re-enable appendonly', [
				bin,
				'--no-auth-warning',
				'CONFIG',
				'SET',
				'appendonly',
				'yes'
			]);
			for (let i = 0; ; i++) {
				const info = await exec(
					null,
					[bin, '--no-auth-warning', 'INFO', 'persistence'],
					undefined,
					true
				);
				const has = (text: string) => info.some((l) => l.startsWith(text));
				if (
					has('aof_enabled:1') &&
					has('aof_rewrite_in_progress:0') &&
					has('aof_rewrite_scheduled:0')
				) {
					if (!has('aof_last_bgrewrite_status:ok'))
						throw new Error('AOF rewrite after the restore failed');
					return;
				}
				if (i >= 600) throw new Error('AOF rewrite after the restore did not finish');
				await sleep(1000);
			}
		}
	};
}

/**
 * Redis/Valkey read dump.rdb only when AOF is off, and rewrite their files on shutdown. So: stop
 * them from writing, swap the file, start once without AOF (loads the RDB), turn AOF back on and
 * wait for its rewrite, then come back to the normal command line. On the volume the server has:
 * only for one that holds nothing yet (a copy being made, a version change, a restore from a
 * backup into a new volume).
 */
async function loadRdbInPlace(
	db: Db,
	a: AgentLike,
	row: DatabaseRow,
	secrets: { password: string; rootPassword: string | null },
	dump: DumpRow,
	emit: (line: string) => void
): Promise<void> {
	const server = rdbServer(a, row, row.containerName, secrets, emit);
	await server.put(dump.path);
	await recreateContainer(db, a, row, row, secrets, emit, { appendonly: false });
	emit('== waiting for the server');
	await server.up('server did not come back after the restore');
	await server.persist();
	await recreateContainer(db, a, row, row, secrets, emit);
}

/** Marks the copy a key/value store is loaded into before it takes the place of the one in use. */
export const RDB_RESTORE_LABEL = 'atc.database.restoring';

/**
 * Removes the copies a restore of a key/value store left when the panel ended in the middle of it,
 * with their volumes: the database in use was never touched by them. `id`: of one database only.
 */
export async function sweepRdbRestores(a: AgentLike = agent, id?: string): Promise<number> {
	if (fake()) return 0;
	const { containers } = await a.call(
		'docker.containers',
		{ all: true, managed: false },
		{ timeoutMs: 20_000 }
	);
	let removed = 0;
	for (const c of containers) {
		const of = c.labels[RDB_RESTORE_LABEL];
		if (!of || (id && of !== id)) continue;
		const detail = await containerNamed(a, c.name);
		for (const action of ['stop', 'remove'] as const)
			await a
				.call(
					'docker.container.action',
					{ id: c.name, action, timeoutSec: 30 },
					{ timeoutMs: 120_000 }
				)
				.catch(() => undefined);
		for (const mount of detail?.mounts ?? [])
			if (mount.type === 'volume' && mount.source.startsWith(`${volumeFor(of)}-`))
				await a
					.call('docker.volume.remove', { name: mount.source }, { timeoutMs: 60_000 })
					.catch(() => undefined);
		removed++;
	}
	return removed;
}

/**
 * A file loaded into a key/value store that is in use. It goes into a copy of the server on a new
 * volume first (see `loadRdbInPlace` for the steps); only when the copy read it and wrote its AOF
 * does the database move to that volume (one short outage), and the old volume goes after that.
 * Audit 2026-12-23: this ran on the volume in use, where a file that did not load, or a panel that
 * ended between the steps, left the old keys deleted or the server without persistence.
 */
async function restoreRdb(
	db: Db,
	a: AgentLike,
	row: DatabaseRow,
	secrets: { password: string; rootPassword: string | null },
	dump: DumpRow,
	emit: (line: string) => void
): Promise<void> {
	// the stand-in has no volumes to tell apart
	if (fake()) return loadRdbInPlace(db, a, row, secrets, dump, emit);
	const copy: DatabaseRow = {
		...row,
		containerName: `${row.containerName}-restoring`,
		volume: `${volumeFor(row.id)}-${Date.now().toString(36)}`,
		// reached by nobody but this restore
		port: null
	};
	const server = rdbServer(a, row, copy.containerName, secrets, emit);
	const act = (action: 'stop' | 'remove' | 'restart') =>
		a.call(
			'docker.container.action',
			{ id: copy.containerName, action, timeoutSec: 60 },
			{ timeoutMs: 180_000 }
		);
	const dropVolume = (name: string) =>
		a.call('docker.volume.remove', { name }, { timeoutMs: 60_000 }).catch(() => undefined);
	try {
		// what an earlier try that was cut short left
		await sweepRdbRestores(a, row.id);
		emit(`== a copy of ${row.name} on the new volume ${copy.volume}`);
		await createContainerOf(a, copy, secrets, ENGINES[row.engine].dataPath, {
			appendonly: false,
			labels: { [RDB_RESTORE_LABEL]: row.id }
		});
		await server.up('the copy of the server did not start');
		await server.put(dump.path);
		// it does not save when it stops (told so above) and reads the file when it starts
		await act('restart');
		emit('== waiting for the server');
		await server.up(
			'the server did not come up with this file; the database in use was not changed'
		);
		await server.persist();
		// stopped in its own time: what it holds is in the volume, which stays
		await act('stop');
		await act('remove');
		// only now is the database in use touched; a container that does not start there brings
		// the old one back on its own volume
		const old = await recreateContainer(db, a, row, row, secrets, emit, { volume: copy.volume });
		if (old !== copy.volume) await dropVolume(old);
	} catch (err) {
		await act('stop').catch(() => undefined);
		await act('remove').catch(() => undefined);
		// in use only when the database moved to it, and then the engine refuses to remove it
		await dropVolume(copy.volume);
		throw err;
	}
}
