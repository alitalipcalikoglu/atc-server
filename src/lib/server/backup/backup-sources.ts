// What a backup reads, and how it is read whole: SQLite files copied beside, a stopped database
// started for its dump, the databases and volumes of a Docker source, the first pass before a stop.
import { stillBecause } from '#lib/server/databases/elsewhere.js';
import { getDatabase } from '#lib/server/databases/rows.js';
import { partLabel } from '#lib/server/backup/part-labels.js';
import { setTimeout as sleep } from 'node:timers/promises';
import type { OpParams } from '#lib/shared/agent/ops.js';
import { notThere, UNLIMITED_MS } from '#lib/shared/agent/protocol.js';
import { PARTIAL_TAG } from '#lib/backups.js';
import { formatBytes } from '#lib/format.js';
import { openRepo } from '#lib/server/backup/backup-connect.js';
import {
	askOf,
	dumpName,
	dumpStdin,
	OTHER_SCHEMAS_SCRIPT,
	otherSchemas,
	serviceTag,
	sourceTag,
	type DockerDatabase,
	type DockerSource
} from '#lib/server/backup/backup-docker.js';
import { forgetStarted, noteStarted } from '#lib/server/databases/started-for-dump.js';
import { ownerTag } from '#lib/server/backup/backup-owner.js';
import { getRepo, keepsItself, type BackupRepo } from '#lib/server/backup/backup-repos.js';
import {
	INCONSISTENT_TAG,
	message,
	progressLines,
	WARM_TAG,
	type Run
} from '#lib/server/backup/backup-runs.js';
import { SQLITE_COPIES } from '#lib/server/backup/backup-selection.js';
import type { BackupWriter } from '#lib/server/backup/backup-writer.js';
import { answers } from '#lib/server/databases/containers.js';
import { assertAnswers, DUMP_STALL_MS } from '#lib/server/databases/standstill.js';
import type { DatabaseRow } from '#lib/server/databases/types.js';
import { imageMarks, imageToSave, SAVED_IMAGE } from '#lib/server/images/image-saved.js';
import { log } from '#lib/server/log.js';

/**
 * Runs `work` with whole copies of the SQLite files in use under `where` beside them; `notes` names
 * the ones that could not be copied. The copies take room only while they are read.
 */
export async function withSqlite<T>(
	{ a, signal, emit }: Run,
	where: Pick<OpParams<'sqlite.copies'>, 'roots' | 'exclude' | 'keep'>,
	work: (copies: string[], notes: string[]) => Promise<T>
): Promise<T> {
	if (where.roots.length === 0) return work([], []);
	const target = SQLITE_COPIES();
	const r = await a
		.call('sqlite.copies', { ...where, target }, { timeoutMs: UNLIMITED_MS, signal })
		.catch((e: unknown) => {
			signal.throwIfAborted();
			return { files: [{ path: where.roots.join(' '), bytes: 0, error: message(e) }] };
		});
	const good = r.files.filter((f) => f.error === undefined);
	if (good.length > 0)
		emit(
			`${good.length} SQLite files copied whole (${formatBytes(good.reduce((n, f) => n + f.bytes, 0))})`
		);
	try {
		return await work(
			good.length > 0 ? [target] : [],
			r.files.filter((f) => f.error !== undefined).map((f) => `SQLite ${f.path}: ${f.error}`)
		);
	} finally {
		if (good.length > 0)
			await a
				.call('fs.delete', { paths: [target], recursive: true }, { timeoutMs: UNLIMITED_MS })
				.catch((e: unknown) => log.warn({ err: e }, 'backup: SQLite copies not removed'));
	}
}

/** Between the tries to stop a database again. */
export const stopPauses = [5000, 20_000];
async function stopAgain(stop: () => Promise<unknown>): Promise<void> {
	for (let i = 0; ; i++)
		try {
			return void (await stop());
		} catch (e) {
			// gone with its database: nothing runs any more
			if (notThere(e)) return;
			if (i >= stopPauses.length) throw e;
			await sleep(stopPauses[i]);
		}
}

/** Another server runs this database, or may: it is not started here, not even for a dump. */
export class StaysStill extends Error {}

/**
 * A database the user keeps stopped runs for as long as its dump takes. `leftRunning`: it could not
 * be stopped again; the backup says so in its outcome (before: only its log did).
 */
