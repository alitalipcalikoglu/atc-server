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
	expect(isNetwork({ type: 'fuseblk' })).toBe(false);
});

// regression: `statfs` cannot be taken back, and the look every 200 ms asked a dead disk again and again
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

// regression: only questions that were late already counted, so several dead disks asked at once took all
// of Node's threads
it('gives several dead local disks two threads together, and asks the others by a process', async () => {
	const table =
		TABLE + '\n33 25 8:33 / /d1 rw - ext4 /dev/sdc1 rw\n34 25 8:49 / /d2 rw - ext4 /dev/sdd1 rw';
	const many = () => Promise.resolve(parseMounts(table));
	let open = 0;
	let most = 0;
	const local = vi.fn((p: string) => {
		most = Math.max(most, ++open);
		return /^\/(d\d|mnt)/.test(p) ? never() : Promise.resolve(answer).finally(() => open--);
	});
	const remote = vi.fn((p: string) => (p.startsWith('/srv') ? Promise.resolve(answer) : never()));
	const ask = diskAsker({ mounts: many, real, local, remote, answerMs: 600 });
	const dead = ['/d1/a', '/d2/a', '/mnt/usb disk/a', '/d1/b', '/d2/b'].map((p) => ask(p));
	// a disk that works is still told of
	expect(await ask('/srv/a')).toEqual({ ...answer, disk: '8:2' });
	expect(await Promise.all(dead)).toEqual([null, null, null, null, null]);
	expect(most).toBe(2);
	// one that did not answer is not asked by another path either
	const before = local.mock.calls.length + remote.mock.calls.length;
	expect(await ask('/d1/c')).toBeNull();
	expect(local.mock.calls.length + remote.mock.calls.length).toBe(before);
});

it('shares two threads among many questions that are answered', async () => {
	const remote = vi.fn(never);
	const local = () => new Promise<DiskAnswer>((r) => setTimeout(() => r(answer), 2));
	const ask = diskAsker({ mounts, real, local, remote });
	const all = await Promise.all(Array.from({ length: 40 }, (_, i) => ask(`/srv/${i}`)));
	expect(all.every((a) => a?.disk === '8:2')).toBe(true);
	expect(remote).not.toHaveBeenCalled();
});

// regression: room was given on an answer up to two seconds old
it('asks again for a fresh answer, also when an earlier question is still open', async () => {
	let n = 0;
	const remote = () =>
		new Promise<DiskAnswer>((r) => setTimeout(() => r({ ...answer, bavail: ++n }), 5));
	const ask = diskAsker({ mounts, real, remote });
	expect(await Promise.all([ask('/mnt/nas/a'), ask('/mnt/nas/b', true)])).toMatchObject([
		{ bavail: 1 },
		{ bavail: 2 }
	]);
	expect(await ask('/mnt/nas/a')).toMatchObject({ bavail: 2 });
	expect(await ask('/mnt/nas/a', true)).toMatchObject({ bavail: 3 });
});

it('says when a path is not there', async () => {
	const gone = () => Promise.reject(Object.assign(new Error('no'), { code: 'ENOENT' }));
	await expect(diskAsker({ mounts, real: gone })('/x')).rejects.toThrow('no');
	expect(await diskAsker()('/')).toMatchObject({
		disk: expect.stringMatching(/^\d+:\d+$/) as string
	});
});

// regression: every look of a running operation read and parsed the mount table again, five
// times a second for each of its paths
it('reads the mount table once for the questions of a second, and again for a fresh one', async () => {
	let at = 0;
	const table = vi.fn(() => Promise.resolve(parseMounts(TABLE)));
	const ask = diskAsker({
		mounts: table,
		real: (p) => Promise.resolve(p),
		local: () => Promise.resolve(answer),
		now: () => at
	});
	await Promise.all([ask('/srv/a'), ask('/srv/b'), ask('/srv/c')]);
	at += 400;
	await ask('/srv/a');
	expect(table).toHaveBeenCalledTimes(1);
	await ask('/srv/a', true);
	expect(table).toHaveBeenCalledTimes(2);
	at += 1000;
	await ask('/srv/a');
	expect(table).toHaveBeenCalledTimes(3);
});

it('does not answer the next second from a mount table that could not be read', async () => {
	const table = vi
		.fn<() => Promise<ReturnType<typeof parseMounts>>>()
		.mockRejectedValueOnce(new Error('EIO'))
		.mockResolvedValue(parseMounts(TABLE));
	const ask = diskAsker({
		mounts: table,
		real: (p) => Promise.resolve(p),
		local: () => Promise.resolve(answer),
		now: () => 0
	});
	await expect(ask('/srv/a')).rejects.toThrow('EIO');
	expect(await ask('/srv/a')).toMatchObject({ bsize: answer.bsize });
	expect(table).toHaveBeenCalledTimes(2);
});

// regression: asked by a process, a link to another disk was measured there and held under the
// name of the disk the link lies on
it('names the disk a link leads to when a process asks', async () => {
	const local = never;
	const remote = vi.fn(() => Promise.resolve(answer));
	const lead = (p: string) =>
		Promise.resolve(p.replace('/srv/usb', '/mnt/usb disk').replace('/srv/nas', '/mnt/nas'));
	const ask = diskAsker({ mounts, real: lead, local, remote, answerMs: 1000 });
	// both threads wait for a disk that does not answer
	void ask('/a');
	void ask('/b');
	expect(await ask('/srv/usb/x')).toEqual({ ...answer, disk: '8:17' });
	expect(remote).toHaveBeenLastCalledWith('/mnt/usb disk/x', expect.any(Number));
	// and one that leads to a network disk is asked as such: by its top, one question at a time
	expect(await ask('/srv/nas/x')).toEqual({ ...answer, disk: '0:50' });
	expect(remote).toHaveBeenLastCalledWith('/mnt/nas', expect.any(Number));
});

