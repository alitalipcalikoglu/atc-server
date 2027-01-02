// Puts a database back to a chosen moment: a container of its own gets the copy from before that
// moment and plays the log of changes on a new volume, while the database goes on. Only what came
// out whole becomes a new database beside it, or takes its place; the data it had then stays as a
// database of its own.
import { eq } from 'drizzle-orm';
import { dataPathOf } from '#lib/databases.js';
import * as m from '#lib/paraglide/messages.js';
import { agent, type AgentLike } from '#lib/server/agent/client.js';
import { runSteps } from '#lib/server/databases/changes.js';
import {
	answers,
	containerNamed,
	createContainerOf,
	dataPathIn,
	dataVolume,
	provisionDatabase,
	pullWithProgress
} from '#lib/server/databases/containers.js';
import { keepAside } from '#lib/server/databases/database-upgrade.js';
import { engineOf } from '#lib/server/databases/engines/index.js';
import { BASE_DIR, LOG_DIR } from '#lib/server/databases/engines/rewind-parts.js';
import {
	copyJobKind,
	databaseJob,
	restoreJobKind,
	shareDatabase
} from '#lib/server/databases/holds.js';
import { RESTORING_LABEL, sweepRdbRestores } from '#lib/server/databases/load.js';
import {
	baseFor,
	listBases,
	type RewindDeps,
	rewindOf,
	runIn,
	takeBase,
	whileRead
} from '#lib/server/databases/rewind.js';
import { baseFolder, logFolder } from '#lib/server/databases/rewind-files.js';
import {
	createDatabase,
	deleteDatabaseRow,
	generatePassword,
	listDatabases,
	secretsOf,
	volumeFor
} from '#lib/server/databases/rows.js';
import type { BaseRow, DatabaseRow } from '#lib/server/databases/types.js';
import { type Db, getDb } from '#lib/server/db/index.js';
import { database } from '#lib/server/db/schema.js';
import { stopAndRemove } from '#lib/server/docker/container-ops.js';
import { swapContainer } from '#lib/server/docker/container-swap.js';
import { imageAsRun } from '#lib/server/docker/image-local.js';
import { follow, type Job, runningJob } from '#lib/server/platform/jobs.js';
import { formatDateTime } from '#lib/format.js';
import { notThere } from '#lib/shared/agent/protocol.js';
import { errMessage } from '#lib/shared/error-message.js';

type Work = {
	db: Db;
	a: AgentLike;
	/** The database whose copy and log are read. */
	row: DatabaseRow;
	base: BaseRow;
	until: Date;
	emit: (line: string) => void;
	waitMs?: number;
};

const restoringName = (row: DatabaseRow): string => `${row.containerName}-restoring`;

/** The image the copy was taken with; its tag when that one is not on this server any more. */
async function imageOf({ a, base, emit }: Work): Promise<string> {
	if (base.imageId !== null) {
		const here = await a
			.call('docker.image.config', { image: base.imageId, local: true }, { timeoutMs: 20_000 })
			.then(
				() => true,
				() => false
			);
		if (here) return imageAsRun(base.image, base.imageId, emit, a);
	}
	await pullWithProgress(a, base.image, emit);
	return base.image;
}

/**
 * What was written a moment ago is in the log too. False when nobody can say so: a database that is
 * down may have kept its newest changes to itself. The log of a volume that is not in use any more
 * ended with it.
 */
async function closeLog({ a, row, base, emit }: Work): Promise<boolean> {
	// the log of this copy ended before: what is written now is not read
	if (base.closedAt !== null) return true;
	if ((await containerNamed(a, row.containerName))?.state !== 'running') return false;
	emit('== everything until now is written to the log');
	await runIn(a, row.containerName, 'close the log', rewindOf(row).mark(row, secretsOf(row)));
	return true;
}

/**
 * Fills the volume of `target`, a database that does not run yet, with the data as it was, under the
 * names and the password of `target`.
 */
