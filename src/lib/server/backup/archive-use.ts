// Who works with which opened backup right now: many readers, or one that removes it. Its folder and
// the prepared copy of its panel database must stay until the last reader is done, and no reader may
// begin between that moment and the end of the removal (review: it was only looked at once before).
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { config } from '#lib/server/config.js';
import * as m from '#lib/paraglide/messages.js';

const readers = new Map<number, number>();
const closed = new Set<number>();
const waiting = new Set<() => void>();

export const archiveInUse = (id: number): boolean => readers.has(id);

/** Counts one reader; the returned function (once) ends it. Refused while the backup is removed. */
export function useArchive(id: number): () => void {
	if (closed.has(id)) throw new Error(m.backup_error_restore_closing());
	readers.set(id, (readers.get(id) ?? 0) + 1);
	let done = false;
	return () => {
		if (done) return;
		done = true;
		const left = readers.get(id)! - 1;
		if (left > 0) readers.set(id, left);
		else readers.delete(id);
		for (const look of [...waiting]) look();
	};
}

function lastReader(id: number, ms: number): Promise<boolean> {
	if (!archiveInUse(id)) return Promise.resolve(true);
	return new Promise((resolve) => {
		const end = (free: boolean) => {
			clearTimeout(timer);
			waiting.delete(look);
			resolve(free);
		};
		const look = () => {
			if (!archiveInUse(id)) end(true);
		};
		const timer = setTimeout(() => end(false), ms);
		waiting.add(look);
	});
}

/**
 * Runs `remove` with the backup to itself: new readers are refused from now until it is over, those
 * at work (a page that looks into the backup) get `ms` to end; a restore that takes longer wins.
 */
export async function closeArchive<T>(
	id: number,
	ms: number,
	remove: () => Promise<T>
): Promise<T> {
	if (closed.has(id)) throw new Error(m.backup_error_restore_closing());
	closed.add(id);
	try {
		if (!(await lastReader(id, ms))) throw new Error(m.backup_error_restore_in_use());
		return await remove();
	} finally {
		closed.delete(id);
	}
}

export const VIEW_DIR = () => `${config.DATA_DIR}/restore-view`;

/** Drops the prepared copy of an opened backup, its journal files with it. */
export function forgetView(id: number): void {
	if (!existsSync(VIEW_DIR())) return;
	for (const f of readdirSync(VIEW_DIR()))
		if (f.startsWith(`${id}.db`)) rmSync(join(VIEW_DIR(), f), { force: true });
}
