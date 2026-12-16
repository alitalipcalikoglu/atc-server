import {
	chmod,
	lstat,
	mkdir,
	mkdtemp,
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
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { transfer } from './transfer.ts';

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
		).rejects.toThrow();
		expect(await readdir(at('disk'))).toEqual([]);
		expect(await readFile(at('src', 'deep', 'a.txt'), 'utf8')).toBe('hello');
	});
});