async function fill(
	w: Work,
	target: DatabaseRow,
	image: string,
	logClosed: boolean
): Promise<void> {
	const { a, row, base, until, emit } = w;
	const rewind = rewindOf(row);
	const before = { dbName: base.dbName, dbUser: base.dbUser };
	const secrets = secretsOf(row);
	const helper: DatabaseRow = {
		...row,
		...before,
		image,
		containerName: restoringName(target),
		volume: target.volume,
		port: null,
		rewindDays: null
	};
	const path = await dataPathIn(a, helper);
	const labels = { [RESTORING_LABEL]: target.id };
	const up = async (): Promise<void> => {
		if (!(await answers(helper, a, w.waitMs))) throw new Error(`${base.image} does not answer`);
	};
	emit(`== a copy of ${row.name} on the new volume ${target.volume}`);
	try {
		await createContainerOf(a, helper, secrets, path, {
			labels,
			cmd: rewind.helper,
			binds: [
				{ source: logFolder({ id: row.id, volume: base.volume }), target: LOG_DIR, readOnly: true },
				{ source: baseFolder(row.id), target: BASE_DIR, readOnly: true }
			]
		});
		await rewind.recover({
			row: before,
			secrets,
			base: base.path.slice(base.path.lastIndexOf('/') + 1),
			until,
			emit,
			ready: up,
			complete: logClosed,
			binlogEnd: (from) =>
				a.call(
					'rewind.binlogEnd',
					{
						folder: logFolder({ id: row.id, volume: base.volume }),
						from,
						until: Math.floor(until.getTime() / 1000)
					},
					{ timeoutMs: 30 * 60_000 }
				),
			run: async (label, command, stdin) => {
				emit(`== ${label}`);
				const { lines } = await runIn(
					...([a, helper.containerName, label, command] as const),
					stdin ? { stdinFile: base.path } : { grows: true }
				);
				for (const line of lines) if (line.startsWith('-- ')) emit(line);
				return lines;
			}
		});
		await stopAndRemove(a, helper.containerName);
		// as a server like any other: it comes up on its files, and gets the names and the password
		await createContainerOf(a, helper, secrets, path, { labels });
		await up();
		const engine = engineOf(row);
		await runSteps(
			a,
			helper,
			[
				// the log may hold a change of names, from after the copy: those of now are there then
				...engine.rename(row, target, secrets, generatePassword()),
				...engine.rename(before, target, secrets, generatePassword()),
				...engine.setPassword(target, secrets, secretsOf(target).password)
			],
			emit
		);
		await stopAndRemove(a, helper.containerName);
	} catch (e) {
		await stopAndRemove(a, helper.containerName, () => undefined).catch(() => undefined);
		throw e;
	}
}

const dropVolume = (a: AgentLike, name: string) =>
	a.call('docker.volume.remove', { name }, { timeoutMs: 60_000 }).catch(() => undefined);

const newVolume = (id: string): string => `${volumeFor(id)}-${Date.now().toString(36)}`;

/** Why a database cannot go back to this moment; null when it can. */
export function momentProblem(row: DatabaseRow, at: Date, deps: RewindDeps = {}): string | null {
	const now = (deps.now ?? (() => new Date()))();
	if (at > now) return m.rewind_error_future();
	return baseFor(listBases(row.id, deps.db), at) ? null : m.rewind_error_no_copy();
}

const workOf = (row: DatabaseRow, until: Date, deps: RewindDeps): Omit<Work, 'emit'> => {
	const db = deps.db ?? getDb();
	const base = baseFor(listBases(row.id, db), until);
	if (!base) throw new Error(m.rewind_error_no_copy());
	return { db, a: deps.agent ?? agent, row, base, until, waitMs: deps.waitMs };
};

