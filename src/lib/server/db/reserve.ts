// Room the panel's database keeps for itself, so that it goes on writing when the disk is full:
// signing in, the audit log and the jobs that free space all write a little. SQLite takes free pages
// of its file before it makes the file longer, and writes over its write-ahead log once that is
// folded back; both lie on the disk already. So free pages are made while there is room, and the log
// is let grow once. (Found when a test filled the disk of a server: for half an hour nothing could
// be written down, and a sign-in would have failed.)
import { statSync } from 'node:fs';
import { statfs } from 'node:fs/promises';
import Database from 'better-sqlite3';
import type { Db } from './index.js';

const MB = 1024 * 1024;
export const RESERVE_BYTES = 12 * MB;
/** Refilled when it falls below this. */
const LOW_BYTES = 8 * MB;
/** The log's size on the disk: what writes in between two folds take, and a big one more. */
const LOG_BYTES = 6 * MB;
/** No reserve is made with the disk's last space. */
const DISK_LEFT = 256 * MB;

const num = (db: Db, pragma: string): number => Number(db.$client.pragma(pragma, { simple: true }));
/** Pages the nightly care leaves in the file. */
export const reservePages = (db: Db): number => Math.ceil(RESERVE_BYTES / num(db, 'page_size'));

const sizeOf = (file: string): number => {
	try {
		return statSync(file).size;
	} catch {
		return 0;
	}
};

/** Makes the reserve when it is low and the disk has room; true when it wrote. */
export async function keepReserve(db: Db, stat = statfs): Promise<boolean> {
	const file = db.$client.name;
	if (file === ':memory:' || file === '') return false;
	const free = num(db, 'freelist_count') * num(db, 'page_size');
	const logBytes = sizeOf(`${file}-wal`);
	if (free >= LOW_BYTES && logBytes >= LOG_BYTES) return false;
	const disk = await stat(file);
	if (disk.bavail * disk.bsize < DISK_LEFT) return false;
	// one text after the other, each its own write: none holds the panel for long. Written and folded
	// back before they go, or the file would only be longer by a hole
	// through a connection of its own with a small cache: the panel's would keep 13 MB of it in memory
	const own = new Database(file, { timeout: 5000 });
	try {
		own.pragma('cache_size = -512');
		own.pragma('synchronous = NORMAL');
		const add = own.prepare('insert into disk_reserve (filler) values (randomblob(?))');
		const PIECE = 64 * 1024;
		const pieces = Math.ceil(Math.max(RESERVE_BYTES - free, LOG_BYTES + 2 * MB) / PIECE);
		if (logBytes < LOG_BYTES)
			// in one go, so that the log holds them all at once
			own.transaction(() => {
				for (let i = 0; i < pieces; i++) add.run(PIECE);
			})();
		else
			for (let i = 0; i < pieces; i++) {
				add.run(PIECE);
				if (i % 16 === 15) await new Promise((next) => setImmediate(next));
			}
		own.pragma('wal_checkpoint(PASSIVE)');
	} finally {
		own.exec('delete from disk_reserve');
		own.close();
	}
	return true;
}
