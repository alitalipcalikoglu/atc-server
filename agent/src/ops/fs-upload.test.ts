import {
	chownSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
import { open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, expect, it, vi } from 'vitest';

const GB = 1024 ** 3;
const disk = vi.hoisted(() => ({ free: 0, dead: false, system: 0, remote: false, type: '' }));
vi.mock('../../../src/lib/shared/node/disk-ask.ts', async (original) => ({
	...(await original<object>()),
	askDisk: (path: string) =>
		Promise.resolve(
			disk.dead
				? null
				: path === '/var/cache/atc-server/disks'
					? { blocks: 40 * 1024 ** 3, bavail: disk.system, bfree: 0, bsize: 1, disk: '8:2' }
					: { blocks: 40 * 1024 ** 3, bavail: disk.free, bfree: 0, bsize: 1, disk: '8:1' }
		)
}));
vi.mock('../disk-guard.ts', async (original) => ({
	...(await original<object>()),
	uploadCaches: () => Promise.resolve(disk.remote ? ['/var/cache/atc-server/disks'] : [])
}));
vi.mock('../mounts.ts', async (original) => {
	const real = await original<typeof import('../mounts.ts')>();
	return {
		...real,
		fileSystemAt: async (path: string) => {
			const at = await real.fileSystemAt(path);
			return at && disk.type ? { ...at, type: disk.type } : at;
		}
	};
});
import { dropIdleUploads, sweepUploads, UPLOAD_IDLE_MS } from './fs-upload.ts';
import { holds } from '../disk-guard.ts';
import { getOp } from './registry.ts';

const base = mkdtempSync(join(tmpdir(), 'atc-upload-'));
const dir = join(base, 'to');
process.env.ATC_UPLOAD_NOTES = join(base, 'notes');
afterAll(() => rmSync(base, { recursive: true, force: true }));
const ctx = { id: 't', emit: () => {}, signal: new AbortController().signal };
const call = (name: 'Begin' | 'Chunk' | 'End', params: object) => {
	const op = getOp(`fs.upload${name}`)!;
	return op.handler(op.params.parse(params) as never, ctx) as Promise<{ uploadId: string }>;
};
const begin = (name: string, size: number) => call('Begin', { path: join(dir, name), size });
/** The one unfinished file: in a folder of its own that nobody else may enter. */
const unfinished = (): string => {
	const [stage] = readdirSync(dir).filter((n) => n.startsWith('.atc-upload-'));
	expect(lstatSync(join(dir, stage!)).mode & 0o777).toBe(0o700);
	return join(dir, stage!, readdirSync(join(dir, stage!))[0]!);
};
const data = (bytes: number) => Buffer.alloc(bytes, 'x').toString('base64');
beforeEach(() => {
	rmSync(dir, { recursive: true, force: true });
	Object.assign(disk, { free: 10 * GB, system: 10 * GB, remote: false });
	mkdirSync(dir);
});

// regression: only the begin of an upload was checked, each for itself
it('gives two uploads that begin together not the same room', async () => {
	const all = await Promise.allSettled([begin('a', 5 * GB), begin('b', 5 * GB)]);
	expect(all.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
	const no = all.find((r) => r.status === 'rejected') as PromiseRejectedResult;
	expect(no.reason).toMatchObject({ code: 'no_space' });
	expect(readdirSync(dir)).toHaveLength(1);
	const { uploadId } = (all.find((r) => r.status === 'fulfilled') as never as { value: never })
		.value as { uploadId: string };
	await call('Chunk', { uploadId, data: data(1000) });
	expect(holds.on('8:1')).toBe(5 * GB - 1000);
	await call('End', { uploadId, abort: true });
	expect(holds.on('8:1')).toBe(0);
	expect(readdirSync(dir)).toEqual([]);
});

it('stops an upload when others fill the disk meanwhile, and leaves nothing of it', async () => {
	const { uploadId } = await begin('a', 3000);
	await call('Chunk', { uploadId, data: data(1000) });
	disk.free = 0.9 * GB;
	await new Promise((r) => setTimeout(r, 220));
	await expect(call('Chunk', { uploadId, data: data(1000) })).rejects.toMatchObject({
		code: 'no_space'
	});
	expect(readdirSync(dir)).toEqual([]);
	expect(readdirSync(join(base, 'notes'))).toEqual([]);
	expect(holds.on('8:1')).toBe(0);
	await expect(call('End', { uploadId, abort: true })).rejects.toMatchObject({ code: 'not_found' });
});

it('drops an upload nobody sends to any more, however long a running one takes', async () => {
	const { uploadId } = await begin('a', 3000);
	await dropIdleUploads(Date.now() + UPLOAD_IDLE_MS - 1000);
	await call('Chunk', { uploadId, data: data(1000) });
	expect(readdirSync(dir)).toHaveLength(1);
	await dropIdleUploads(Date.now() + UPLOAD_IDLE_MS + 1000);
	expect(readdirSync(dir)).toEqual([]);
	expect(holds.on('8:1')).toBe(0);
});

it('removes what an agent that ended left, and only that', async () => {
	const { uploadId } = await begin('kept', 3);
	expect(await sweepUploads()).toBe(0);
	const notes = join(base, 'notes');
	const note = JSON.parse(readFileSync(join(notes, uploadId), 'utf8')) as {
		tmp: string;
		part: string;
	};
	// as the next agent finds them: a file of an upload, one put in its place, one of another name
	const left = join(dir, '.b.atc-upload-0123abcd');
	const other = join(dir, '.c.atc-upload-0123abcd');
	for (const f of [left, other, join(dir, 'mine')]) writeFileSync(f, 'x');
	const say = (id: string, tmp: string, ino: number) =>
		writeFileSync(join(notes, id), JSON.stringify({ tmp, ino }));
	say('one', left, lstatSync(left).ino);
	say('two', other, 1);
	say('three', join(dir, 'mine'), lstatSync(join(dir, 'mine')).ino);
	writeFileSync(join(notes, 'four'), '{');
	expect(await sweepUploads()).toBe(1);
	expect(existsSync(left)).toBe(false);
	expect(existsSync(other)).toBe(true);
	expect(existsSync(join(dir, 'mine'))).toBe(true);
	expect(readdirSync(notes)).toEqual([uploadId]);
	expect(existsSync(join(note.tmp, note.part))).toBe(true);
	await call('Chunk', { uploadId, data: data(3) });
	await call('End', { uploadId, abort: false });
	expect(readFileSync(join(dir, 'kept'), 'utf8')).toBe('xxx');
	expect(readdirSync(notes)).toEqual([]);
});

// regression: the note went with the first try, so a file on a disk that was away stayed for good
it('keeps the note of a file on a disk that is away until the file is known to be gone', async () => {
	const notes = join(base, 'notes');
	const { uploadId } = await begin('a', 3);
	const text = readFileSync(join(notes, uploadId), 'utf8');
	await call('End', { uploadId, abort: true });
	const note = JSON.parse(text) as { tmp: string; part: string; ino: number; fs: object };
	expect(note.fs).toMatchObject({
		point: expect.any(String) as string,
		id: expect.any(String) as string
	});
	const put = (n: object) => writeFileSync(join(notes, 'n'), JSON.stringify(n));

	// not there, but another file system lies in the place of its own: not mounted
	put({ ...note, fs: { ...note.fs, id: 'another' } });
	expect(await sweepUploads()).toBe(0);
	expect(readdirSync(notes)).toEqual(['n']);
	// a disk that does not answer
	put(note);
	disk.dead = true;
	expect(await sweepUploads()).toBe(0);
	expect(readdirSync(notes)).toEqual(['n']);
	disk.dead = false;
	// back, with the file on it
	mkdirSync(note.tmp);
	writeFileSync(join(note.tmp, note.part), 'x');
	put({ ...note, ino: lstatSync(note.tmp).ino });
	expect(await sweepUploads()).toBe(1);
	expect(readdirSync(dir)).toEqual([]);
	expect(readdirSync(notes)).toEqual([]);
	// its own file system, and it is not there: gone
	put(note);
	expect(await sweepUploads()).toBe(0);
	expect(readdirSync(notes)).toEqual([]);
});

// regression: an upload to a remote disk waits on the system disk until it is sent on, and
// only the remote disk was looked at
it('watches the system disk too while a file goes to a remote disk', async () => {
	disk.remote = true;
	const { uploadId } = await begin('a', 3000);
	await call('Chunk', { uploadId, data: data(1000) });
	// the size of the file is not held there: it is emptied while the upload runs
	expect(holds.on('8:2')).toBe(0);
	disk.system = 0.9 * GB;
	await new Promise((r) => setTimeout(r, 220));
	await expect(call('Chunk', { uploadId, data: data(1000) })).rejects.toMatchObject({
		code: 'no_space'
	});
	expect(readdirSync(dir)).toEqual([]);
	expect(holds.on('8:1')).toBe(0);
	// and none begins below the reserve
	await expect(begin('b', 10)).rejects.toMatchObject({ code: 'no_space' });
	expect(readdirSync(dir)).toEqual([]);
	disk.remote = false;
	const { uploadId: own } = await begin('c', 10);
	await call('End', { uploadId: own, abort: true });
});

// regression: pieces sent side by side were each measured against the same count
it('takes no more than was declared from pieces that come side by side', async () => {
	const { uploadId } = await begin('a', 2500);
	const all = await Promise.allSettled(
		[1, 2, 3, 4].map(() => call('Chunk', { uploadId, data: data(1000) }))
	);
	expect(all.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled', 'rejected', 'rejected']);
	expect(lstatSync(unfinished()).size).toBe(2000);
	// an end that is sent together with the last piece comes after it
	const [, end] = await Promise.all([
		call('Chunk', { uploadId, data: data(500) }),
		call('End', { uploadId, abort: false })
	]);
	expect(end).toMatchObject({ size: 2500 });
	expect(readFileSync(join(dir, 'a'), 'utf8')).toBe('x'.repeat(2500));
});

// regression: it came out as 0644 of root, whatever the file it replaced was
it('gives a file that replaces another its owner and mode', async () => {
	const path = join(dir, 'a');
	const put = async (mode?: number) => {
		const { uploadId } = await call('Begin', { path, size: 3, overwrite: true, mode });
		await call('Chunk', { uploadId, data: data(3) });
		await call('End', { uploadId, abort: false });
		return lstatSync(path);
	};
	writeFileSync(path, 'old', { mode: 0o600 });
	// only root may give a file away
	const root = process.getuid?.() === 0;
	if (root) chownSync(path, 1234, 2345);
	const after = await put();
	expect(after.mode & 0o777).toBe(0o600);
	if (root) expect([after.uid, after.gid]).toEqual([1234, 2345]);
	expect(readFileSync(path, 'utf8')).toBe('xxx');
	expect((await put(0o640)).mode & 0o777).toBe(0o640);
});

// regression: the end renamed whatever had the name of the unfinished file by then
it('puts nothing in place that it did not write, and removes nothing either', async () => {
	// on a disk that lets others into the folder of the upload
	const { uploadId } = await begin('a', 3);
	await call('Chunk', { uploadId, data: data(3) });
	const tmp = unfinished();
	writeFileSync(join(dir, 'theirs'), 'y');
	renameSync(join(dir, 'theirs'), tmp);
	await expect(call('End', { uploadId, abort: false })).rejects.toMatchObject({ code: 'conflict' });
	expect(existsSync(join(dir, 'a'))).toBe(false);
	expect(readFileSync(tmp, 'utf8')).toBe('y');
	expect(readdirSync(join(base, 'notes'))).toEqual([]);
	expect(holds.on('8:1')).toBe(0);
});

// regression: the folder was looked up again by its path at the end
it('writes to no other folder that got the name of its own meanwhile', async () => {
	for (const abort of [false, true]) {
		const [other, moved] = [join(base, 'other'), join(base, 'moved')];
		mkdirSync(other);
		const { uploadId } = await begin('a', 3);
		await call('Chunk', { uploadId, data: data(3) });
		const tmp = 'a';
		writeFileSync(join(other, tmp), 'y');
		renameSync(dir, moved);
		symlinkSync(other, dir);
		const end = call('End', { uploadId, abort });
		if (abort) await end;
		else await expect(end).rejects.toMatchObject({ code: 'conflict' });
		expect(readdirSync(other)).toEqual([tmp]);
		expect(readFileSync(join(other, tmp), 'utf8')).toBe('y');
		// and its own unfinished file is gone from where the folder is now
		expect(readdirSync(moved)).toEqual([]);
		rmSync(dir);
		rmSync(other, { recursive: true });
		renameSync(moved, dir);
	}
});

// regression: on a network disk any file under the name counted as the unfinished one, at the end of
// an upload and in the sweep after a restart
it('tells its own file on a network disk, in the sweep too', async () => {
	const notes = join(base, 'notes');
	const { uploadId } = await begin('a', 3);
	const note = JSON.parse(readFileSync(join(notes, uploadId), 'utf8')) as {
		tmp: string;
		part: string;
		fs: { type: string };
	};
	await call('End', { uploadId, abort: true });
	const put = (n: object) => writeFileSync(join(notes, 'n'), JSON.stringify(n));
	disk.type = 'cifs';
	const fs = { ...note.fs, type: 'cifs' };
	// the number is another one by now
	mkdirSync(note.tmp);
	writeFileSync(join(note.tmp, note.part), 'x');
	put({ ...note, ino: 1, fs });
	expect(await sweepUploads()).toBe(1);
	expect(readdirSync(dir)).toEqual([]);
	// somebody else's file in a folder of that name
	mkdirSync(note.tmp);
	writeFileSync(join(note.tmp, 'theirs'), 'y');
	put({ ...note, ino: 1, fs });
	expect(await sweepUploads()).toBe(0);
	expect(readdirSync(note.tmp)).toEqual(['theirs']);
	expect(readdirSync(notes)).toEqual([]);
	// and one an earlier agent left there, told by nothing but its name
	const earlier = join(dir, '.b.atc-upload-0123abcd');
	writeFileSync(earlier, 'y');
	put({ tmp: earlier, ino: 1, fs });
	expect(await sweepUploads()).toBe(0);
	expect(existsSync(earlier)).toBe(true);
	disk.type = '';
});

it('takes a name as long as the disk allows', async () => {
	const name = 'n'.repeat(255);
	const { uploadId } = await begin(name, 3);
	await call('Chunk', { uploadId, data: data(3) });
	await call('End', { uploadId, abort: false });
	expect(readdirSync(dir)).toEqual([name]);
});

// regression: "done" was said of a file that was in the memory of the server only
it('puts the file on the disk before it takes its name, and the name before the answer', async () => {
	const handle = await open(dir, 'r');
	const proto = Object.getPrototypeOf(handle) as { sync: () => Promise<void> };
	await handle.close();
	const seen: boolean[] = [];
	const sync = vi.spyOn(proto, 'sync').mockImplementation(() => {
		seen.push(existsSync(join(dir, 'kept')));
		// a disk that knows no such request is no reason to refuse the file
		return Promise.reject(Object.assign(new Error('invalid argument'), { code: 'EINVAL' }));
	});
	try {
		const { uploadId } = await begin('kept', 3);
		await call('Chunk', { uploadId, data: data(3) });
		await call('End', { uploadId, abort: false });
	} finally {
		sync.mockRestore();
	}
	expect(seen).toEqual([false, true]);
	expect(readFileSync(join(dir, 'kept'), 'utf8')).toBe('xxx');
});
