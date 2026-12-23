// How much of a disk is left alone. A full disk stops more than the work that filled it: databases
// cannot write, nobody can sign in, logs are lost. So work that grows a disk does not begin below
// the reserve, and is stopped when it gets to half of it.
import { statfs } from 'node:fs/promises';
import { dirname } from 'node:path';

const MB = 1024 * 1024;
export type Room = {
	/** What was asked about: a folder of the disk (it may not exist yet). */
	path: string;
	total: number;
	free: number;
};

/** 5 % of the disk, 512 MB to 3 GB, but never more than a tenth of a small one. */
export const reserveOf = (total: number): number =>
	Math.min(Math.max(total * 0.05, 512 * MB), 3 * 1024 * MB, total * 0.1);
/** Below this running work is stopped. */
export const floorOf = (total: number): number => reserveOf(total) / 2;

/** A dead network disk does not answer: it is not waited for. */
const ANSWER_MS = 3000;

/** The disk `path` lies on, or will; null when nobody can tell (not allowed, no answer). */
export async function roomAt(path: string, stat = statfs): Promise<Room | null> {
	for (let at = path; ; at = dirname(at)) {
		let timer: NodeJS.Timeout | undefined;
		const late = new Promise<'late'>((r) => (timer = setTimeout(() => r('late'), ANSWER_MS)));
		const s = await Promise.race([stat(at).catch(() => null), late]).finally(() =>
			clearTimeout(timer)
		);
		if (s === 'late') return null;
		// a pseudo file system counts no blocks
		if (s)
			return s.blocks > 0 ? { path, total: s.blocks * s.bsize, free: s.bavail * s.bsize } : null;
		if (at === dirname(at)) return null;
	}
}

/** The first of the disks without room for `bytes` more above its reserve; null when all have it. */
export async function lacking(
	paths: readonly string[],
	bytes = 0,
	stat = statfs
): Promise<(Room & { need: number }) | null> {
	for (const path of paths) {
		const room = await roomAt(path, stat);
		if (room && room.free - bytes < reserveOf(room.total))
			return { ...room, need: reserveOf(room.total) + bytes };
	}
	return null;
}
