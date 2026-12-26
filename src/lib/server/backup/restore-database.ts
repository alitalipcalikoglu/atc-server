// Puts one database back with its settings, beside the one that is there until it runs.
import * as m from '#lib/paraglide/messages.js';
import { databaseStdin, dbTag } from '#lib/server/backup/backups.js';
import { remove, type RestoreContext } from '#lib/server/backup/restore-context.js';
import { notThere, takeAway, withTags } from '#lib/server/backup/restore-docker-steps.js';
import { putRow } from '#lib/server/backup/restore-files.js';
import {
	answers,
	databaseBack,
	provisionDatabase,
	pullWithProgress,
	withDataVolume
} from '#lib/server/databases/containers.js';
import { DUMPS_DIR } from '#lib/server/databases/dumps.js';
import { withDatabase } from '#lib/server/databases/holds.js';
import { restoreDatabase } from '#lib/server/databases/load.js';
import {
	containerNameFor,
	getDatabase,
	listDatabases,
	volumeFor
} from '#lib/server/databases/rows.js';
import type { DatabaseRow } from '#lib/server/databases/types.js';
import { type Db, getDb } from '#lib/server/db/index.js';
import { database } from '#lib/server/db/schema.js';
import { listContainers, listVolumes } from '#lib/server/docker/docker.js';
import { fake } from '#lib/server/fake.js';
import { errMessage } from '#lib/server/platform/error-text.js';
import { follow } from '#lib/server/platform/jobs.js';
import type { DockerContainer, ResticSnapshot } from '#lib/shared/agent/ops.js';
import { AgentError, UNLIMITED_MS } from '#lib/shared/agent/protocol.js';
import { eq } from 'drizzle-orm';

/** Why a database of the backup cannot be restored right now. */
export function databaseBlocked(
	row: DatabaseRow,
	snapshots: readonly ResticSnapshot[],
	containers: readonly DockerContainer[],
	db: Db = getDb()
): string | null {
	if (!withTags(snapshots, dbTag(row.id))) return m.restore_error_no_dump();
	const other = listDatabases(db).find(
		(r) => r.id !== row.id && r.port !== null && r.port === row.port
	);
	if (other) return m.restore_error_port({ port: row.port!, name: other.name });
	// a container of this name that the panel has no record of belongs to somebody else
	const stranger =
		!getDatabase(row.id, db) && containers.some((c) => c.name === containerNameFor(row.id));
	return stranger ? m.restore_error_container({ name: containerNameFor(row.id) }) : null;
}

/** Stops a container and gives it another name; one that is not there is nothing to set aside. */
async function stopAside(a: RestoreContext['a'], name: string, aside: string): Promise<void> {
	const gone = (e: unknown) => {
		if (!(e instanceof AgentError && e.code === 'not_found')) throw e;
		return null;
	};
	const stopped = await a
		.call(
			'docker.container.action',
			{ id: name, action: 'stop', timeoutSec: 60 },
			{ timeoutMs: 180_000 }
		)
		.catch(gone);
	if (stopped)
		await a.call('docker.container.rename', { id: name, name: aside }, { timeoutMs: 60_000 });
}

/** A database out of a backup; held alone throughout, so no dump, update or removal runs under it. */
export const restoreDatabaseItem = (ctx: RestoreContext, id: string): Promise<void> =>
	withDatabase(id, () => restoreDatabaseHeld(ctx, id));

