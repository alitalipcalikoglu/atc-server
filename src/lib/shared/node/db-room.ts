// The room a start of the panel's database takes on a full disk (see src/lib/server/db/reserve.ts,
// which makes it). Apart from the panel: the recovery script opens the database of a panel that is
// down, on the same full disk, and imports this (audit 2026-12-23: it did not know the file).
import { closeSync, fsyncSync, ftruncateSync, openSync, statSync } from 'node:fs';

const MB = 1024 * 1024;
/** The log's size on the disk: what writes in between two folds take, and a big one more. */
export const LOG_BYTES = 6 * MB;
/** What one start takes for the index of the log; a full disk is restarted on more than once. */
export const START_BYTES = 256 * 1024;

export const sizeOf = (file: string): number => {
	try {
		return statSync(file).size;
	} catch {
		return 0;
	}
};

export const roomFile = (file: string): string => `${file}-room`;
export const onFile = (file: string): boolean => file !== ':memory:' && file !== '';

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
