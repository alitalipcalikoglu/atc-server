import { expect, it } from 'vitest';
import {
	floorOf,
	Holds,
	isShort,
	freeOf,
	lacking,
	reserveOf,
	roomAt,
	roomsAt,
	type Hold
} from './disk-room.js';
import { diskAsker, parseMounts, type DiskAsk } from './node/disk-ask.js';

const GB = 1024 ** 3;
const gone = Object.assign(new Error('no'), { code: 'ENOENT' });
/** A disk of `total` with `free` left at /srv, a full one at /; anything below is not there. */
const stat = (total: number, free: number) =>
	((path: string) =>
		path === '/srv'
			? Promise.resolve({ blocks: total, bavail: free, bfree: free, bsize: 1 })
			: path === '/'
				? Promise.resolve({ blocks: 10 * GB, bavail: 0, bfree: 0, bsize: 1 })
				: path === '/dead'
					? Promise.resolve(null)
					: Promise.reject(gone)) as never;

it('leaves 5 % alone, within bounds, and a tenth of a small disk at most', () => {
	expect(reserveOf(40 * GB)).toBe(2 * GB);
	expect(reserveOf(2000 * GB)).toBe(3 * GB);
	expect(reserveOf(10 * GB)).toBe(GB / 2);
	expect(reserveOf(GB)).toBeCloseTo(GB / 10);
	expect(floorOf(40 * GB)).toBe(GB);
});

// audit 2026-12-23: file entries (inodes) run out with gigabytes to spare; every write then fails
// with "No space left on device", and the guard saw a disk with room
it('goes by the file entries of a disk where they run out before its bytes', async () => {
	const disk = (files: number, ffree: number) =>
		(() =>
			Promise.resolve({
				blocks: 40 * GB,
				bavail: 30 * GB,
				bfree: 30 * GB,
				bsize: 1,
				files,
				ffree
			})) as never;
	// 1 % of the entries left: as if 1 % of the disk were
	const tight = await roomAt('/srv/x', disk(1_000_000, 10_000));
	expect(tight).toMatchObject({ free: Math.floor(0.4 * GB), tight: 'inodes' });
	expect(await lacking(['/srv/x'], disk(1_000_000, 10_000))).toMatchObject({ tight: 'inodes' });
	// plenty of entries, or a file system that counts none: the bytes say it
	expect(await roomAt('/srv/x', disk(1_000_000, 900_000))).toEqual({
		path: '/srv/x',
		disk: '/srv/x',
		total: 40 * GB,
		free: 30 * GB
	});
	expect(await roomAt('/srv/x', disk(0, 0))).toMatchObject({ free: 30 * GB });
	expect(await lacking(['/srv/x'], disk(0, 0))).toBeNull();
	expect(freeOf({ blocks: 100, bavail: 50, bsize: 1 })).toEqual({ free: 50 });
});

it('asks the disk a path will lie on, and counts what is to be written', async () => {
	const s = stat(40 * GB, 5 * GB);
	expect(await roomAt('/srv/a/b/c', s)).toMatchObject({ total: 40 * GB, free: 5 * GB });
	expect(await lacking(['/srv/a'], s)).toBeNull();
	expect(await lacking(['/srv/a', '/var/x'], s)).toMatchObject({ path: '/var/x', free: 0 });
	// a disk that does not answer refuses nothing
	expect(await roomAt('/dead', s)).toBeNull();
	expect(await lacking(['/dead'], s)).toBeNull();
});

// review: two uploads that began together both counted on the same free space
it('holds what running work still writes, so that the next one does not count on it', async () => {
	const holds = new Holds();
	const rooms = await roomsAt(['/srv/a', '/srv/b'], stat(40 * GB, 10 * GB));
	expect(rooms).toHaveLength(1);
	const disk = rooms.map((r) => r.disk).join();
	const first = holds.take(rooms, 5 * GB) as Hold;
	expect(isShort(first)).toBe(false);
	expect(holds.take(rooms, 5 * GB)).toMatchObject({ path: '/srv/a', need: 12 * GB });
	expect(holds.on(disk)).toBe(5 * GB);
	// written meanwhile, or over: the room is anybody's again
	first.left(GB);
	const second = holds.take(rooms, 5 * GB) as Hold;
	expect(isShort(second)).toBe(false);
	second.end();
	second.end();
	first.end();
	expect(holds.on(disk)).toBe(0);
	expect(isShort(holds.take(rooms, 8 * GB))).toBe(false);
});

// review: what was written after the disk was asked was in neither number
it('does not count on what others wrote while the disk was asked', async () => {
	const holds = new Holds();
	const s = stat(40 * GB, 10 * GB);
	const first = (await holds.ask(['/srv/a'], 5 * GB, s)) as Hold;
	const slow = (async (path: string, fresh?: boolean) => {
		expect(fresh).toBe(true);
		const answer: unknown = await (s as DiskAsk)(path);
		first.left(0);
		return answer;
	}) as never;
	expect(isShort(await holds.ask(['/srv/b'], 5 * GB, slow))).toBe(true);
	first.end();
	expect(isShort(await holds.ask(['/srv/b'], 5 * GB, s))).toBe(false);
});

const mounts = () => Promise.resolve(parseMounts('25 1 8:2 / / rw - ext4 /dev/sda2 rw'));
const roomy = { blocks: 40 * GB, bavail: 30 * GB, bfree: 30 * GB, bsize: 1 };

// review 2026-12-25: the tests above hand the entries to the guard themselves; the way every local
// disk is measured dropped them, so the guard never saw them
it('sees the file entries of a disk through the measurement itself', async () => {
	const ask = diskAsker({
		mounts,
		real: (p) => Promise.resolve(p),
		local: () => Promise.resolve({ ...roomy, files: 1_000_000, ffree: 10_000 })
	});
	expect(await roomAt('/srv/x', ask)).toMatchObject({ tight: 'inodes' });
	expect(isShort(await new Holds().ask(['/srv/x'], 0, ask))).toBe(true);
	// a real disk that counts entries says how many
	const real = await diskAsker()('/');
	expect(real).toHaveProperty('files');
	expect(real).toHaveProperty('ffree');
});

// review 2026-12-25: any error sent the question to the parent folder, which may be another disk
it.each(['EIO', 'EACCES', 'ESTALE'])('does not answer from the parent after %s', async (code) => {
	const ask = ((path: string) =>
		path === '/mnt/x'
			? Promise.reject(Object.assign(new Error(code), { code }))
			: Promise.resolve(roomy)) as DiskAsk;
	expect(await roomAt('/mnt/x', ask)).toBeNull();
	expect(await roomAt('/mnt', ask)).toMatchObject({ free: 30 * GB });
});

it('tells a path that is not there from one that fails when a process asks', async () => {
	const { mkdtemp, rm } = await import('node:fs/promises');
	const { join } = await import('node:path');
	const { tmpdir } = await import('node:os');
	const dir = await mkdtemp(join(tmpdir(), 'atc-room-'));
	try {
		// a network disk's top is asked by a process; here the question itself is what is tried
		const never = () => new Promise<never>(() => undefined);
		const ask = diskAsker({
			mounts,
			real: (p) => Promise.resolve(p),
			local: never,
			answerMs: 2000
		});
		// both threads wait for a dead disk: the third question goes to `stat -f`
		void ask('/a');
		void ask('/b');
		expect(await roomAt(join(dir, 'not', 'there'), ask)).toMatchObject({ disk: '8:2' });
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
