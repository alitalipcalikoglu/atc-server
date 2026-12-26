import {
	chmod,
	link,
	lstat,
	mkdir,
	mkdtemp,
	open,
	readdir,
	readFile,
	readlink,
	rm,
	symlink,
	utimes,
	writeFile
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { transfer, uploadPace } from './transfer.ts';

let root: string;
const at = (...p: string[]) => join(root, ...p);
beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), 'transfer-'));
	await mkdir(at('src', 'deep'), { recursive: true });
	await mkdir(at('disk'));
	await writeFile(at('src', 'deep', 'a.txt'), 'hello');
	await writeFile(at('src', 'run.sh'), 'x');
	await chmod(at('src', 'run.sh'), 0o750);
	await utimes(at('src', 'run.sh'), 1000, 1000);
	await symlink('deep/a.txt', at('src', 'link'));
});
afterEach(() => rm(root, { recursive: true, force: true }));

describe('transfer', () => {
	it('copies a tree with modes, times and links and leaves the source', async () => {
		const seen: number[] = [];
		const r = await transfer(at('src'), at('disk', 'copy'), false, {
			onProgress: (p) => seen.push(p.bytes)
		});
		expect(r).toEqual({ bytes: 6, files: 2 });
		expect(seen.at(-1)).toBe(6);
		expect(await readFile(at('disk', 'copy', 'deep', 'a.txt'), 'utf8')).toBe('hello');
		expect(await readlink(at('disk', 'copy', 'link'))).toBe('deep/a.txt');
		const st = await lstat(at('disk', 'copy', 'run.sh'));
		expect([st.mode & 0o777, st.mtimeMs]).toEqual([0o750, 1_000_000]);
		expect(await readdir(at('src'))).toHaveLength(3);
	});
	// regression: a move was a plain rename, which fails between two disks
	it('moves to another disk by copying and then removing the source', async () => {
		await transfer(at('src'), at('disk', 'moved'), true, { forceCopy: true });
		expect(await readFile(at('disk', 'moved', 'deep', 'a.txt'), 'utf8')).toBe('hello');
		await expect(lstat(at('src'))).rejects.toThrow(/ENOENT/);
	});
	// audit 2026-12-23: a move to another disk can take hours; what was written to the source
	// meanwhile was not in the copy, and the source went all the same
	it('moves nothing when the source was written to while it was copied', async () => {
		const settle = () => Promise.resolve();
		const move = (copied: () => Promise<void>) =>
			transfer(at('src'), at('disk', 'moved'), true, { forceCopy: true, settle, copied });
		// a file made after the tree was listed
		await expect(move(() => writeFile(at('src', 'deep', 'late.txt'), 'new'))).rejects.toThrow(
			/written to while it was being moved \(deep\/late\.txt: new\); nothing was moved/
		);
		expect(await readFile(at('src', 'deep', 'late.txt'), 'utf8')).toBe('new');
		expect(await readdir(at('disk'))).toEqual([]);
		// a file that was copied, then written to again
		await expect(move(() => writeFile(at('src', 'deep', 'a.txt'), 'hello again'))).rejects.toThrow(
			/deep\/a\.txt: written to/
		);
		// one that went
		await expect(move(() => rm(at('src', 'deep', 'late.txt')))).rejects.toThrow(
			/late\.txt: removed/
		);
		expect(await readdir(at('disk'))).toEqual([]);
		await move(() => Promise.resolve());
		expect(await readFile(at('disk', 'moved', 'deep', 'a.txt'), 'utf8')).toBe('hello again');
		await expect(lstat(at('src'))).rejects.toThrow(/ENOENT/);
	});

	// audit 2026-12-23: the source went right after the last write, with the copy still in the
	// memory of the kernel (or in the upload cache of a remote disk)
	it('keeps the source of a move until the copy is safely on its disk', async () => {
		const order: string[] = [];
		const settle = async (target: string) => {
			order.push(`settle ${target}`, `source ${(await readdir(at('src'))).length}`);
		};
		await transfer(at('src'), at('disk', 'moved'), true, { forceCopy: true, settle });
		expect(order).toEqual([`settle ${at('disk', 'moved')}`, 'source 3']);

		await mkdir(at('again'));
		await writeFile(at('again', 'x'), 'x');
		const failing = () => Promise.reject(new Error('sync: Input/output error'));
		await expect(
			transfer(at('again'), at('disk', 'again'), true, { forceCopy: true, settle: failing })
		).rejects.toThrow(/not safely on its disk yet, so the source was kept: sync: Input/);
		expect(await readFile(at('again', 'x'), 'utf8')).toBe('x');
		// a copy asks for nothing of the kind
		await transfer(at('again'), at('disk', 'copy'), false, { settle: failing });
	});

	// audit 2026-12-23: a file with holes was written in full, and a file with two names twice
	it('keeps holes as holes and two names of one file as one file', async () => {
		const big = await open(at('src', 'disk.img'), 'w');
		await big.write('head', 0);
		await big.write('tail', 16 * 1024 * 1024);
		await big.close();
		await link(at('src', 'deep', 'a.txt'), at('src', 'same.txt'));
		const before = await lstat(at('src', 'disk.img'));
		const asked: number[] = [];
		const r = await transfer(at('src'), at('disk', 'copy'), false, {
			room: (bytes) => Promise.resolve(void asked.push(bytes))
		});
		expect(r.files).toBe(4);
		const img = await lstat(at('disk', 'copy', 'disk.img'));
		expect(img.size).toBe(before.size);
		expect((await readFile(at('disk', 'copy', 'disk.img'))).subarray(-4).toString()).toBe('tail');
		// the room asked for is what the files hold, the linked one once
		expect(asked[0]).toBeLessThan(4 * 1024 * 1024);
		const [a, same] = [
			await lstat(at('disk', 'copy', 'deep', 'a.txt')),
			await lstat(at('disk', 'copy', 'same.txt'))
		];
		expect([a.nlink, same.ino]).toEqual([2, a.ino]);
		// where the disk of the test keeps holes at all, the copy has them too
		if (before.blocks * 512 < before.size) expect(img.blocks * 512).toBeLessThan(img.size);
	});

	// audit 2026-12-23: a disk that keeps no owners took the content, nothing said that owners
	// and modes were lost, and an error of the disk itself was passed over the same way
	it('says how many entries lost their owner, and stops at an error of the disk', async () => {
		const probe = await open(at('src', 'run.sh'), 'r');
		const handles = Object.getPrototypeOf(probe) as { chown: () => Promise<void> };
		await probe.close();
		const refuse = (code: string) =>
			vi
				.spyOn(handles, 'chown')
				.mockImplementation(() =>
					Promise.reject(Object.assign(new Error(`${code}: chown`), { code }))
				);
		const settle = () => Promise.resolve();
		let spy = refuse('EPERM');
		try {
			const r = await transfer(at('src'), at('disk', 'copy'), false);
			// two files and two folders; the link is not chowned through a handle
			expect(r.skipped).toEqual({ count: 4, reason: 'EPERM: chown' });
			spy.mockRestore();
			spy = refuse('EIO');
			await expect(
				transfer(at('src'), at('disk', 'moved'), true, { forceCopy: true, settle })
			).rejects.toThrow(/EIO/);
			expect(await readFile(at('src', 'deep', 'a.txt'), 'utf8')).toBe('hello');
			expect(await readdir(at('disk'))).toEqual(['copy']);
		} finally {
			spy.mockRestore();
		}
		expect((await transfer(at('src'), at('disk', 'whole'), false)).skipped).toBeUndefined();
	});

	it('refuses a taken name, a folder inside itself and a missing target folder', async () => {
		await writeFile(at('disk', 'taken'), 'keep');
		await expect(transfer(at('src'), at('disk', 'taken'), true)).rejects.toThrow(/already exists/);
		expect(await readFile(at('disk', 'taken'), 'utf8')).toBe('keep');
		await expect(transfer(at('src'), at('src', 'deep', 'x'), false)).rejects.toThrow(/is inside/);
		await expect(transfer(at('src'), at('nope', 'x'), true)).rejects.toThrow(/nope: not found/);
		await expect(transfer(at('src'), at('nope', 'x'), false)).rejects.toThrow(/nope: not found/);
	});
	it('a cancelled move leaves the source whole and nothing at the target', async () => {
		const stop = new AbortController();
		await expect(
			transfer(at('src'), at('disk', 'moved'), true, {
				forceCopy: true,
				signal: stop.signal,
				onProgress: (p) => {
					if (p.bytes > 0) stop.abort();
				}
			})
		).rejects.toMatchObject({ code: 'cancelled' });
		expect(await readdir(at('disk'))).toEqual([]);
		expect(await readFile(at('src', 'deep', 'a.txt'), 'utf8')).toBe('hello');
	});
});