export async function whileRunning<T>(
	{ a, emit, db }: Run,
	row: DatabaseRow,
	work: () => Promise<T>,
	leftRunning: (error: string) => void
) {
	const id = row.containerName;
	const state = await a.call('docker.container.inspect', { id }, { timeoutMs: 20_000 }).then(
		(c) => c.state,
		() => null
	);
	if (state !== 'exited' && state !== 'created') return work();
	// read again: another server may have taken it since this backup began
	const why = stillBecause(getDatabase(row.id, db) ?? row);
	if (why) throw new StaysStill(why);
	const act = (action: 'start' | 'stop') =>
		a.call('docker.container.action', { id, action, timeoutSec: 60 }, { timeoutMs: 120_000 });
	emit(`db ${row.name}: is stopped; started for the dump`);
	// on disk before it runs: a panel that ends during the dump stops it when it is back
	await noteStarted(id, db);
	try {
		await act('start');
		await answers(row, a);
		return await work();
	} finally {
		try {
			await stopAgain(() => act('stop'));
			forgetStarted(id, db);
		} catch (e) {
			// still written down: the next backup and the next start of the panel try once more
			emit(`db ${row.name}: not stopped again: ${message(e)}`);
			leftRunning(message(e));
		}
	}
}

/**
 * What a dump that went well leaves out, in words; null when it has everything. With a root password
 * the image made up, only the application's own database can be dumped: a second one in the same
 * server was in no backup, and a restore removed the volume that held it.
 */
async function notDumped({ a, signal }: Run, d: DockerDatabase): Promise<string | null> {
	if (d.engine !== 'mysql') return null;
	const lines: string[] = [];
	const others = await a
		.call(
			'docker.exec',
			{
				id: d.containerName,
				cmd: ['sh', '-c', OTHER_SCHEMAS_SCRIPT],
				env: [],
				timeoutMs: 60_000
			},
			{
				timeoutMs: 90_000,
				signal,
				onEvent: (e, data) => e === 'log' && lines.push((data as { line: string }).line)
			}
		)
		.then(
			() => otherSchemas(lines),
			() => (signal.throwIfAborted(), null)
		);
	if (others === null)
		return 'whether the dump holds every database could not be told, its files are copied too';
	return others.length > 0
		? `its login may not dump ${others.join(', ')}, the files of the server are copied too`
		: null;
}

/**
 * One Docker source: a dump of each of its databases, then its volumes and folders.
 * `ranAgain`: stopped for the copy, but the time limit started it again before it was read.
 */
export async function takeSource(
	run: Run,
	{ attempt, mark }: BackupWriter,
	source: DockerSource,
	{
		stopped = false,
		ranAgain = false,
		parent = null
	}: { stopped?: boolean; ranAgain?: boolean; parent?: string | null } = {}
): Promise<void> {
	const { a, emit } = run;
	const partial = run.only ? [PARTIAL_TAG] : [];
	const tag = sourceTag(source);
	const dumped = new Set<string>();
	const undumped = new Set<string>();
	/** Why the files of a database that was dumped come along. */
	const more: string[] = [];
	let failedDump = false;
	if (source.mixedImages?.length)
		emit(
			`docker ${source.name}: containers of ${source.mixedImages.join(', ')} run different images; a restore starts them with one`
		);
	for (const d of source.databases) {
		const name = dumpName(source, d);
		const ok = await attempt(
			tag,
			`docker ${source.name}/${name}`,
			{
				paths: [],
				exclude: [],
				tags: ['docker', tag, serviceTag(name), ...partial],
				...dumpStdin(d, name),
				stallMs: DUMP_STALL_MS
			},
			{ ready: () => assertAnswers(a, askOf(d), run.signal) }
		);
		if (!ok) failedDump = true;
		const beyond = ok ? await notDumped(run, d) : null;
		// a volume without a name is in no copy of the files (volumesFor)
		const lost =
			beyond !== null && d.volumes.some((v) => !source.volumes.some((x) => x.name === v));
		if (lost) {
			emit(
				`docker ${source.name}/${name}: ${beyond}; but its volume has no name and is in no copy`
			);
			mark(partLabel.notEvery(source.name, name), 'failed');
		} else if (beyond) {
			emit(`docker ${source.name}/${name}: ${beyond}`);
			more.push(`${name}: ${beyond}`);
		}
		const whole = ok && !beyond;
		for (const v of d.volumes) (whole ? dumped : undumped).add(v);
		if (!whole) for (const f of d.folders ?? []) undumped.add(f);
	}
	// a database that gave no dump is copied as it is: kept, but its dump still counts as
	// failed and the copy is marked as possibly inconsistent
	const volumes = source.volumes.filter((v) => !dumped.has(v.name));
	const paths = [
		...volumes.map((v) => v.path),
		...source.databases.flatMap((d) => d.folders ?? []).filter((f) => undumped.has(f))
	];
	if (paths.length === 0) return;
	const unsafe = ranAgain || (!stopped && (source.live ?? []).length > 0);
	if (ranAgain) emit(`docker ${source.name}: copied while it runs again (time limit)`);
	else if (unsafe) emit(`docker ${source.name}: no dump for ${source.live!.join(', ')}`);
	// A volume whose data Docker mounts from elsewhere is an empty folder while none of its
	// containers runs: mounted for the copy, or its part counts as failed (before:
	// the empty folder was saved and the backup counted as whole).
	const mounted: string[] = [];
	for (const v of volumes.filter((x) => x.outside))
		try {
			const r = await a.call('docker.volume.hold', { name: v.name }, { timeoutMs: 180_000 });
			if (r.held) {
				mounted.push(v.name);
				emit(`docker ${source.name}: volume ${v.name} mounted for the copy`);
			}
		} catch (e) {
			emit(`docker ${source.name}: volume ${v.name} could not be mounted: ${message(e)}`);
			mark(partLabel.volume(source.name, v.name), 'failed');
		}
	try {
		await withSqlite(run, { roots: paths, exclude: [], keep: [] }, (copies, notes) =>
			attempt(
				tag,
				`docker ${source.name}`,
				{
					paths: [...paths, ...copies],
					exclude: [],
					tags: [
						'docker',
						tag,
						...(undumped.size > 0 || unsafe ? [INCONSISTENT_TAG] : []),
						...partial
					]
				},
				{
					inconsistent: undumped.size > 0 || unsafe,
					notes: [...more, ...notes],
					// the own database of the app is in its dump, whole; it is the rest that may not be
					parent,
					sound: more.length > 0 && !unsafe && !failedDump && notes.length === 0
				}
			)
		);
	} finally {
		for (const name of mounted)
			await a
				.call('docker.volume.hold', { name, release: true }, { timeoutMs: 180_000 })
				.catch((e: unknown) => {
					log.warn({ err: e, name }, 'backup: a volume mounted for the copy stays mounted');
					emit(`docker ${source.name}: volume ${name} stays mounted: ${message(e)}`);
				});
	}
}