// regression: a server that stood still for some seconds had its working disk called dead for 30 s
// more; every download was refused although the late answer had come at once (load test 2027-01-01)
it('asks a disk again as soon as its late answer has come', async () => {
	const late: ((a: DiskAnswer) => void)[] = [];
	let slow = true;
	const local = vi.fn(() =>
		slow ? new Promise<DiskAnswer>((r) => late.push(r)) : Promise.resolve(answer)
	);
	const ask = diskAsker({ mounts, real, local, answerMs: 10, now: () => 0 });
	expect(await ask('/srv/a')).toBeNull();
	// while the question is open nothing else is asked
	expect(await ask('/srv/a')).toBeNull();
	expect(local).toHaveBeenCalledTimes(1);
	slow = false;
	for (const r of late) r(answer);
	await new Promise((r) => setImmediate(r));
	expect(await ask('/srv/a')).toMatchObject({ disk: '8:2' });
});

it('takes "not there" as an answer of the disk, and a failed read as none', async () => {
	for (const [code, rests] of [
		['ENOENT', false],
		['EIO', true]
	] as const) {
		let fail: (e: Error) => void = () => undefined;
		const local = vi
			.fn<() => Promise<DiskAnswer>>()
			.mockImplementationOnce(() => new Promise((_, r) => (fail = r)))
			.mockResolvedValue(answer);
		const ask = diskAsker({ mounts, real, local, answerMs: 10, now: () => 0 });
		expect(await ask('/srv/a')).toBeNull();
		fail(Object.assign(new Error(code), { code }));
		await new Promise((r) => setImmediate(r));
		const again = await ask('/srv/a');
		if (rests) expect(again).toBeNull();
		else expect(again).toMatchObject({ disk: '8:2' });
	}
});

/** This process does nothing at all for so long, as on a server that stood still. */
const standStill = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// regression: the question that stood behind a link kept a rest of its own, and a `stat` that was
// ended because the server stood still counted as a disk that refused
it('rests no disk, behind a link or not, because the server stood still', async () => {
	let slow = true;
	const remote = vi.fn((_: string, ms: number) =>
		slow
			? new Promise<DiskAnswer>((_, no) => setTimeout(() => no(new Error('ended')), ms))
			: Promise.resolve(answer)
	);
	const ask = diskAsker({ mounts, real, remote, answerMs: 20 });
	const first = Promise.all([ask('/srv/link/a'), ask('/mnt/nas/b')]);
	await new Promise((r) => setTimeout(r, 2));
	standStill(400);
	expect(await first).toEqual([null, null]);
	await new Promise((r) => setTimeout(r, 5));
	slow = false;
	expect(await ask('/mnt/nas/b')).toMatchObject({ disk: '0:50' });
	expect(await ask('/srv/link/a')).toMatchObject({ disk: '0:50' });
});

it('leaves the rest of a network disk to the disk, not to the links that lead to it', async () => {
	let at = 0;
	let ok = false;
	const remote = vi.fn(() => (ok ? Promise.resolve(answer) : Promise.reject(new Error('EIO'))));
	const ask = diskAsker({ mounts, real, remote, answerMs: 50, now: () => at });
	expect(await ask('/srv/link/a')).toBeNull();
	expect(await ask('/srv/link/a')).toBeNull();
	expect(remote).toHaveBeenCalledTimes(1);
	ok = true;
	at = 31_000;
	expect(await ask('/srv/link/a')).toMatchObject({ disk: '0:50' });
});

it('leaves a disk that is late every time alone for longer and longer', async () => {
	let at = 0;
	const late: ((a: DiskAnswer) => void)[] = [];
	const local = vi.fn(() => new Promise<DiskAnswer>((r) => late.push(r)));
	const ask = diskAsker({ mounts, real, local, answerMs: 10, now: () => at });
	const asked = async (when: number) => {
		at = when;
		await ask('/srv/a');
		for (const r of late.splice(0)) r(answer);
		await new Promise((r) => setImmediate(r));
		return local.mock.calls.length;
	};
	expect(await asked(0)).toBe(1);
	// its late answer ended the first rest, not the second one
	expect(await asked(1000)).toBe(2);
	expect(await asked(2000)).toBe(2);
	expect(await asked(62_000)).toBe(3);
});

// regression: a rest of days ago still counted, and a disk that sleeps rested twice as long each day
it('forgets a rest that ended long ago', async () => {
	let at = 0;
	const late: ((a: DiskAnswer) => void)[] = [];
	const local = vi.fn(() => new Promise<DiskAnswer>((r) => late.push(r)));
	const ask = diskAsker({ mounts, real, local, answerMs: 10, now: () => at });
	const asked = async (when: number) => {
		at = when;
		await ask('/srv/a');
		for (const r of late.splice(0)) r(answer);
		await new Promise((r) => setImmediate(r));
		return local.mock.calls.length;
	};
	expect(await asked(0)).toBe(1);
	expect(await asked(86_400_000)).toBe(2);
	// that was a first rest again: the late answer ended it
	expect(await asked(86_401_000)).toBe(3);
});
