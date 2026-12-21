// Writes that have to survive a power cut. The database does not wait for the disk at each write
// (`synchronous = NORMAL`): the newest ones may be lost with the power. Before an answer says that
// something is done, the write-ahead log is put on the disk, which keeps every write up to then. The
// waiting happens outside this thread, so a busy disk holds up that answer only, never the panel.
import { open } from 'node:fs/promises';
import { dirname } from 'node:path';
import { getDb, type Db } from '#lib/server/db/index.js';
import { log } from '#lib/server/log.js';

/** Changed rows since the database was opened, as of the last sync. */
const synced = new WeakMap<Db, number>();
const folders = new WeakSet<Db>();
const changesOf = (db: Db): number =>
	db.$client.prepare('select total_changes()').pluck().get() as number;

async function sync(path: string): Promise<void> {
	const file = await open(path, 'r');
	try {
		await file.sync();
	} finally {
		await file.close();
	}
}

const running = new WeakMap<Db, Promise<void>>();

/**
 * Resolves when everything written until now is on the disk; at once when nothing was. Throws when
 * the disk refuses: the write may not survive a power cut, so the caller reports a failure.
 */
export async function onDisk(db: Db = getDb()): Promise<void> {
	const path = db.$client.name;
	if (path === ':memory:' || path === '') return;
	const changes = changesOf(db);
	if (synced.get(db) === changes) return;
	// one that started before this write may have missed it: wait for it, then look again
	const before = running.get(db);
	if (before) {
		await before;
		return onDisk(db);
	}
	const work = (async () => {
		try {
			await sync(`${path}-wal`);
			// the log's own entry in the folder, made when the database was opened
			if (!folders.has(db)) {
				await sync(dirname(path));
				folders.add(db);
			}
			synced.set(db, changes);
		} catch (err) {
			// no log: it was folded into the file, which waits for the disk itself
			if ((err as NodeJS.ErrnoException).code === 'ENOENT') return void synced.set(db, changes);
			// the disk refused: nothing is marked written, and the caller does not say "done"
			log.error({ err }, 'the panel database could not be forced to the disk');
			throw err;
		}
	})();
	running.set(db, work);
	try {
		await work;
	} finally {
		running.delete(db);
	}
}
