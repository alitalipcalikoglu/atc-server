import { expect, it } from 'vitest';
import { floorOf, lacking, reserveOf, roomAt } from './disk-room.js';

const GB = 1024 ** 3;
const gone = Object.assign(new Error('no'), { code: 'ENOENT' });
/** A disk of `total` with `free` left at /srv, a full one at /; anything below is not there. */
const stat = (total: number, free: number) =>
	((path: string) =>
		path === '/srv'
			? Promise.resolve({ blocks: total, bavail: free, bsize: 1 })
			: path === '/'
				? Promise.resolve({ blocks: 10 * GB, bavail: 0, bsize: 1 })
				: path === '/dead'
					? new Promise(() => undefined)
					: Promise.reject(gone)) as never;

it('leaves 5 % alone, within bounds, and a tenth of a small disk at most', () => {
	expect(reserveOf(40 * GB)).toBe(2 * GB);
	expect(reserveOf(2000 * GB)).toBe(3 * GB);
	expect(reserveOf(10 * GB)).toBe(GB / 2);
	expect(reserveOf(GB)).toBeCloseTo(GB / 10);
	expect(floorOf(40 * GB)).toBe(GB);
});

it('asks the disk a path will lie on, and counts what is to be written', async () => {
	const s = stat(40 * GB, 5 * GB);
	expect(await roomAt('/srv/a/b/c', s)).toMatchObject({ total: 40 * GB, free: 5 * GB });
	expect(await lacking(['/srv/a'], 0, s)).toBeNull();
	expect(await lacking(['/srv/a'], 2 * GB, s)).toBeNull();
	expect(await lacking(['/srv/a'], 4 * GB, s)).toMatchObject({ path: '/srv/a', free: 5 * GB });
	expect(await lacking(['/srv/a', '/var/x'], 0, s)).toMatchObject({ path: '/var/x', free: 0 });
});

it('does not wait for a disk that does not answer', async () => {
	expect(await roomAt('/dead', stat(1, 1))).toBeNull();
	expect(await lacking(['/dead'], 0, stat(1, 1))).toBeNull();
}, 10_000);
