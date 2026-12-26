// Moves a database to another version of its engine. A new PostgreSQL cannot read the files of an
// older one, and an engine that can changes them for good: so the data goes through a dump into a new
// volume, and the old volume stays as it was, as a database of its own. The name, the port and the
// password do not change: whatever is connected finds the new version where the old one was.
import { engineOf } from '#lib/server/databases/engines/index.js';
import { errMessage } from '#lib/shared/error-message.js';
import { fake } from '#lib/server/fake.js';
import { eq } from 'drizzle-orm';
import { encryptSecret } from '#lib/server/crypto.js';
import {
	endSwap,
	swapContainer,
	UPGRADE_FROM,
	UPGRADE_TO,
	type Upgrade
} from '#lib/server/docker/container-swap.js';
import {
	answers,
	createContainerOf,
	dataPathIn,
	dataVolume,
	pullWithProgress
} from '#lib/server/databases/containers.js';
import { createDatabase, getDatabase, secretsOf, volumeFor } from '#lib/server/databases/rows.js';
import { databaseJob, updateJobKind } from '#lib/server/databases/holds.js';
import { dumpDatabase } from '#lib/server/databases/dumps.js';
import { restoreDatabase } from '#lib/server/databases/load.js';
import type { DatabaseRow } from '#lib/server/databases/types.js';
import { agent } from '#lib/server/agent/client.js';
import { getDb, type Db, type DbOrTx } from '#lib/server/db/index.js';
import { database, dbDump } from '#lib/server/db/schema.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import { fakeAddManaged, fakeRemoveManaged } from '#lib/server/docker/docker-fake.js';
import { follow, type Job } from '#lib/server/platform/jobs.js';
import { dataPathOf, engineRepo, ENGINES, imageVersion, pgMajorOf } from '#lib/databases.js';
import * as m from '#lib/paraglide/messages.js';
import { log } from '#lib/server/log.js';

const SLOW = { timeoutMs: 120_000 };

type Deps = { db?: Db; agent?: AgentLike; waitMs?: number };

/** The old data as a database in the panel: same engine, names and password, no port, stopped. */
function keepOld(row: DatabaseRow, volume: string, db: DbOrTx): DatabaseRow {
	const made = createDatabase(
		{
			name: m
				.db_upgraded_old_name({ name: row.name, version: imageVersion(row.image) })
				.slice(0, 80),
			engine: row.engine,
			dbName: row.dbName ?? undefined,
			dbUser: row.dbUser ?? undefined,
			expose: false
		},
		db
	);
	const { password, rootPassword } = secretsOf(row);
	const own = {
		image: row.image,
		volume,
		// its data is there already
		made: true,
		passwordEnc: encryptSecret(password),
		rootPasswordEnc: rootPassword === null ? null : encryptSecret(rootPassword)
	};
	db.update(database).set(own).where(eq(database.id, made.id)).run();
	return { ...made, ...own };
}

/** The row names the new version and volume; the old data becomes a database of its own. */
function saveUpgrade(row: DatabaseRow, u: Upgrade, db: Db): DatabaseRow {
	return db.transaction((tx) => {
		const old = keepOld(row, u.oldVolume, tx);
		tx.update(database)
			.set({ image: u.image, volume: u.volume, updatedAt: new Date().toISOString() })
			.where(eq(database.id, row.id))
			.run();
		return old;
	});
}

/** Panel start: a version change whose new container runs, but whose row was not saved yet. */
export function finishUpgrade(u: Upgrade, db: Db = getDb()): void {
	const row = getDatabase(u.database, db);
	if (!row || row.volume === u.volume) return;
	const old = saveUpgrade(row, u, db);
	log.warn(
		{ database: row.id, keptAs: old.id },
		'database: an interrupted version change was finished'
	);
}

