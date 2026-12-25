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
	/**
	 * Bytes that can still be written. Where the file entries (inodes) of the disk are closer to
	 * their end than its bytes, their free share of the disk: the guard, the holds and the floor
	 * then go by whichever runs out first.
	 */
	free: number;
	/** Set when `free` was lowered for the file entries: the bytes alone would have allowed more. */
	tight?: 'inodes';
};

/**
 * Free bytes as the worse of bytes and file entries. ext4 fixes the number of entries when the
 * disk is made; five kept releases with their `node_modules` use them up with gigabytes to spare,
 * and then every write fails with "No space left on device" (audit 2026-12-23: nothing measured it).
 */
export function freeOf(s: {
	blocks: number;
	bavail: number;
	bsize: number;
	files?: number;
	ffree?: number;
}): { free: number; tight?: 'inodes' } {
	const bytes = s.bavail * s.bsize;
	if (!s.files || s.ffree === undefined) return { free: bytes };
	const byEntries = Math.floor(s.blocks * s.bsize * (s.ffree / s.files));
	return byEntries < bytes ? { free: byEntries, tight: 'inodes' } : { free: bytes };
}

/** 5 % of the disk, 512 MB to 3 GB, but never more than a tenth of a small one. */
export const reserveOf = (total: number): number =>
	Math.min(Math.max(total * 0.05, 512 * MB), 3 * 1024 * MB, total * 0.1);
/** Below this running work is stopped. */
export const floorOf = (total: number): number => reserveOf(total) / 2;

const notThere = (e: unknown): boolean =>
	['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException | null)?.code ?? '');

/**
 * The disk `path` lies on, or will; null when nobody can tell (not allowed, no answer). Only a path
 * that is not there is asked about by its parent: after any other error the parent may lie on
 * another disk, whose room says nothing (review 2026-12-25).
 */
export async function roomAt(
	path: string,
	ask: DiskAsk = askDisk,
	fresh = false
): Promise<Room | null> {
	for (let at = path; ; at = dirname(at)) {
		const s = await ask(at, fresh).catch((e: unknown) => (notThere(e) ? ('gone' as const) : null));
		if (s === null) return null;
		// a pseudo file system counts no blocks
		if (s !== 'gone')
			return s.blocks > 0
				? { path, disk: s.disk ?? at, total: s.blocks * s.bsize, ...freeOf(s) }
				: null;
		if (at === dirname(at)) return null;
	}
}

/** One for each disk the paths lie on, by the first path of it. */
export async function roomsAt(
	paths: readonly string[],
	ask?: DiskAsk,
	fresh?: boolean
): Promise<Room[]> {
	const rooms = new Map<string, Room>();
	for (const r of await Promise.all(paths.map((p) => roomAt(p, ask, fresh))))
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
	/** All that was ever given back, for each disk. */
	private readonly given = new Map<string, number>();
	private give(disk: string, bytes: number): void {
		this.given.set(disk, (this.given.get(disk) ?? 0) + bytes);
	}

	on(disk: string): number {
		let sum = 0;
		for (const h of this.held.get(disk) ?? []) sum += h.bytes;
		return sum;
	}
	/**
	 * Asks the disks now and holds the room. What others wrote (and gave back) while the disk was asked
	 * may not be in its answer: it counts as held still.
	 */
	async ask(paths: readonly string[], bytes: number, ask?: DiskAsk): Promise<Hold | Short> {
		const before = new Map(this.given);
		return this.take(await roomsAt(paths, ask, true), bytes, before);
	}
	/** Decided and held in one step: two that ask at once do not get the same room. */
	take(rooms: readonly Room[], bytes: number, before = this.given): Hold | Short {
		for (const r of rooms) {
			const others = this.on(r.disk) + (this.given.get(r.disk) ?? 0) - (before.get(r.disk) ?? 0);
			if (r.free - others - bytes < reserveOf(r.total))
				return { ...r, need: reserveOf(r.total) + others + bytes };
		}
		const mine = { bytes };
		for (const { disk } of rooms) this.held.set(disk, (this.held.get(disk) ?? new Set()).add(mine));
		return {
			left: (n) => {
				const now = Math.max(0, n);
				if (now < mine.bytes) for (const { disk } of rooms) this.give(disk, mine.bytes - now);
				mine.bytes = now;
			},
			end: () => {
				for (const { disk } of rooms) {
					const all = this.held.get(disk);
					if (all?.delete(mine)) this.give(disk, mine.bytes);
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