/** The database as it was at that moment, as a new one beside it. */
export function rewindToNew(
	row: DatabaseRow,
	until: Date,
	name: string,
	deps: RewindDeps = {}
): { row: DatabaseRow; job: Job } {
	const work = workOf(row, until, deps);
	const { db, a, base } = work;
	const made = createDatabase(
		{
			name,
			engine: row.engine,
			dbName: base.dbName ?? undefined,
			dbUser: base.dbUser ?? undefined,
			expose: row.port !== null
		},
		db
	);
	// the server's own account is the one in the copy
	const own = {
		image: base.image,
		volume: newVolume(made.id),
		rootPasswordEnc: row.rootPasswordEnc,
		memoryMb: row.memoryMb
	};
	db.update(database).set(own).where(eq(database.id, made.id)).run();
	const target = { ...made, ...own };
	try {
		const job = databaseJob(
			target.id,
			'alone',
			copyJobKind(target.id),
			async (emit, signal) => {
				try {
					const w = { ...work, emit };
					await whileRead(row.id, () =>
						shareDatabase(row.id, signal, async () => {
							const closed = await closeLog(w);
							await fill(w, target, await imageOf(w), closed);
						})
					);
				} catch (e) {
					// nothing of it is worth looking at
					await dropVolume(a, target.volume);
					deleteDatabaseRow(target.id, db);
					throw e;
				}
				// its data is whole from here on: a start that fails is tried again on it
				db.update(database).set({ made: true }).where(eq(database.id, target.id)).run();
				await follow(provisionDatabase({ ...target, made: true }, deps), emit);
				return { ok: true };
			},
			{ exclusive: true }
		);
		return { row: target, job };
	} catch (e) {
		deleteDatabaseRow(target.id, db);
		throw e;
	}
}

/**
 * New databases a panel that ended was still filling (`rewindToNew`): set up again, one of them
 * would be an empty server under the name of the old data. Their volume has a name of its own.
 */
export async function sweepRewinds(a: AgentLike = agent, db: Db = getDb()): Promise<number> {
	// the helpers first, with their volumes: both ways back leave the same kind
	let removed = await sweepRdbRestores(a);
	for (const row of listDatabases(db)) {
		if (row.made || row.volume === volumeFor(row.id) || runningJob(copyJobKind(row.id))) continue;
		if (await containerNamed(a, row.containerName)) continue;
		await a
			.call('docker.volume.remove', { name: row.volume }, { timeoutMs: 60_000 })
			.catch((e: unknown) => {
				if (!notThere(e)) throw e;
			});
		deleteDatabaseRow(row.id, db);
		removed++;
	}
	return removed;
}

/** The database itself goes back; what it holds now is kept as a database of its own. */
export function rewindInPlace(row: DatabaseRow, until: Date, deps: RewindDeps = {}): Job {
	const work = workOf(row, until, deps);
	const { db, a, base } = work;
	const next: DatabaseRow = { ...row, image: base.image, volume: newVolume(row.id) };
	return databaseJob(
		row.id,
		'alone',
		restoreJobKind(row.id),
		async (emit) => {
			const w = { ...work, emit };
			const current = await a.call(
				'docker.container.inspect',
				{ id: row.containerName },
				{ timeoutMs: 20_000 }
			);
			const oldPath = dataPathOf(row.engine, current.imageEnv);
			const oldVolume = dataVolume(current.mounts, oldPath) ?? row.volume;
			const runs = await imageAsRun(row.image, current.imageId, emit, a);
			const upgrade = { database: row.id, image: next.image, volume: next.volume, oldVolume };
			try {
				const image = await whileRead(row.id, async () => {
					const closed = await closeLog(w);
					const from = await imageOf(w);
					await fill(w, next, from, closed);
					return from;
				});
				emit('== it takes the place of the database; apps cannot connect until it runs');
				await swapContainer(
					a,
					{ name: row.containerName, state: current.state },
					async () => {
						const made = await createContainerOf(
							...([a, next, secretsOf(next), await dataPathIn(a, { ...next, image })] as const),
							image === next.image ? {} : { image }
						);
						if (!(await answers(next, a, deps.waitMs)))
							throw new Error(`${next.image} does not answer`);
						return made;
					},
					emit,
					{ db, upgrade }
				);
			} catch (e) {
				// in use only when the swap went through, and then the engine refuses to remove it
				await dropVolume(a, next.volume);
				throw e;
			}
			const old = await keepAside(
				{ a, db, row, oldPath, oldImage: runs === row.image ? undefined : runs, emit },
				upgrade,
				m.rewind_old_name({ name: row.name, date: formatDateTime(new Date().toISOString()) })
			);
			// from here on a new log is written, which begins with a copy of its own
			await takeBase({ db, a, row: next, emit }, deps).catch((e: unknown) =>
				emit(`-- ${errMessage(e)}`)
			);
			emit(`== done; the data of before is kept as ${old.name}`);
			return { ok: true, keptAs: old.id };
		},
		{ exclusive: true }
	);
}
