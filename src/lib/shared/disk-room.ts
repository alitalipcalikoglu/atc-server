// How much of a disk is left alone. A full disk stops more than the work that filled it: databases
// cannot write, nobody can sign in, logs are lost. So work that grows a disk does not begin below
// the reserve, and is stopped when it gets to half of it. What a running work is known to write still
// is held for it (`Holds`), so that two do not count on the same room. This is a guard, not a quota:
// programs that are not the panel's write as they like, and work of unknown size is only watched.
import { dirname } from 'node:path';
import { askDisk, type DiskAsk } from './node/disk-ask.js';

const MB = 1024 * 1024;
export type Room = {
	/** What was asked about: a folder of the disk (it may not exist yet). */
	path: string;
	/** The same for every path on one disk. */
	disk: string;
	total: number;
	free: number;
};

/** 5 % of the disk, 512 MB to 3 GB, but never more than a tenth of a small one. */
export const reserveOf = (total: number): number =>
	Math.min(Math.max(total * 0.05, 512 * MB), 3 * 1024 * MB, total * 0.1);
/** Below this running work is stopped. */
export const floorOf = (total: number): number => reserveOf(total) / 2;

/** The disk `path` lies on, or will; null when nobody can tell (not allowed, no answer). */
export async function roomAt(path: string, ask: DiskAsk = askDisk): Promise<Room | null> {
	for (let at = path; ; at = dirname(at)) {
		const s = await ask(at).catch(() => 'gone' as const);
		if (s === null) return null;
		// a pseudo file system counts no blocks
		if (s !== 'gone')
			return s.blocks > 0
				? { path, disk: s.disk ?? at, total: s.blocks * s.bsize, free: s.bavail * s.bsize }
				: null;
		if (at === dirname(at)) return null;
	}
}

/** One for each disk the paths lie on, by the first path of it. */
export async function roomsAt(paths: readonly string[], ask?: DiskAsk): Promise<Room[]> {
	const rooms = new Map<string, Room>();
	for (const r of await Promise.all(paths.map((p) => roomAt(p, ask))))
		if (r && !rooms.has(r.disk)) rooms.set(r.disk, r);
	return [...rooms.values()];
}

export type Short = Room & { need: number };
export type Hold = {
	/** What is still to be written. */
	left: (bytes: number) => void;
	end: () => void;
};
/** Room promised to running work, for each disk. */
export class Holds {
	private readonly held = new Map<string, Set<{ bytes: number }>>();

	on(disk: string): number {
		let sum = 0;
		for (const h of this.held.get(disk) ?? []) sum += h.bytes;
		return sum;
	}
	/** Decided and held in one step: two that ask at once do not get the same room. */
	take(rooms: readonly Room[], bytes: number): Hold | Short {
		for (const r of rooms) {
			const others = this.on(r.disk);
			if (r.free - others - bytes < reserveOf(r.total))
				return { ...r, need: reserveOf(r.total) + others + bytes };
		}
		const mine = { bytes };
		for (const { disk } of rooms) this.held.set(disk, (this.held.get(disk) ?? new Set()).add(mine));
		return {
			left: (n) => void (mine.bytes = Math.max(0, n)),
			end: () => {
				for (const { disk } of rooms) {
					const all = this.held.get(disk);
					all?.delete(mine);
					if (all?.size === 0) this.held.delete(disk);
				}
			}
		};
	}
}
export const isShort = (r: Hold | Short): r is Short => 'need' in r;

/** The first of the disks without room above its reserve; null when all have it. */
export async function lacking(paths: readonly string[], ask?: DiskAsk): Promise<Short | null> {
	const taken = new Holds().take(await roomsAt(paths, ask), 0);
	return isShort(taken) ? taken : null;
}