// audit 2026-12-23: a copy to a remote disk wrote as fast as the local disk; what the link had not
// uploaded yet filled the system disk
describe('a copy to a remote disk that uploads slower than it is written', () => {
	const GB = 1024 ** 3;
	const disk = (free: number) => ({ path: '/c', disk: 'sys', total: 40 * GB, free });
	it('waits before a file while the uploads are behind and the system disk is tight', async () => {
		const frees = [3 * GB, 3 * GB, 3 * GB, 5 * GB];
		const pending = vi.fn(() => Promise.resolve(4));
		const pace = await uploadPace('/mnt/nas/a/b', {
			names: () => Promise.resolve(['nas']),
			pending,
			room: () => Promise.resolve(disk(frees.shift() ?? 5 * GB)),
			waitMs: 1
		});
		await pace!();
		// asked while the disk was tight, went on once it had room again
		expect(pending).toHaveBeenCalledTimes(3);
		expect(frees).toEqual([]);
		// room enough: no question about uploads at all
		await pace!();
		expect(pending).toHaveBeenCalledTimes(3);
	});
	it('goes on when nothing waits or uploads stand still, and is none for other targets', async () => {
		const names = () => Promise.resolve(['nas']);
		const room = () => Promise.resolve(disk(GB));
		const none = await uploadPace('/mnt/nas/a', { names, room, pending: () => Promise.resolve(0) });
		await none!();
		const stuck = await uploadPace('/mnt/nas/a', {
			names,
			room,
			pending: () => Promise.resolve(9),
			waitMs: 1,
			stallMs: 20
		});
		await stuck!();
		expect(await uploadPace('/mnt/nasty/a', { names })).toBeNull();
		expect(await uploadPace('/srv/a', { names })).toBeNull();
	});
});