/** The images of the apps that ask for it, once everything that was stopped runs again. */
export async function takeImages(run: Run, { attempt, mark }: BackupWriter): Promise<void> {
	const { a, db, emit } = run;
	for (const source of run.docker.filter((s) => s.kind === 'stack')) {
		const label = partLabel.image(source.name);
		let image: string | null;
		try {
			image = await imageToSave(source.name, db, a);
		} catch (e) {
			run.signal.throwIfAborted();
			emit(`${label}: ${message(e)}`);
			mark(label, 'failed');
			continue;
		}
		if (image === null) continue;
		const tag = sourceTag(source);
		await attempt(tag, label, {
			paths: [],
			exclude: [],
			tags: ['docker', tag, ...(await imageMarks(image, a)), ...(run.only ? [PARTIAL_TAG] : [])],
			stdinCommand: ['docker', 'save', image],
			stdinFilename: SAVED_IMAGE,
			stallMs: DUMP_STALL_MS
		});
	}
}

/** The first pass of a backup with a stop; without it the stop is longer, nothing else. */
export async function warmCopy(
	repo: BackupRepo,
	run: Run,
	{ paths, exclude }: { paths: string[]; exclude: string[] }
): Promise<string | null> {
	const { a, db, emit, signal } = run;
	try {
		await openRepo(repo, { db, agent: a }, signal);
		emit('first pass, before anything is stopped');
		const r = await a.call(
			'restic.backup',
			{
				repo: getRepo(repo.id, db)?.spec ?? repo.spec,
				paths,
				exclude,
				tags: [WARM_TAG, ownerTag(db)]
			},
			{ timeoutMs: UNLIMITED_MS, signal, onEvent: progressLines(emit) }
		);
		return r.snapshotId;
	} catch (e) {
		signal.throwIfAborted();
		emit(`first pass failed: ${message(e)}`);
		return null;
	}
}
/** Where nothing can be deleted it stays: it holds no data the backup itself does not. */
export const forgetWarm = async (
	repo: BackupRepo,
	{ a, db, emit, signal }: Run,
	id: string
): Promise<void> => {
	if (keepsItself(repo)) return;
	await a
		.call(
			'restic.forget-snapshots',
			{ repo: getRepo(repo.id, db)?.spec ?? repo.spec, snapshots: [id], prune: false },
			{ timeoutMs: UNLIMITED_MS, signal }
		)
		.catch((e: unknown) => emit(`first pass not removed: ${message(e)}`));
};
