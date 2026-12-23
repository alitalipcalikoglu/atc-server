import { expect, it, vi } from 'vitest';
import { diskAsker, isNetwork, mountAt, parseMounts, type DiskAnswer } from './disk-ask.js';

const TABLE = `25 1 8:2 / / rw,relatime shared:1 - ext4 /dev/sda2 rw
30 25 8:17 / /mnt/usb\\040disk rw - ext4 /dev/sdb1 rw
31 25 0:50 / /mnt/nas rw shared:9 - nfs4 nas:/x rw
32 25 0:51 / /mnt/s3 rw - fuse.rclone s3: rw`;
const mounts = () => Promise.resolve(parseMounts(TABLE));
const answer: DiskAnswer = { blocks: 10, bavail: 5, bfree: 6, bsize: 1 };
const never = () => new Promise<DiskAnswer>(() => undefined);
const real = (p: string) => Promise.resolve(p.replace('/srv/link', '/mnt/nas/x'));

it('tells the disk of a path from the mount table', () => {
	const t = parseMounts(TABLE);
	expect(mountAt(t, '/mnt/usb disk/a')).toMatchObject({ id: '8:17' });
	expect(mountAt(t, '/mnt/nasty')).toMatchObject({ id: '8:2' });
	expect(t.map(isNetwork)).toEqual([false, false, true, true]);
	expect(isNetwork({ point: '/', id: '', type: 'fuseblk' })).toBe(false);
});

// review: `statfs` cannot be taken back, and the look every 200 ms asked a dead disk again and again
it('asks a network disk by a process only, once at a time, and leaves a dead one alone', async () => {
	let at = 0;
	const local = vi.fn(() => Promise.resolve(answer));
	const remote = vi.fn(never);
	const ask = diskAsker({ mounts, real, local, remote, answerMs: 10, now: () => at });
	const all = await Promise.all(
		['/mnt/nas/a', '/mnt/nas/b', '/srv/link/c', '/mnt/nas'].map((p) => ask(p))
	);
	expect(all).toEqual([null, null, null, null]);
	at = 3600_000;
	expect(await ask('/mnt/nas/a')).toBeNull();
	// still open: not even much later a second one
	expect(remote).toHaveBeenCalledTimes(1);
	expect(local).not.toHaveBeenCalled();
	// other disks answer meanwhile
	expect(await ask('/srv/a')).toEqual({ ...answer, disk: '8:2' });
});

it('waits longer each time for a network disk that refuses, and asks again after that', async () => {
	let at = 0;
	let ok = false;
	const remote = vi.fn(() => (ok ? Promise.resolve(answer) : Promise.reject(new Error('EIO'))));
	const ask = diskAsker({ mounts, real, remote, answerMs: 50, now: () => at });
	const asked = async (when: number) => {
		at = when;
		await ask('/mnt/s3/a');
		return remote.mock.calls.length;
	};
	expect(await asked(0)).toBe(1);
	expect(await asked(29_000)).toBe(1);
	expect(await asked(31_000)).toBe(2);
	expect(await asked(89_000)).toBe(2);
	ok = true;
	expect(await asked(92_000)).toBe(3);
	// an answer holds two seconds
	expect(await asked(93_000)).toBe(3);
	expect(await asked(95_000)).toBe(4);
});

it('keeps threads free when local disks do not answer', async () => {
	const local = vi.fn(never);
	const ask = diskAsker({ mounts, real, local, answerMs: 10 });
	for (const p of ['/a', '/b', '/c', '/d', '/a']) expect(await ask(p)).toBeNull();
	expect(local).toHaveBeenCalledTimes(2);
});

it('says when a path is not there', async () => {
	const gone = () => Promise.reject(Object.assign(new Error('no'), { code: 'ENOENT' }));
	await expect(diskAsker({ mounts, real: gone })('/x')).rejects.toThrow('no');
	expect(await diskAsker()('/')).toMatchObject({
		disk: expect.stringMatching(/^\d+:\d+$/) as string
	});
});
