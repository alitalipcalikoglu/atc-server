// Room the panel's database keeps for itself, so that it goes on writing when the disk is full:
// signing in, the audit log and the jobs that free space all write a little. SQLite takes free pages
// of its file before it makes the file longer, and writes over its write-ahead log once that is
// folded back; both lie on the disk already. So free pages are made while there is room, and the log
// is let grow once. (Found when a test filled the disk of a server: for half an hour nothing could
// be written down, and a sign-in would have failed.)
//
// That is enough for a panel that runs. One that starts needs room before it can read anything: the
// file SQLite keeps its index of the log in is made anew each time, and a log that was folded back and
// removed has to grow again. Beside the database lies a file only for that (`<db>-room`): a start
// takes what it needs from it. (Found by trying: a panel restarted on a full disk did not open its
// database at all, SQLITE_IOERR_SHMSIZE.)
import { closeSync, fsyncSync, ftruncateSync, openSync, statSync } from 'node:fs';
import { statfs } from 'node:fs/promises';
import Database from 'better-sqlite3';
import type { Db } from './index.js';
import { onOwnThread } from './thread.js';

const MB = 1024 * 1024;
export const RESERVE_BYTES = 12 * MB;
/** Refilled when it falls below this. */
const LOW_BYTES = 8 * MB;
/** The log's size on the disk: what writes in between two folds take, and a big one more. */
const LOG_BYTES = 6 * MB;
/** What one start takes for the index of the log; a full disk is restarted on more than once. */
const START_BYTES = 256 * 1024;
const STARTS = 16;
const ROOM_BYTES = LOG_BYTES + 2 * MB + STARTS * START_BYTES;
const PIECE = 64 * 1024;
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

const roomFile = (file: string) => `${file}-room`;
const onFile = (file: string) => file !== ':memory:' && file !== '';

/**
 * Before the database is opened: gives the disk back what opening it takes, from the file kept for
 * that. Always, not only on a full disk: nobody could tell in time. The next look fills it again.
 */
export function makeRoomToOpen(file: string): void {
	if (!onFile(file)) return;
	const size = sizeOf(roomFile(file));
	if (size === 0) return;
	// a log that is still there is written over; only one that is gone has to grow again
	const log = sizeOf(`${file}-wal`) >= LOG_BYTES ? 0 : LOG_BYTES + 2 * MB;
	try {
		const fd = openSync(roomFile(file), 'r+');
		try {
			ftruncateSync(fd, Math.max(0, size - START_BYTES - log));
			// the blocks are free for others once the file system has written that down
			fsyncSync(fd);
		} finally {
			closeSync(fd);
		}
	} catch {
		/* not ours to change: the start goes on as it can */
	}
}

/**
 * Lets the log grow to its size, with free pages of the file only: right after a start that found no
 * log, before anybody else takes the room `makeRoomToOpen` gave back.
 */
export function growLog(db: Db): void {
	const file = db.$client.name;
	if (!onFile(file) || sizeOf(`${file}-wal`) >= LOG_BYTES) return;
	const pages = num(db, 'freelist_count') * num(db, 'page_size');
	if (pages < LOG_BYTES + 2 * MB) return;
	const own = new Database(file, { timeout: 5000 });
	try {
		own.pragma('cache_size = -512');
		own.pragma('synchronous = NORMAL');
		const add = own.prepare('insert into disk_reserve (filler) values (randomblob(?))');
		own.transaction(() => {
			for (let n = 0; n < LOG_BYTES + MB; n += 64 * 1024) add.run(64 * 1024);
		})();
		own.exec('delete from disk_reserve');
	} finally {
		own.close();
	}
}

/** Makes the reserve when it is low and the disk has room; true when it wrote. */
export async function keepReserve(db: Db, stat = statfs): Promise<boolean> {
	const file = db.$client.name;
	if (!onFile(file)) return false;
	const free = num(db, 'freelist_count') * num(db, 'page_size');
	const logBytes = sizeOf(`${file}-wal`);
	const whole = free >= LOW_BYTES && logBytes >= LOG_BYTES;
	if (whole && sizeOf(roomFile(file)) >= ROOM_BYTES) return false;
	const disk = await stat(file);
	if (disk.bavail * disk.bsize < DISK_LEFT) return false;
	// on a thread of its own: 12 MB written to the disk and waited for held the panel up for as long
	return onOwnThread<boolean>(file, MAKE, false, {
		room: roomFile(file),
		roomBytes: ROOM_BYTES,
		whole,
		inOneGo: logBytes < LOG_BYTES,
		pieces: Math.ceil(Math.max(RESERVE_BYTES - free, LOG_BYTES + 2 * MB) / PIECE),
		piece: PIECE
	});
}
/**
 * The file beside the database is written, not a hole: only then the disk has set it aside. The pages
 * are written and folded back before they are freed, or the file would only be longer by a hole; a
 * log that is short gets them in one go, so that it holds them all at once.
 */
const MAKE = `
	const { closeSync, fsyncSync, openSync, statSync, writeSync } = require('node:fs');
	const size = statSync(input.room, { throwIfNoEntry: false })?.size ?? 0;
	const fill = size < input.roomBytes;
	if (fill) {
		const fd = openSync(input.room, size ? 'r+' : 'w', 0o600);
		try {
			const part = Buffer.alloc(input.piece, 1);
			for (let at = size; at < input.roomBytes; at += part.length)
				writeSync(fd, part, 0, part.length, at);
			fsyncSync(fd);
		} finally {
			closeSync(fd);
		}
	}
	if (input.whole) return fill;
	db.pragma('busy_timeout = 5000');
	db.pragma('cache_size = -512');
	db.pragma('synchronous = NORMAL');
	// made before: the panel's own writes wait for as long as this one takes
	const piece = require('node:crypto').randomBytes(input.piece);
	const add = db.prepare('insert into disk_reserve (filler) values (?)');
	const all = () => {
		for (let i = 0; i < input.pieces; i++) add.run(piece);
	};
	try {
		if (input.inOneGo) db.transaction(all)();
		else all();
		db.pragma('wal_checkpoint(PASSIVE)');
	} finally {
		db.exec('delete from disk_reserve');
	}
	return true;`;