async function restoreDatabaseHeld(ctx: RestoreContext, id: string): Promise<void> {
	const { archive, db, a, undo, emit, stamp } = ctx;
	const saved = getDatabase(id, archive.db);
	if (!saved) throw new Error(m.restore_error_gone());
	const blocked = databaseBlocked(saved, ctx.snapshots, await listContainers(true), db);
	if (blocked) throw new Error(blocked);
	const recorded = getDatabase(id, db);
	// where the data of the one in use really is: what is taken away at the end is that volume
	const current = recorded && (await withDataVolume(recorded, a, db));
	const taken = new Set((await listVolumes()).map((v) => v.name));
	const row: DatabaseRow = {
		...saved,
		passwordEnc: archive.secret(saved.passwordEnc),
		rootPasswordEnc: saved.rootPasswordEnc && archive.secret(saved.rootPasswordEnc),
		// never the volume that is in use: it stays untouched until the restored one answers
		volume: taken.has(volumeFor(id)) ? `${volumeFor(id)}-${stamp}` : volumeFor(id)
	};

	const { filename } = databaseStdin(row);
	const path = `${DUMPS_DIR()}/${id}/restore-${stamp}${filename.slice(filename.lastIndexOf('.'))}`;
	await a.call('fs.mkdir', { path: `${DUMPS_DIR()}/${id}` }).catch(() => undefined);
	// its failure is the cleanup loop's to say: a dump left behind holds the whole database again
	const dropDump = () => remove(a, path);
	await undo.add('temporary dump', { op: 'remove', path });
	ctx.finish.push(dropDump);
	const snapshot = withTags(ctx.snapshots, dbTag(id))!.id;
	emit(`-- dump ${snapshot.slice(0, 8)}`);
	await ctx.restic.call(
		'restic.dump',
		{ repo: ctx.repo!.spec, snapshot, path: `/${filename}`, outFile: path },
		{ timeoutMs: UNLIMITED_MS }
	);

	// Before anything is stopped: with the registry out of reach the database in use goes on
	// (audit 2026-12-23: it was removed first, and neither the new nor the old one came up).
	if (!fake()) await pullWithProgress(a, row.image, emit);

	const dropVolume = (name: string) =>
		a.call('docker.volume.remove', { name }, { timeoutMs: 60_000 }).catch((e: unknown) => {
			if (!notThere(e)) throw new Error(`volume ${name} was not removed: ${errMessage(e)}`);
		});
	if (current) {
		// Set aside under another name, not removed: taking the restore back needs no image and
		// no registry, and brings back the very container that ran. After the record below is the
		// old one again.
		const aside = `${current.containerName}-before-${stamp}`;
		await undo.add('old database', { op: 'db-back', id, name: current.containerName, aside }, () =>
			databaseBack(id, current.containerName, aside, { agent: a, db, emit })
		);
		emit(`-- stop ${current.containerName}`);
		if (fake()) await takeAway(ctx, current.containerName);
		else await stopAside(a, current.containerName, aside);
		ctx.finish.push(async () => {
			await takeAway(ctx, aside);
			if (current.volume !== row.volume) await dropVolume(current.volume);
		});
	}
	const write = {
		table: 'database' as const,
		insert: (r: DatabaseRow) => void db.insert(database).values(r).run(),
		update: (r: DatabaseRow) => void db.update(database).set(r).where(eq(database.id, r.id)).run(),
		remove: (key: string) => void db.delete(database).where(eq(database.id, key)).run()
	};
	await putRow(undo, 'record', write, current, row);
	await undo.add(
		'new database',
		// the volume of the one in use never: a new one only when that one was taken
		{
			op: 'container-remove',
			name: row.containerName,
			...(current?.volume === row.volume ? {} : { volume: row.volume })
		},
		async () => {
			await takeAway(ctx, row.containerName);
			await dropVolume(row.volume);
		}
	);
	await follow(provisionDatabase(row, { db, agent: a, pulled: true }), emit);
	emit('-- load');
	const dump = {
		id: 0,
		databaseId: id,
		path,
		size: 0,
		status: 'ok' as const,
		error: null,
		createdAt: '',
		finishedAt: null
	};
	await follow(restoreDatabase(row, dump, { agent: a, scratch: true }), emit);
	if (!(await answers(row, a))) throw new Error(m.restore_error_no_answer({ name: row.name }));
}
