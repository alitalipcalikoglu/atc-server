import { tempDir } from '#lib/shared/temp-dir-testing.js';
import {
	chmodSync,
	existsSync,
	readFileSync,
	statSync,
	symlinkSync,
	unlinkSync,
	writeFileSync
} from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import './fs.ts';
import { getOp } from './registry.ts';

const ctx = { id: 't', emit: () => {}, signal: new AbortController().signal };
const call = (name: 'fs.read' | 'fs.write', params: Record<string, unknown>) => {
	const op = getOp(name)!;
	return op.handler(op.params.parse(params) as never, ctx) as Promise<{ version?: string }>;
};

const dir = tempDir('atc-write-');

const mode = (path: string) => statSync(path).mode & 0o7777;
describe('the mode of what is written', () => {
	// regression: the umask took the right to write from the group at every save
	it('is that of the file before, or the one asked for, whole', async () => {
		const path = join(dir, 'shared.txt');
		writeFileSync(path, 'x');
		for (const m of [0o664, 0o666, 0o2775]) {
			chmodSync(path, m);
			await call('fs.write', { path, content: 'y' });
			expect(mode(path)).toBe(m);
		}
		const fresh = join(dir, 'fresh.txt');
		await call('fs.write', { path: fresh, content: 'y', mode: 0o664 });
		expect(mode(fresh)).toBe(0o664);
		const folder = join(dir, 'a/b');
		const mkdir = getOp('fs.mkdir')!;
		await mkdir.handler(mkdir.params.parse({ path: folder, mode: 0o775 }) as never, ctx);
		expect(mode(folder)).toBe(0o775);
		// one that is there stays as it is, and so does where a link leads
		chmodSync(folder, 0o700);
		symlinkSync(folder, join(dir, 'link'));
		for (const path of [folder, join(dir, 'link')])
			await mkdir.handler(mkdir.params.parse({ path, mode: 0o777 }) as never, ctx);
		expect(mode(folder)).toBe(0o700);
	});

	// regression: the name of the file beside it was the file's own and 18 characters more
	it('does not depend on how long the name is', async () => {
		const path = join(dir, 'n'.repeat(250));
		await call('fs.write', { path, content: 'y' });
		expect(readFileSync(path, 'utf8')).toBe('y');
	});
});

// regression: two tabs saving the same file; the last one won unseen
describe('fs.write with the version that was read', () => {
	it('refuses a save over a file changed since it was read, even in the same millisecond', async () => {
		const path = join(dir, 'notes.txt');
		writeFileSync(path, 'first');
		const { version } = await call('fs.read', { path });
		// changed in place: same inode, and on a coarse clock the same time
		writeFileSync(path, 'other text');
		await expect(
			call('fs.write', { path, content: 'mine', expectedVersion: version })
		).rejects.toMatchObject({ code: 'conflict' });
		expect(readFileSync(path, 'utf8')).toBe('other text');
	});

	it('lets one of two saves of the same version through, and refuses the other', async () => {
		const path = join(dir, 'race.txt');
		writeFileSync(path, 'start');
		const { version } = await call('fs.read', { path });
		const saves = await Promise.allSettled(
			['tab one', 'tab two'].map((content) =>
				call('fs.write', { path, content, expectedVersion: version })
			)
		);
		expect(saves.map((s) => s.status).sort()).toEqual(['fulfilled', 'rejected']);
		const won = saves.findIndex((s) => s.status === 'fulfilled');
		expect(readFileSync(path, 'utf8')).toBe(won === 0 ? 'tab one' : 'tab two');
		// the version a save returns is the one the next save compares with
		const next = (saves[won] as PromiseFulfilledResult<{ version?: string }>).value.version;
		await call('fs.write', { path, content: 'again', expectedVersion: next });
		expect(readFileSync(path, 'utf8')).toBe('again');
	});

	// regression: a file deleted since it was read was made again with the old text
	it('refuses a save over a file deleted since it was read', async () => {
		const path = join(dir, 'gone.txt');
		writeFileSync(path, 'start');
		const { version } = await call('fs.read', { path });
		unlinkSync(path);
		await expect(
			call('fs.write', { path, content: 'mine', expectedVersion: version })
		).rejects.toMatchObject({ code: 'conflict' });
		expect(existsSync(path)).toBe(false);
		// a new file, saved without a version, is still made
		await call('fs.write', { path, content: 'new' });
		expect(readFileSync(path, 'utf8')).toBe('new');
	});
});

// regression: the editor read a file in Windows-1254 as UTF-8, and a save lost its letters for good
describe('fs.read of text in another encoding', () => {
	const lossy = async (name: string, bytes: Buffer, maxBytes?: number) => {
		const path = join(dir, name);
		writeFileSync(path, bytes);
		const r = (await call('fs.read', { path, ...(maxBytes ? { maxBytes } : {}) })) as {
			lossy?: boolean;
			binary?: boolean;
		};
		return [r.binary, r.lossy];
	};
	it('says that the letters would be lost', async () => {
		expect(await lossy('old.php', Buffer.from('6261fe6cfd6b0a', 'hex'))).toEqual([false, true]);
		expect(await lossy('new.php', Buffer.from('başlık\n'))).toEqual([false, false]);
		expect(await lossy('empty.txt', Buffer.alloc(0))).toEqual([false, false]);
		expect(await lossy('image.bin', Buffer.from([0xff, 0, 0xfe]))).toEqual([true, false]);
	});
	it('takes a letter cut in two by the limit for no other encoding', async () => {
		expect(await lossy('cut.txt', Buffer.from('aş'), 2)).toEqual([false, false]);
	});
});