export function changeVersion(row: DatabaseRow, version: string, deps: Deps = {}): Job {
	const db = deps.db ?? getDb();
	const a = deps.agent ?? agent;
	const volume = `${volumeFor(row.id)}-${Date.now().toString(36)}`;
	const next: DatabaseRow = { ...row, image: `${engineRepo(row.engine)}:${version}`, volume };
	const save = (oldVolume: string): DatabaseRow =>
		saveUpgrade(row, { database: row.id, image: next.image, volume, oldVolume }, db);
	return databaseJob(
		row.id,
		'alone',
		updateJobKind(row.id),
		async (emit) => {
			if (fake()) {
				emit(`pulling ${next.image}`);
				const old = save(row.volume);
				fakeRemoveManaged(row.containerName, null);
				for (const r of [next, old])
					fakeAddManaged({
						name: r.containerName,
						image: r.image,
						volume: r.volume,
						port: r.port,
						containerPort: ENGINES[r.engine].port,
						labels: { 'atc.database': r.id, 'atc.engine': r.engine }
					});
				return { ok: true, keptAs: old.id };
			}
			const secrets = secretsOf(row);
			const remove = (name: string) =>
				a.call('docker.container.action', { id: name, action: 'remove', timeoutSec: 10 }, SLOW);
			const halt = async (name: string) => {
				// a clean end: the next container reads the same files
				await a.call(
					'docker.container.action',
					{ id: name, action: 'stop', timeoutSec: 60 },
					{ timeoutMs: 180_000 }
				);
				await remove(name);
			};
			const started = async (r: DatabaseRow, path: string) => {
				await createContainerOf(a, r, secrets, path);
				emit(`== waiting until ${imageVersion(r.image)} answers`);
				if (!(await answers(r, a, deps.waitMs)))
					throw new Error(`${r.image} does not answer; nothing was changed`);
			};

			await pullWithProgress(a, next.image, emit);
			const current = await a.call(
				'docker.container.inspect',
				{ id: row.containerName },
				{ timeoutMs: 20_000 }
			);
			if (current.state !== 'running') throw new Error(m.db_error_version_stopped());
			const env = current.imageEnv ?? [];
			const path = await dataPathIn(a, next);
			if (engineOf(row).filesOfMajor) {
				const { env: nextEnv = [] } = await a.call(
					'docker.image.config',
					{ image: next.image, local: true },
					{ timeoutMs: 45_000 }
				);
				const [from, to] = [pgMajorOf(env), pgMajorOf(nextEnv)].map(Number);
				if (from && to && to < from) throw new Error(m.db_error_version_older({ from, to }));
			}
			// where the running container has its data, which may not be where the panel put it
			const oldPath = dataPathOf(row.engine, env);
			const oldVolume = dataVolume(current.mounts ?? [], oldPath);
			if (oldVolume === null) throw new Error(m.db_error_version_volume());
			const from = { ...row, containerName: row.containerName + UPGRADE_FROM, port: null };
			const to = { ...next, containerName: row.containerName + UPGRADE_TO, port: null };
			let loaded = false;
			try {
				const create = async () => {
					try {
						return await move();
					} catch (e) {
						// the old container starts again on the same files: nothing else may have them open
						for (const name of [from.containerName, to.containerName])
							await halt(name).catch(() => undefined);
						throw e;
					}
				};
				const move = async () => {
					// the apps are out from here on: nothing is written that the dump would miss
					emit('== dump; apps cannot connect until the new version runs');
					await started({ ...from, volume: oldVolume }, oldPath);
					const dumped = (await follow(dumpDatabase(from, { db, agent: a }), emit)) as {
						id: number;
					};
					await halt(from.containerName);
					const dump = db.select().from(dbDump).where(eq(dbDump.id, dumped.id)).get()!;
					emit(`== load the dump into ${next.image}`);
					await started(to, path);
					await follow(restoreDatabase(to, dump, { db, agent: a, scratch: true }), emit);
					await halt(to.containerName);
					const made = await createContainerOf(a, next, secrets, path);
					if (!(await answers(next, a, deps.waitMs)))
						throw new Error(`${next.image} does not answer`);
					return made;
				};
				await swapContainer(a, { name: row.containerName, state: current.state }, create, emit, {
					db,
					upgrade: { database: row.id, image: next.image, volume, oldVolume }
				});
				loaded = true;
			} finally {
				if (!loaded) {
					emit('== the version did not change; the database runs as it did');
					await a
						.call('docker.volume.remove', { name: volume }, { timeoutMs: 60_000 })
						.catch(() => undefined);
				}
			}
			const old = save(oldVolume);
			// the row is saved: a stop of the panel from here on has nothing to put right
			await endSwap(row.containerName, db);
			// only there to be started when somebody wants to look at it; it can be made again
			await createContainerOf(a, old, secrets, oldPath, { start: false }).catch((e: unknown) =>
				emit(`${old.containerName}: ${errMessage(e)}`)
			);
			emit(`== done; the old data is kept as ${old.name}`);
			return { ok: true, keptAs: old.id };
		},
		{ exclusive: true }
	);
}
