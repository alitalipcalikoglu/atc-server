// Moves a database to another version of its engine. A new PostgreSQL cannot read the files of an
// older one, and an engine that can changes them for good: so the data goes through a dump into a new
// volume, and the old volume stays as it was, as a database of its own. The name, the port and the
// password do not change: whatever is connected finds the new version where the old one was.
import { stopAndRemove } from '#lib/server/docker/container-ops.js';
import { imageAsRun } from '#lib/server/docker/image-local.js';
import { engineOf } from '#lib/server/databases/engines/index.js';
import { errMessage } from '#lib/shared/error-message.js';
import { and, eq, isNull } from 'drizzle-orm';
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
import { database, dbBase, dbDump } from '#lib/server/db/schema.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import { follow, type Job } from '#lib/server/platform/jobs.js';
import { dataPathOf, engineRepo, imageVersion, pgMajorOf } from '#lib/databases.js';
import * as m from '#lib/paraglide/messages.js';
import { log } from '#lib/server/log.js';

type Deps = { db?: Db; agent?: AgentLike; waitMs?: number };

/** The old data as a database in the panel: same engine, names and password, no port, stopped. */
function keepOld(row: DatabaseRow, volume: string, name: string, db: DbOrTx): DatabaseRow {
	const made = createDatabase(
		{
			name: name.slice(0, 80),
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

/**
 * The row names the new version and volume; the old data becomes a database of its own, and the log
 * of its changes ends here.
 */
function saveUpgrade(
	row: DatabaseRow,
	u: Upgrade,
	db: Db,
	name: string = m.db_upgraded_old_name({ name: row.name, version: imageVersion(row.image) })
): DatabaseRow {
	return db.transaction((tx) => {
		const old = keepOld(row, u.oldVolume, name, tx);
		tx.update(dbBase)
			.set({ closedAt: new Date().toISOString() })
			.where(and(eq(dbBase.databaseId, row.id), isNull(dbBase.closedAt)))
			.run();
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

type Move = {
	a: AgentLike;
	db: Db;
	row: DatabaseRow;
	/** The same database on the new version and the new volume. */
	next: DatabaseRow;
	/** Where the running container has its data, which may not be where the panel put it. */
	oldVolume: string;
	oldPath: string;
	/** The image the old container runs, when the tag names another one by now. */
	oldImage?: string;
	/** Where the new version keeps its data. */
	path: string;
	/** The state of the container in use. */
	state: string;
	waitMs?: number;
	emit: (line: string) => void;
};

/** What the move works with, once nothing speaks against it: read from the images and the container. */
async function planMove(
	row: DatabaseRow,
	next: DatabaseRow,
	a: AgentLike,
	emit: Move['emit']
): Promise<Pick<Move, 'oldVolume' | 'oldPath' | 'path' | 'state' | 'oldImage'>> {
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
	const oldPath = dataPathOf(row.engine, env);
	const oldVolume = dataVolume(current.mounts ?? [], oldPath);
	if (oldVolume === null) throw new Error(m.db_error_version_volume());
	// A newer image of the same tag would change the old files for good, and the old container could
	// not open them when it has to come back.
	const runs = await imageAsRun(row.image, current.imageId, emit, a);
	const oldImage = runs === row.image ? undefined : runs;
	return { oldVolume, oldPath, path, state: current.state, oldImage };
}

/**
 * Dumps the old data, loads it into the new version and starts that in place of the old container,
 * which is set aside meanwhile. Whatever fails, neither copy is left running: the old container
 * starts again on the same files, and nothing else may have them open.
 */
async function moveData(ctx: Move): Promise<{ id: string }> {
	const { a, db, row, next, emit } = ctx;
	const secrets = secretsOf(row);
	const from = { ...row, containerName: row.containerName + UPGRADE_FROM, port: null };
	const to = {
		...next,
		containerName: row.containerName + UPGRADE_TO,
		port: null,
		// what is loaded is in the first copy that is taken afterwards
		rewindDays: null
	};
	// a clean end: the next container reads the same files
	const halt = (id: string) => stopAndRemove(a, id);
	const started = async (r: DatabaseRow, path: string, image?: string) => {
		await createContainerOf(a, r, secrets, path, { image });
		emit(`== waiting until ${imageVersion(r.image)} answers`);
		if (!(await answers(r, a, ctx.waitMs)))
			throw new Error(`${r.image} does not answer; nothing was changed`);
	};
	try {
		// the apps are out from here on: nothing is written that the dump would miss
		emit('== dump; apps cannot connect until the new version runs');
		await started({ ...from, volume: ctx.oldVolume }, ctx.oldPath, ctx.oldImage);
		const dumped = (await follow(dumpDatabase(from, { db, agent: a }), emit)) as { id: number };
		await halt(from.containerName);
		const dump = db.select().from(dbDump).where(eq(dbDump.id, dumped.id)).get()!;
		emit(`== load the dump into ${next.image}`);
		await started(to, ctx.path);
		await follow(restoreDatabase(to, dump, { db, agent: a, scratch: true }), emit);
		await halt(to.containerName);
		const made = await createContainerOf(a, next, secrets, ctx.path);
		if (!(await answers(next, a, ctx.waitMs))) throw new Error(`${next.image} does not answer`);
		return made;
	} catch (e) {
		for (const name of [from.containerName, to.containerName])
			await halt(name).catch(() => undefined);
		throw e;
	}
}

/** After the swap: the row follows, and the old data gets a container to look at it with. */
export async function keepAside(
	{ a, db, row, oldPath, oldImage, emit }: Omit<Move, 'next' | 'path' | 'state' | 'oldVolume'>,
	upgrade: Upgrade,
	name?: string
): Promise<DatabaseRow> {
	const old = saveUpgrade(row, upgrade, db, name);
	// the row is saved: a stop of the panel from here on has nothing to put right
	await endSwap(row.containerName, db);
	// only there to be started when somebody wants to look at it; it can be made again
	await createContainerOf(a, old, secretsOf(row), oldPath, { start: false, image: oldImage }).catch(
		(e: unknown) => emit(`${old.containerName}: ${errMessage(e)}`)
	);
	return old;
}

export function changeVersion(row: DatabaseRow, version: string, deps: Deps = {}): Job {
	const db = deps.db ?? getDb();
	const a = deps.agent ?? agent;
	const volume = `${volumeFor(row.id)}-${Date.now().toString(36)}`;
	const next: DatabaseRow = { ...row, image: `${engineRepo(row.engine)}:${version}`, volume };
	return databaseJob(
		row.id,
		'alone',
		updateJobKind(row.id),
		async (emit) => {
			await pullWithProgress(a, next.image, emit);
			const move = {
				...(await planMove(row, next, a, emit)),
				a,
				db,
				row,
				next,
				emit,
				waitMs: deps.waitMs
			};
			const upgrade = { database: row.id, image: next.image, volume, oldVolume: move.oldVolume };
			await swapContainer(
				a,
				{ name: row.containerName, state: move.state },
				() => moveData(move),
				emit,
				{ db, upgrade }
			).catch(async (e: unknown) => {
				await a
					.call('docker.volume.remove', { name: volume }, { timeoutMs: 60_000 })
					.catch(() => undefined);
				emit('== the version did not change; waiting until the old one answers');
				// started is not running: this said that all was as before, whatever the old one did
				if (!(await answers(row, a, deps.waitMs).catch(() => false)))
					throw new Error(m.db_error_version_back({ error: errMessage(e) }), { cause: e });
				emit('== the database runs as it did');
				throw e;
			});
			const old = await keepAside(move, upgrade);
			emit(`== done; the old data is kept as ${old.name}`);
			return { ok: true, keptAs: old.id };
		},
		{ exclusive: true }
	);
}
